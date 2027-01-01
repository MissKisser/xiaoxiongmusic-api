require('dotenv').config()
const fs = require('fs')
const path = require('path')
const express = require('express')
const request = require('./util/request')
const packageJSON = require('./package.json')
const exec = require('child_process').exec
const cache = require('./util/apicache').middleware
const { cookieToJson, getCookieHeader, hasCookie } = require('./util/index')
const fileUpload = require('express-fileupload')
const decode = require('safe-decode-uri-component')
const logger = require('./util/logger.js')
const { APP_CONF } = require('./util/config.json')
const {
  parseCorsAllowOrigins,
  resolveCorsPolicy,
  redactUrlForLog,
  isAllowedRedirectUrl,
} = require('./util/security')
const {
  cleanupRequestFiles,
  cleanupUploadTempDir,
} = require('./util/fileHelper')
const {
  getPrivateTempSubdir,
  createPrivateUploadTempDir,
} = require('./util/privateTmp')

/**
 * 不对外暴露的内部模块标识，避免通过 HTTP 路由直接调用。
 * @type {ReadonlySet<string>}
 */
const BLOCKED_MODULE_IDENTIFIERS = new Set(['api'])

/**
 * The version check result.
 * @readonly
 * @enum {number}
 */
const VERSION_CHECK_RESULT = {
  FAILED: -1,
  NOT_LATEST: 0,
  LATEST: 1,
}

/**
 * @typedef {{
 *   identifier?: string,
 *   route: string,
 *   module: any
 * }} ModuleDefinition
 */

/**
 * @typedef {{
 *   port?: number,
 *   host?: string,
 *   checkVersion?: boolean,
 *   moduleDefs?: ModuleDefinition[]
 * }} NcmApiOptions
 */

/**
 * @typedef {{
 *   status: VERSION_CHECK_RESULT,
 *   ourVersion?: string,
 *   npmVersion?: string,
 * }} VersionCheckResult
 */

/**
 * @typedef {{
 *  server?: import('http').Server,
 * }} ExpressExtension
 */

/**
 * Get the module definitions dynamically.
 *
 * @param {string} modulesPath The path to modules (JS).
 * @param {Record<string, string>} [specificRoute] The specific route of specific modules.
 * @param {boolean} [doRequire] If true, require() the module directly.
 * Otherwise, print out the module path. Default to true.
 * @returns {Promise<ModuleDefinition[]>} The module definitions.
 *
 * @example getModuleDefinitions("./module", {"album_new.js": "/album/create"})
 */
async function getModulesDefinitions(
  modulesPath,
  specificRoute,
  doRequire = true,
) {
  const files = await fs.promises.readdir(modulesPath)
  const parseRoute = (/** @type {string} */ fileName) =>
    specificRoute && fileName in specificRoute
      ? specificRoute[fileName]
      : `/${fileName.replace(/\.js$/i, '').replace(/_/g, '/')}`

  const modules = files
    .reverse()
    .filter((file) => file.endsWith('.js'))
    .filter((file) => !BLOCKED_MODULE_IDENTIFIERS.has(file.split('.')[0]))
    .map((file) => {
      const identifier = file.split('.').shift()
      const route = parseRoute(file)
      const modulePath = path.join(modulesPath, file)
      const module = doRequire ? require(modulePath) : modulePath

      return { identifier, route, module }
    })

  return modules
}

/**
 * Check if the version of this API is latest.
 *
 * @returns {Promise<VersionCheckResult>} If true, this API is up-to-date;
 * otherwise, this API should be upgraded and you would
 * need to notify users to upgrade it manually.
 */
async function checkVersion() {
  return new Promise((resolve) => {
    exec('npm info NeteaseCloudMusicApiEnhanced version', (err, stdout) => {
      if (!err) {
        let version = stdout.trim()

        /**
         * @param {VERSION_CHECK_RESULT} status
         */
        const resolveStatus = (status) =>
          resolve({
            status,
            ourVersion: packageJSON.version,
            npmVersion: version,
          })

        resolveStatus(
          packageJSON.version < version
            ? VERSION_CHECK_RESULT.NOT_LATEST
            : VERSION_CHECK_RESULT.LATEST,
        )
      } else {
        resolve({
          status: VERSION_CHECK_RESULT.FAILED,
        })
      }
    })
  })
}

/**
 * 解析 TRUST_PROXY 配置；默认不信任任何转发头。
 *
 * @param {string|undefined} trustProxy 环境变量值
 * @returns {boolean|number|string} Express trust proxy 配置
 */
function parseTrustProxy(trustProxy) {
  if (trustProxy === undefined || trustProxy === null) return false
  const normalized = String(trustProxy).trim()
  if (!normalized) return false
  const lower = normalized.toLowerCase()
  if (['false', '0', 'off', 'no'].includes(lower)) return false
  if (['true', 'on', 'yes'].includes(lower)) return true
  const hops = Number(normalized)
  if (Number.isInteger(hops) && hops > 0) return hops
  return normalized
}

/**
 * 读取正整数环境变量配置，非法或未设置时使用默认值。
 *
 * @param {string} name 环境变量名
 * @param {number} fallback 默认值
 * @returns {number} 配置值
 */
function readPositiveNumberEnv(name, fallback) {
  const parsed = Number(process.env[name])
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const UPLOAD_UNACCEPTABLE_METHODS = new Set([
  'GET',
  'HEAD',
  'DELETE',
  'OPTIONS',
  'CONNECT',
  'TRACE',
])

/**
 * 判断请求是否会被 express-fileupload 当作 multipart 上传处理，
 * 以便仅为实际上传请求创建请求级私有临时目录。
 *
 * @param {import('express').Request} req 请求对象
 * @returns {boolean} 是否为合法 multipart 上传请求
 */
function isMultipartUploadRequest(req) {
  try {
    const headers = req.headers || {}
    const hasBody =
      'transfer-encoding' in headers ||
      ('content-length' in headers && headers['content-length'] !== '0')
    const contentType = headers['content-type']
    return (
      hasBody &&
      !UPLOAD_UNACCEPTABLE_METHODS.has(req.method) &&
      typeof contentType === 'string' &&
      /^multipart\//i.test(contentType) &&
      contentType.includes('boundary=')
    )
  } catch (error) {
    return false
  }
}

function createConsoleSpinner(message = '启动中') {
  if (!process.stdout.isTTY) {
    return {
      stop() {},
    }
  }

  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let index = 0
  process.stdout.write(`${frames[index]} ${message}...`)
  const timer = setInterval(() => {
    index = (index + 1) % frames.length
    process.stdout.write(`\r${frames[index]} ${message}...`)
  }, 80)

  return {
    stop() {
      clearInterval(timer)
      process.stdout.write(`\r✔ ${message} 完成。\n`)
    },
  }
}

/**
 * Construct the server of NCM API.
 *
 * @param {ModuleDefinition[]} [moduleDefs] Customized module definitions [advanced]
 * @returns {Promise<import("express").Express>} The server instance.
 */
async function constructServer(moduleDefs) {
  const app = express()
  const allowOrigins = parseCorsAllowOrigins(process.env.CORS_ALLOW_ORIGIN)
  app.disable('x-powered-by')
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY))

  /**
   * 基础安全响应头
   */
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    })
    next()
  })

  /**
   * Serving static files
   */
  app.use(express.static(path.join(__dirname, 'public')))
  /**
   * CORS & Preflight request
   */
  app.use((req, res, next) => {
    if (req.path !== '/' && !req.path.includes('.')) {
      const corsPolicy = resolveCorsPolicy(allowOrigins, req.headers.origin)
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
      }
      if (corsPolicy.varyOrigin) {
        headers.Vary = 'Origin'
      }
      if (corsPolicy.allowOrigin) {
        headers['Access-Control-Allow-Origin'] = corsPolicy.allowOrigin
        if (corsPolicy.allowCredentials) {
          headers['Access-Control-Allow-Credentials'] = 'true'
        }
        headers['Access-Control-Allow-Headers'] =
          'X-Requested-With,Content-Type'
        headers['Access-Control-Allow-Methods'] = 'PUT,POST,GET,DELETE,OPTIONS'
      }
      res.set(headers)
    }
    req.method === 'OPTIONS' ? res.status(204).end() : next()
  })

  /**
   * Cookie Parser
   */
  app.use((req, _, next) => {
    req.cookies = {}
    getCookieHeader(req.headers)
      .split(';')
      .forEach((pair) => {
        let crack = pair.indexOf('=')
        if (crack < 1 || crack == pair.length - 1) return
        req.cookies[decode(pair.slice(0, crack)).trim()] = decode(
          pair.slice(crack + 1),
        ).trim()
      })
    next()
  })

  /**
   * Body Parser and File Upload
   */
  const BODY_LIMIT_MB = readPositiveNumberEnv('MAX_BODY_SIZE_MB', 2)
  const MAX_UPLOAD_SIZE_MB = readPositiveNumberEnv('MAX_UPLOAD_SIZE_MB', 128)
  const MAX_UPLOAD_SIZE_BYTES = Math.floor(MAX_UPLOAD_SIZE_MB * 1024 * 1024)
  const MAX_UPLOAD_FILES = Math.floor(
    readPositiveNumberEnv('MAX_UPLOAD_FILES', 2),
  )
  getPrivateTempSubdir('uploads')

  app.use(express.json({ limit: `${BODY_LIMIT_MB}mb` }))
  app.use(express.urlencoded({ extended: false, limit: `${BODY_LIMIT_MB}mb` }))

  /**
   * 每个 multipart 请求使用独立私有临时子目录，并在响应结束、连接关闭、
   * 超限（abortOnLimit 直接返回 413）与写入失败 next(err) 路径统一清理。
   */
  app.use((req, res, next) => {
    if (!isMultipartUploadRequest(req)) return next()
    let requestTempDir
    try {
      requestTempDir = createPrivateUploadTempDir()
    } catch (error) {
      return next(error)
    }
    let cleanupPromise = null
    const cleanup = () => {
      if (!cleanupPromise) {
        cleanupPromise = Promise.all([
          cleanupRequestFiles(req.files),
          cleanupUploadTempDir(requestTempDir),
        ]).catch(() => {})
      }
      return cleanupPromise
    }
    res.once('finish', cleanup)
    res.once('close', cleanup)
    const uploadMiddleware = fileUpload({
      limits: {
        fileSize: MAX_UPLOAD_SIZE_BYTES,
        files: MAX_UPLOAD_FILES,
      },
      useTempFiles: true,
      tempFileDir: requestTempDir,
      tempFilePermissions: 0o600,
      abortOnLimit: true,
      parseNested: true,
      limitHandler: (request) => {
        cleanupRequestFiles(request.files).catch(() => {})
      },
    })
    uploadMiddleware(req, res, (error) => {
      if (error) {
        cleanup()
      }
      next(error)
    })
  })

  /**
   * Cache
   */
  app.use(cache('2 minutes', (_, res) => res.statusCode === 200))

  /**
   * Special Routers
   */
  const special = {
    'daily_signin.js': '/daily_signin',
    'fm_trash.js': '/fm_trash',
    'personal_fm.js': '/personal_fm',
  }

  /**
   * Load every modules in this directory
   */
  const moduleDefinitions =
    moduleDefs ||
    (await getModulesDefinitions(path.join(__dirname, 'module'), special))

  for (const moduleDef of moduleDefinitions) {
    if (
      BLOCKED_MODULE_IDENTIFIERS.has(moduleDef.identifier) ||
      moduleDef.route === '/api'
    ) {
      continue
    }
    // Register the route.
    app.all(moduleDef.route, async (req, res) => {
      ;[req.query, req.body].forEach((item) => {
        // item may be undefined (some environments / middlewares).
        // Guard access to avoid "Cannot read properties of undefined (reading 'cookie')".
        if (item && typeof item.cookie === 'string') {
          item.cookie = cookieToJson(decode(item.cookie))
        }
      })

      const queryCookie = req.query && req.query.cookie
      const bodyCookie = req.body && req.body.cookie
      const fileCookie = req.files && req.files.cookie
      const cookie = hasCookie(fileCookie)
        ? fileCookie
        : hasCookie(bodyCookie)
          ? bodyCookie
          : hasCookie(queryCookie)
            ? queryCookie
            : req.cookies
      const query = Object.assign({}, req.query, req.body, req.files, {
        cookie,
      })
      for (const key of ['domain', 'proxy', 'realIP', 'headers', 'timeout']) {
        delete query[key]
      }

      try {
        let usedCrypto = ''
        const moduleResponse = await moduleDef.module(query, (...params) => {
          const obj = [...params]
          const options = obj[2] || {}
          usedCrypto = options.crypto || ''
          let ip = ''

          if (options.randomCNIP) {
            ip = global.cnIp
          } else {
            ip = req.ip

            if (ip.substring(0, 7) == '::ffff:') {
              ip = ip.substring(7)
            }
            if (ip == '::1') {
              ip = global.cnIp
            }
          }

          obj[2] = {
            ...options,
            ip,
          }

          return request(...obj)
        })
        const displayCrypto = usedCrypto || (APP_CONF.encrypt ? 'eapi' : 'api')
        logger.info(
          `Request Success: [${displayCrypto}] ${redactUrlForLog(req.originalUrl)}`,
        )

        // 夹带私货部分：如果开启了通用解锁，并且是获取歌曲URL的接口，则尝试解锁（如果需要的话）ヾ(≧▽≦*)o
        if (
          req.baseUrl === '/song/url/v1' &&
          process.env.ENABLE_GENERAL_UNBLOCK === 'true'
        ) {
          const song = moduleResponse.body.data[0]
          if (
            song.freeTrialInfo !== null ||
            !song.url ||
            [1, 4].includes(song.fee)
          ) {
            const {
              matchID,
            } = require('@neteasecloudmusicapienhanced/unblockmusic-utils')
            logger.info('Starting unblock(uses general unblock):', req.query.id)
            const result = await matchID(req.query.id)
            song.url = result.data.url
            song.freeTrialInfo = null
            logger.info('Unblock success')
          }
          if (song.url && song.url.includes('kuwo')) {
            const proxy = process.env.PROXY_URL
            const useProxy = process.env.ENABLE_PROXY || 'false'
            if (useProxy === 'true' && proxy) {
              song.proxyUrl = proxy + song.url
            }
          }
        }

        const cookies = moduleResponse.cookie
        if (!query.noCookie) {
          if (Array.isArray(cookies) && cookies.length > 0) {
            if (req.protocol === 'https') {
              // Try to fix CORS SameSite Problem
              res.append(
                'Set-Cookie',
                cookies.map((cookie) => {
                  return cookie + '; SameSite=None; Secure'
                }),
              )
            } else {
              res.append('Set-Cookie', cookies)
            }
          }
        }
        if (moduleResponse.redirectUrl) {
          if (!isAllowedRedirectUrl(moduleResponse.redirectUrl)) {
            logger.warn('Blocked redirect target')
            res.status(400).send({
              code: 400,
              data: null,
              msg: 'Invalid redirect url',
            })
            return
          }
          res.redirect(moduleResponse.status || 302, moduleResponse.redirectUrl)
          return
        }

        res.status(moduleResponse.status).send(moduleResponse.body)
      } catch (/** @type {*} */ moduleResponse) {
        logger.error(redactUrlForLog(req.originalUrl), {
          status: moduleResponse.status,
        })
        if (!moduleResponse.body) {
          res.status(404).send({
            code: 404,
            data: null,
            msg: 'Not Found',
          })
          return
        }
        if (moduleResponse.body.code == '301')
          moduleResponse.body.msg = '需要登录'
        if (!query.noCookie) {
          res.append('Set-Cookie', moduleResponse.cookie)
        }

        res.status(moduleResponse.status).send(moduleResponse.body)
      }
    })
  }

  return app
}

/**
 * Serve the NCM API.
 * @param {NcmApiOptions} options
 * @returns {Promise<import('express').Express & ExpressExtension>}
 */
async function serveNcmApi(options) {
  const port = Number(options.port || process.env.PORT || '3000')
  const host = options.host || process.env.HOST || '127.0.0.1'

  const spinner = createConsoleSpinner('服务启动中')

  const checkVersionSubmission =
    options.checkVersion &&
    checkVersion().then(({ npmVersion, ourVersion, status }) => {
      if (status == VERSION_CHECK_RESULT.NOT_LATEST) {
        logger.warn(
          `最新版本: ${npmVersion}, 当前版本: ${ourVersion}, 请及时更新`,
        )
      }
    })
  const constructServerSubmission = constructServer(options.moduleDefs)

  const [_, app] = await Promise.all([
    checkVersionSubmission,
    constructServerSubmission,
  ])

  spinner.stop()

  /** @type {import('express').Express & ExpressExtension} */
  const appExt = app
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      reject(err)
    }
    const server = app.listen(port, host, () => {
      server.removeListener('error', onError)
      console.log(`
  ╔═╗╔═╗╦    ╔═╗╔╗╔╦ ╦╔═╗╔╗╔╔═╗╔═╗╔╦╗
  ╠═╣╠═╝║    ║╣ ║║║╠═╣╠═╣║║║║  ║╣  ║║
  ╩ ╩╩  ╩    ╚═╝╝╚╝╩ ╩╩ ╩╝╚╝╚═╝╚═╝═╩╝
    `)
      logger.info(
        `Server started successfully @ http://${host ? host : 'localhost'}:${port}`,
      )
      resolve()
    })
    server.once('error', onError)
    appExt.server = server
  })

  return appExt
}

module.exports = {
  serveNcmApi,
  getModulesDefinitions,
}
