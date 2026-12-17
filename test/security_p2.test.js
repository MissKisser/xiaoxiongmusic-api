const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const axiosPath = require.resolve('axios')
require(axiosPath)
const requestPath = require.resolve('../util/request')
;[
  '../module/register_checktoken_v2',
  '../module/register_checktoken_v3',
  '../module/register_neapikey',
].forEach((modulePath) => require(modulePath))

const {
  redactUrlForLog,
  parseCorsAllowOrigins,
  resolveCorsPolicy,
  isAllowedRedirectUrl,
} = require('../util/security')
const apicache = require('../util/apicache')
const logger = require('../util/logger')
const { serveNcmApi } = require('../server')
const {
  getPrivateTempDir,
  getPrivateTempSubdir,
  getPrivateTempFilePath,
  isPrivateUploadTempFilePath,
  readPrivateFileSync,
  writePrivateFileSync,
  createEmptyPrivateFileIfMissing,
} = require('../util/privateTmp')
const { saveNeapiKey } = require('../util/neapiKey')
const { cleanupRequestFiles } = require('../util/fileHelper')
const { PassThrough } = require('stream')
const { generateChainId, generateDeviceId } = require('../util/index')
const { weapi } = require('../util/crypto')
const songUpload = require('../plugins/songUpload')
const cloudUpload = require('../module/cloud')
const voiceUpload = require('../module/voice_upload')

const ENV_KEYS = [
  'CORS_ALLOW_ORIGIN',
  'TRUST_PROXY',
  'HOST',
  'MAX_BODY_SIZE_MB',
  'MAX_UPLOAD_SIZE_MB',
  'MAX_UPLOAD_FILES',
]

async function withEnv(vars, fn) {
  const previous = {}
  ENV_KEYS.forEach((key) => {
    previous[key] = process.env[key]
  })
  try {
    Object.keys(vars).forEach((key) => {
      if (vars[key] === undefined) delete process.env[key]
      else process.env[key] = String(vars[key])
    })
    return await fn()
  } finally {
    ENV_KEYS.forEach((key) => {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    })
  }
}

async function withPrivateFile(name, content, fn) {
  const previous = readPrivateFileSync(name)
  const filePath = getPrivateTempFilePath(name)
  try {
    if (content === null) {
      try {
        fs.unlinkSync(filePath)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    } else {
      writePrivateFileSync(name, content)
    }
    return await fn(filePath)
  } finally {
    if (previous === null) {
      try {
        fs.unlinkSync(filePath)
      } catch (error) {
        if (error.code !== 'ENOENT') {
          // 忽略清理失败
        }
      }
    } else {
      writePrivateFileSync(name, previous)
    }
  }
}

function httpRequest({
  port,
  host = '127.0.0.1',
  method = 'GET',
  path: requestPathValue = '/',
  headers = {},
  body,
}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = { ...headers }
    const payload =
      body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body))
    const hasContentLength = Object.keys(requestHeaders).some(
      (key) => key.toLowerCase() === 'content-length',
    )
    if (payload && !hasContentLength) {
      requestHeaders['Content-Length'] = payload.length
    }
    const req = http.request(
      { host, port, method, path: requestPathValue, headers: requestHeaders },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function buildMultipart(fields) {
  const boundary = `----xiaoxiong-p2-${crypto.randomBytes(8).toString('hex')}`
  const parts = []
  fields.forEach(({ name, filename, contentType, content }) => {
    const disposition = filename
      ? `form-data; name="${name}"; filename="${filename}"`
      : `form-data; name="${name}"`
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: ${disposition}\r\n${
          contentType ? `Content-Type: ${contentType}\r\n` : ''
        }\r\n`,
      ),
    )
    parts.push(
      Buffer.isBuffer(content) ? content : Buffer.from(String(content)),
    )
    parts.push(Buffer.from('\r\n'))
  })
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { boundary, body: Buffer.concat(parts) }
}

async function waitUntil(check, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return check()
}

async function closeApp(app) {
  await new Promise((resolve, reject) => {
    app.server.close((error) => (error ? reject(error) : resolve()))
  })
}

async function startServer(moduleDefs, options = {}) {
  const app = await serveNcmApi({
    port: '0',
    host: '127.0.0.1',
    moduleDefs,
    ...options,
  })
  if (!app.server.listening) {
    await new Promise((resolve) => app.server.once('listening', resolve))
  }
  return { app, port: app.server.address().port, close: () => closeApp(app) }
}

describe('P2-D 安全加固回归', () => {
  const savedEnv = {}

  before(() => {
    ENV_KEYS.forEach((key) => {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    })
  })

  after(() => {
    ENV_KEYS.forEach((key) => {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    })
  })

  beforeEach(() => {
    ENV_KEYS.forEach((key) => {
      delete process.env[key]
    })
    apicache.clear()
  })

  afterEach(() => {
    apicache.clear()
  })

  it('S8-02 CORS 策略默认不反射且通配符不携带凭据', () => {
    assert.strictEqual(parseCorsAllowOrigins(undefined), null)
    assert.strictEqual(parseCorsAllowOrigins(''), null)
    assert.strictEqual(parseCorsAllowOrigins('not-an-origin'), null)

    const wildcard = parseCorsAllowOrigins('*')
    assert.deepStrictEqual(wildcard, { wildcard: true, origins: [] })
    assert.deepStrictEqual(
      resolveCorsPolicy(wildcard, 'https://evil.example'),
      {
        allowOrigin: '*',
        allowCredentials: false,
        varyOrigin: false,
      },
    )
    assert.deepStrictEqual(resolveCorsPolicy(null, 'https://evil.example'), {
      allowOrigin: null,
      allowCredentials: false,
      varyOrigin: false,
    })

    const list = parseCorsAllowOrigins('https://a.example, https://b.example/')
    assert.deepStrictEqual(list, {
      wildcard: false,
      origins: ['https://a.example', 'https://b.example'],
    })
    assert.deepStrictEqual(resolveCorsPolicy(list, 'https://a.example'), {
      allowOrigin: 'https://a.example',
      allowCredentials: true,
      varyOrigin: true,
    })
    assert.deepStrictEqual(resolveCorsPolicy(list, 'https://evil.example'), {
      allowOrigin: null,
      allowCredentials: false,
      varyOrigin: true,
    })
  })

  it('S8-04 日志 URL 脱敏保留普通查询参数', () => {
    const redacted = redactUrlForLog(
      '/login/cellphone?phone=13800138000&password=p%40ss&cookie=MUSIC_U%3Dsecret&token=tok123&headers=%7B%22Cookie%22%3A%22MUSIC_U%3Dheader-cookie%22%7D&keywords=%E5%91%A8%E6%9D%B0%E4%BC%A6&page=2',
    )
    for (const secret of [
      '13800138000',
      'p@ss',
      'MUSIC_U=secret',
      'tok123',
      'header-cookie',
    ]) {
      assert.strictEqual(redacted.includes(secret), false, secret)
    }
    assert.ok(redacted.includes('phone=***'))
    assert.ok(redacted.includes('password=***'))
    assert.ok(redacted.includes('cookie=***'))
    assert.ok(redacted.includes('token=***'))
    assert.ok(redacted.includes('headers=***'))
    assert.ok(redacted.includes('keywords=周杰伦'))
    assert.ok(redacted.includes('page=2'))

    assert.strictEqual(
      redactUrlForLog('/song/url/v1?id=1&level=exhigh'),
      '/song/url/v1?id=1&level=exhigh',
    )
  })

  it('S8-07 重定向仅允许网易 126.net 主机与 http/https', () => {
    for (const allowed of [
      'https://m701.music.126.net/demo.mp3',
      'http://m10.music.126.net/2018/demo.mp3',
      'https://music.126.net/demo.mp3',
      'https://p1.music.126.net/a.jpg',
    ]) {
      assert.strictEqual(isAllowedRedirectUrl(allowed), true, allowed)
    }
    for (const blocked of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'https://evil.example/demo.mp3',
      'https://m701.music.126.net.evil.example/demo.mp3',
      'https://user:pass@m701.music.126.net/demo.mp3',
      'https://m701.music.126.net:8443/demo.mp3',
      'http://127.0.0.1/demo.mp3',
      'https://m701.music.126.net/demo\nSet-Cookie: x=1',
      undefined,
    ]) {
      assert.strictEqual(isAllowedRedirectUrl(blocked), false, String(blocked))
    }
  })

  it('S8-08 私有临时目录权限、原子写入与符号链接防护', () => {
    const privateDir = getPrivateTempDir()
    assert.notStrictEqual(path.resolve(privateDir), path.resolve(os.tmpdir()))
    assert.ok(path.basename(privateDir).startsWith('xiaoxiongmusic-api-'))
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.lstatSync(privateDir).mode & 0o777, 0o700)
    }

    const name = 'p2_test_value'
    const filePath = getPrivateTempFilePath(name)
    try {
      writePrivateFileSync(name, 'first')
      assert.strictEqual(readPrivateFileSync(name), 'first')
      if (process.platform !== 'win32') {
        assert.strictEqual(fs.lstatSync(filePath).mode & 0o777, 0o600)
      }
      writePrivateFileSync(name, 'second')
      assert.strictEqual(readPrivateFileSync(name), 'second')

      createEmptyPrivateFileIfMissing('p2_test_empty')
      assert.strictEqual(readPrivateFileSync('p2_test_empty'), '')
      writePrivateFileSync('p2_test_empty', '')
      assert.strictEqual(readPrivateFileSync('p2_test_empty'), '')
    } finally {
      for (const target of [
        filePath,
        getPrivateTempFilePath('p2_test_empty'),
      ]) {
        try {
          fs.unlinkSync(target)
        } catch (error) {
          if (error.code !== 'ENOENT') {
            // 忽略清理失败
          }
        }
      }
    }

    if (process.platform !== 'win32') {
      const targetPath = path.join(
        os.tmpdir(),
        `xiaoxiongmusic-p2-target-${crypto.randomBytes(4).toString('hex')}`,
      )
      const linkPath = getPrivateTempFilePath('p2_test_link')
      fs.writeFileSync(targetPath, 'keep-me', { mode: 0o600 })
      try {
        fs.symlinkSync(targetPath, linkPath)
        assert.strictEqual(readPrivateFileSync('p2_test_link'), null)
        writePrivateFileSync('p2_test_link', 'replaced')
        assert.strictEqual(fs.readFileSync(targetPath, 'utf-8'), 'keep-me')
        assert.strictEqual(fs.lstatSync(linkPath).isSymbolicLink(), false)
        assert.strictEqual(readPrivateFileSync('p2_test_link'), 'replaced')
        assert.strictEqual(fs.lstatSync(linkPath).mode & 0o777, 0o600)
      } finally {
        for (const target of [linkPath, targetPath]) {
          try {
            fs.unlinkSync(target)
          } catch (error) {
            if (error.code !== 'ENOENT') {
              // 忽略清理失败
            }
          }
        }
      }
    }
  })

  it('S8-08 neapi 密钥写入私有临时文件', async () => {
    await withPrivateFile('neapi_key', null, async (filePath) => {
      saveNeapiKey(
        {
          version: 7,
          keyBlob: Buffer.from('blob'),
          encryptKey: Buffer.from('enc'),
          decryptKey: Buffer.from('dec'),
        },
        60000,
      )
      const content = readPrivateFileSync('neapi_key')
      assert.ok(content)
      const stored = JSON.parse(content)
      assert.strictEqual(stored.version, 7)
      assert.strictEqual(stored.keyBlob, Buffer.from('blob').toString('base64'))
      if (process.platform !== 'win32') {
        assert.strictEqual(fs.lstatSync(filePath).mode & 0o777, 0o600)
      }
    })
    delete require.cache[require.resolve('../util/neapiKey')]
  })

  it('S8-10 弱随机替换为 CSPRNG 且保持格式', () => {
    const deviceIds = new Set()
    for (let i = 0; i < 5; i++) {
      const id = generateDeviceId()
      assert.match(id, /^[0-9A-F]{52}$/)
      deviceIds.add(id)
    }
    assert.strictEqual(deviceIds.size, 5)

    assert.match(generateChainId({}), /^v1_unknown-\d+_web_login_\d+$/)

    const first = weapi({ a: 1 })
    const second = weapi({ a: 1 })
    assert.ok(typeof first.params === 'string' && first.params.length > 0)
    assert.match(first.encSecKey, /^[0-9a-f]+$/i)
    assert.notStrictEqual(first.params, second.params)
    assert.notStrictEqual(first.encSecKey, second.encSecKey)
  })

  it('S8-10 语音上传 dupkey 保持 UUID v4 随机格式', async () => {
    const dupkeys = []
    const stubRequest = async (uri, data) => {
      if (data && data.dupkey) dupkeys.push(data.dupkey)
      if (uri === '/api/nos/token/alloc') {
        return {
          body: {
            result: {
              objectKey: 'voice/audio.mp3',
              docId: 'audio-doc-id',
              token: 'nos-token',
            },
          },
        }
      }
      return { body: { code: 200, data: { voiceId: 'voice-id' } } }
    }
    const stubAxios = async (options) => {
      if (String(options.url).includes('?uploads')) {
        return {
          data: '<InitiateMultipartUploadResult><UploadId>upload-id</UploadId></InitiateMultipartUploadResult>',
        }
      }
      if (options.method === 'put') return { headers: { etag: 'etag-1' } }
      return { data: {} }
    }
    const data = Buffer.from('audio')
    const result = await voiceUpload(
      {
        songFile: {
          name: 'episode.mp3',
          mimetype: 'audio/mpeg',
          size: data.length,
          data,
        },
        voiceListId: 'voice-list-id',
        categoryId: 'category-id',
        secondCategoryId: 'second-category-id',
      },
      stubRequest,
      { axios: stubAxios },
    )
    assert.strictEqual(result.status, 200)
    assert.strictEqual(dupkeys.length, 2)
    dupkeys.forEach((dupkey) => {
      assert.match(
        dupkey,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
    })
    assert.notStrictEqual(dupkeys[0], dupkeys[1])
  })

  it('S8-10 上传错误响应不再透出上游 detail', async () => {
    let songError
    try {
      await songUpload(
        {
          songFile: {
            name: 'a.mp3',
            md5: 'abc',
            size: 3,
            mimetype: 'audio/mpeg',
            data: Buffer.from('abc'),
          },
        },
        async () => ({
          body: { code: 400, msg: 'upstream-secret-detail', result: null },
        }),
      )
      assert.fail('songUpload should reject')
    } catch (error) {
      songError = error
    }
    assert.strictEqual(songError.status, 500)
    assert.deepStrictEqual(songError.body, {
      code: 500,
      msg: '获取上传token失败',
    })

    let cloudError
    try {
      await cloudUpload(
        {
          songFile: {
            name: 'a.mp3',
            md5: 'abc',
            size: 3,
            mimetype: 'audio/mpeg',
            data: Buffer.from('abc'),
          },
        },
        async (uri) => {
          if (uri === '/api/cloud/upload/check') {
            return { body: { code: 200, needUpload: false, songId: 1 } }
          }
          return {
            body: { code: 400, msg: 'upstream-secret-detail', result: null },
          }
        },
      )
      assert.fail('cloudUpload should reject')
    } catch (error) {
      cloudError = error
    }
    assert.strictEqual(cloudError.status, 500)
    assert.deepStrictEqual(cloudError.body, {
      code: 500,
      msg: '获取上传token失败',
    })
  })

  it('S8-04/S8-10 request 失败日志不泄露响应体且读取私有匿名 token', async () => {
    const capturedLogs = []
    const originalError = logger.error
    logger.error = (...args) => capturedLogs.push(args)
    try {
      await withPrivateFile('anonymous_token', 'p2-anon-token', async () => {
        const savedAxios = require.cache[axiosPath]
        const savedRequest = require.cache[requestPath]
        let capturedSettings = null
        const fakeAxios = async (settings) => {
          capturedSettings = settings
          return {
            status: 500,
            headers: { 'set-cookie': ['MUSIC_U=secret-cookie'] },
            data: { code: 500, msg: 'invalid', secret: 'response-secret' },
          }
        }
        require.cache[axiosPath] = {
          id: axiosPath,
          filename: axiosPath,
          loaded: true,
          exports: { __esModule: true, default: fakeAxios },
        }
        delete require.cache[requestPath]
        try {
          const freshRequest = require('../util/request')
          await assert.rejects(() =>
            freshRequest('/api/test/path', {}, { crypto: 'api' }),
          )
          assert.ok(capturedSettings)
          assert.ok(
            String(capturedSettings.headers.Cookie).includes(
              'MUSIC_A=p2-anon-token',
            ),
          )
          assert.strictEqual(capturedSettings.timeout, undefined)
        } finally {
          if (savedAxios) require.cache[axiosPath] = savedAxios
          else delete require.cache[axiosPath]
          if (savedRequest) require.cache[requestPath] = savedRequest
          else delete require.cache[requestPath]
        }
      })
    } finally {
      logger.error = originalError
    }
    const logText = JSON.stringify(capturedLogs)
    assert.strictEqual(logText.includes('response-secret'), false)
    assert.strictEqual(logText.includes('secret-cookie'), false)
    assert.strictEqual(logText.includes('p2-anon-token'), false)
    assert.ok(capturedLogs.some((args) => args[0] === '[ERR]'))
  })

  it('S8-02/S8-09 默认 CORS、白名单/通配符实际响应与安全头生效', async () => {
    const moduleDefs = [
      {
        identifier: 'echo_cors',
        route: '/echo_cors',
        module: async () => ({ status: 200, body: { code: 200, ok: true } }),
      },
    ]

    const unset = await startServer(moduleDefs)
    try {
      const res = await httpRequest({
        port: unset.port,
        path: '/echo_cors',
        headers: { Origin: 'https://evil.example' },
      })
      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.headers['access-control-allow-origin'], undefined)
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
      )
      assert.strictEqual(res.headers['x-content-type-options'], 'nosniff')
      assert.strictEqual(res.headers['x-frame-options'], 'DENY')
      assert.strictEqual(res.headers['referrer-policy'], 'no-referrer')
      assert.strictEqual(res.headers['x-powered-by'], undefined)

      const preflight = await httpRequest({
        port: unset.port,
        method: 'OPTIONS',
        path: '/echo_cors',
        headers: {
          Origin: 'https://evil.example',
          'Access-Control-Request-Method': 'POST',
        },
      })
      assert.strictEqual(preflight.status, 204)
      assert.strictEqual(
        preflight.headers['access-control-allow-origin'],
        undefined,
      )
      assert.strictEqual(
        preflight.headers['access-control-allow-credentials'],
        undefined,
      )

      const staticRes = await httpRequest({
        port: unset.port,
        path: '/index.html',
      })
      assert.strictEqual(staticRes.status, 200)
      assert.strictEqual(staticRes.headers['x-content-type-options'], 'nosniff')
      assert.strictEqual(staticRes.headers['x-frame-options'], 'DENY')
      assert.strictEqual(staticRes.headers['referrer-policy'], 'no-referrer')
      assert.strictEqual(staticRes.headers['x-powered-by'], undefined)
    } finally {
      await unset.close()
    }

    await withEnv(
      { CORS_ALLOW_ORIGIN: 'https://allowed.example, https://second.example' },
      async () => {
        const server = await startServer(moduleDefs)
        try {
          const allowed = await httpRequest({
            port: server.port,
            path: '/echo_cors',
            headers: { Origin: 'https://allowed.example' },
          })
          assert.strictEqual(
            allowed.headers['access-control-allow-origin'],
            'https://allowed.example',
          )
          assert.strictEqual(
            allowed.headers['access-control-allow-credentials'],
            'true',
          )
          assert.match(String(allowed.headers.vary), /Origin/)

          const allowedPreflight = await httpRequest({
            port: server.port,
            method: 'OPTIONS',
            path: '/echo_cors',
            headers: {
              Origin: 'https://allowed.example',
              'Access-Control-Request-Method': 'POST',
            },
          })
          assert.strictEqual(allowedPreflight.status, 204)
          assert.strictEqual(
            allowedPreflight.headers['access-control-allow-origin'],
            'https://allowed.example',
          )
          assert.strictEqual(
            allowedPreflight.headers['access-control-allow-credentials'],
            'true',
          )

          const blocked = await httpRequest({
            port: server.port,
            path: '/echo_cors',
            headers: { Origin: 'https://evil.example' },
          })
          assert.strictEqual(
            blocked.headers['access-control-allow-origin'],
            undefined,
          )
          assert.strictEqual(
            blocked.headers['access-control-allow-credentials'],
            undefined,
          )
          assert.match(String(blocked.headers.vary), /Origin/)
        } finally {
          await server.close()
        }
      },
    )

    await withEnv({ CORS_ALLOW_ORIGIN: '*' }, async () => {
      const server = await startServer(moduleDefs)
      try {
        const wildcard = await httpRequest({
          port: server.port,
          path: '/echo_cors',
          headers: { Origin: 'https://any.example' },
        })
        assert.strictEqual(wildcard.headers['access-control-allow-origin'], '*')
        assert.strictEqual(
          wildcard.headers['access-control-allow-credentials'],
          undefined,
        )
      } finally {
        await server.close()
      }
    })
  })

  it('S8-09 默认仅监听 127.0.0.1 且 trust proxy 默认关闭可配置', async () => {
    const moduleDefs = [
      {
        identifier: 'echo_trust',
        route: '/echo_trust',
        module: async () => ({ status: 200, body: { code: 200 } }),
      },
    ]
    const appDefault = await serveNcmApi({ port: '0', moduleDefs })
    try {
      if (!appDefault.server.listening) {
        await new Promise((resolve) =>
          appDefault.server.once('listening', resolve),
        )
      }
      assert.strictEqual(appDefault.server.address().address, '127.0.0.1')
      assert.strictEqual(appDefault.get('trust proxy'), false)
    } finally {
      await closeApp(appDefault)
    }

    await withEnv({ TRUST_PROXY: '1' }, async () => {
      const appTrusted = await serveNcmApi({
        port: '0',
        host: '127.0.0.1',
        moduleDefs,
      })
      try {
        if (!appTrusted.server.listening) {
          await new Promise((resolve) =>
            appTrusted.server.once('listening', resolve),
          )
        }
        assert.strictEqual(appTrusted.get('trust proxy'), 1)
      } finally {
        await closeApp(appTrusted)
      }
    })
  })

  it('S8-03 缓存仅匿名 GET/HEAD 且隔离方法、请求体并过滤 Set-Cookie', async () => {
    let hits = 0
    const moduleDefs = [
      {
        identifier: 'cache_public',
        route: '/cache/public',
        module: (query) => ({
          status: 200,
          body: { code: 200, hits: ++hits, id: query.id },
        }),
      },
      {
        identifier: 'cache_cookie',
        route: '/cache/cookie',
        module: () => ({
          status: 200,
          body: { code: 200, hits: ++hits },
          cookie: ['MUSIC_U=secret-cookie'],
        }),
      },
    ]
    const server = await startServer(moduleDefs)
    try {
      const first = await httpRequest({
        port: server.port,
        path: '/cache/public?x=1',
      })
      const second = await httpRequest({
        port: server.port,
        path: '/cache/public?x=1',
      })
      assert.strictEqual(first.status, 200)
      assert.strictEqual(JSON.parse(first.body).hits, 1)
      assert.strictEqual(JSON.parse(second.body).hits, 1)

      const differentQuery = await httpRequest({
        port: server.port,
        path: '/cache/public?x=2',
      })
      assert.strictEqual(JSON.parse(differentQuery.body).hits, 2)

      const bodyA = await httpRequest({
        port: server.port,
        method: 'GET',
        path: '/cache/public?kind=body',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'a' }),
      })
      const bodyB = await httpRequest({
        port: server.port,
        method: 'GET',
        path: '/cache/public?kind=body',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'b' }),
      })
      assert.strictEqual(JSON.parse(bodyA.body).id, 'a')
      assert.strictEqual(JSON.parse(bodyB.body).id, 'b')
      assert.strictEqual(JSON.parse(bodyA.body).hits, 3)
      assert.strictEqual(JSON.parse(bodyB.body).hits, 4)

      const credentialQueryA = await httpRequest({
        port: server.port,
        path: '/cache/public?x=3&cookie=MUSIC_U%3Dsecret',
      })
      const credentialQueryB = await httpRequest({
        port: server.port,
        path: '/cache/public?x=3&cookie=MUSIC_U%3Dsecret',
      })
      assert.strictEqual(JSON.parse(credentialQueryA.body).hits, 5)
      assert.strictEqual(JSON.parse(credentialQueryB.body).hits, 6)

      const cookieHeaderA = await httpRequest({
        port: server.port,
        path: '/cache/public?x=4',
        headers: { Cookie: 'MUSIC_U=header-secret' },
      })
      const cookieHeaderB = await httpRequest({
        port: server.port,
        path: '/cache/public?x=4',
        headers: { Cookie: 'MUSIC_U=header-secret' },
      })
      assert.strictEqual(JSON.parse(cookieHeaderA.body).hits, 7)
      assert.strictEqual(JSON.parse(cookieHeaderB.body).hits, 8)

      const postA = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/cache/public?kind=post',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1' }),
      })
      const postB = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/cache/public?kind=post',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p2' }),
      })
      assert.strictEqual(JSON.parse(postA.body).id, 'p1')
      assert.strictEqual(JSON.parse(postB.body).id, 'p2')
      assert.strictEqual(JSON.parse(postA.body).hits, 9)
      assert.strictEqual(JSON.parse(postB.body).hits, 10)

      assert.ok(apicache.options().headerBlacklist.includes('set-cookie'))
      const setCookieFirst = await httpRequest({
        port: server.port,
        path: '/cache/cookie',
      })
      const setCookieSecond = await httpRequest({
        port: server.port,
        path: '/cache/cookie',
      })
      assert.strictEqual(JSON.parse(setCookieFirst.body).hits, 11)
      assert.strictEqual(JSON.parse(setCookieSecond.body).hits, 12)
      assert.ok(
        String(setCookieFirst.headers['set-cookie']).includes(
          'MUSIC_U=secret-cookie',
        ),
      )
      assert.ok(
        String(setCookieSecond.headers['set-cookie']).includes(
          'MUSIC_U=secret-cookie',
        ),
      )
    } finally {
      await server.close()
    }
  })

  it('S8-05 请求体默认限额收紧且可通过环境变量调整', async () => {
    const moduleDefs = [
      {
        identifier: 'limit_echo',
        route: '/limit/echo',
        module: (query) => ({
          status: 200,
          body: {
            code: 200,
            size: typeof query.payload === 'string' ? query.payload.length : 0,
          },
        }),
      },
    ]
    const bigLength = 2 * 1024 * 1024 + 200 * 1024
    const payload = JSON.stringify({ payload: 'a'.repeat(bigLength) })

    const server = await startServer(moduleDefs)
    try {
      const rejected = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/limit/echo',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      })
      assert.strictEqual(rejected.status, 413)
      const accepted = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/limit/echo',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: 'ok' }),
      })
      assert.strictEqual(accepted.status, 200)
      assert.strictEqual(JSON.parse(accepted.body).size, 2)
    } finally {
      await server.close()
    }

    await withEnv({ MAX_BODY_SIZE_MB: '3' }, async () => {
      const relaxed = await startServer(moduleDefs)
      try {
        const accepted = await httpRequest({
          port: relaxed.port,
          method: 'POST',
          path: '/limit/echo',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        })
        assert.strictEqual(accepted.status, 200)
        assert.strictEqual(JSON.parse(accepted.body).size, bigLength)
      } finally {
        await relaxed.close()
      }
    })
  })

  it('S8-05/S8-08 上传临时目录私有权限、响应后清理与限额', async () => {
    let observed = []
    const moduleDefs = [
      {
        identifier: 'upload_probe',
        route: '/upload/probe',
        module: async (query) => {
          const files = ['file', 'file1', 'file2', 'file3']
            .map((key) => query[key])
            .filter(Boolean)
          observed = files.map((file) => ({
            name: file.name,
            size: file.size,
            tempFilePath: file.tempFilePath,
            content: fs.readFileSync(file.tempFilePath, 'utf8'),
            mode:
              process.platform === 'win32'
                ? null
                : fs.lstatSync(file.tempFilePath).mode & 0o777,
          }))
          return {
            status: 200,
            body: {
              code: 200,
              count: observed.length,
              content: observed.map((item) => item.content).join(','),
            },
          }
        },
      },
    ]

    const server = await startServer(moduleDefs)
    try {
      const uploadDir = getPrivateTempSubdir('uploads')
      if (process.platform !== 'win32') {
        assert.strictEqual(fs.lstatSync(uploadDir).mode & 0o777, 0o700)
      }

      const single = buildMultipart([
        {
          name: 'file',
          filename: 'a.txt',
          contentType: 'text/plain',
          content: 'hello-upload',
        },
      ])
      const res = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/upload/probe',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${single.boundary}`,
        },
        body: single.body,
      })
      assert.strictEqual(res.status, 200)
      assert.strictEqual(JSON.parse(res.body).content, 'hello-upload')
      assert.strictEqual(observed.length, 1)
      const tempPath = observed[0].tempFilePath
      assert.strictEqual(isPrivateUploadTempFilePath(tempPath), true)
      if (process.platform !== 'win32') {
        assert.strictEqual(observed[0].mode, 0o600)
      }
      assert.strictEqual(await waitUntil(() => !fs.existsSync(tempPath)), true)

      observed = []
      const two = buildMultipart([
        {
          name: 'file1',
          filename: '1.txt',
          contentType: 'text/plain',
          content: 'one',
        },
        {
          name: 'file2',
          filename: '2.txt',
          contentType: 'text/plain',
          content: 'two',
        },
      ])
      const twoRes = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/upload/probe',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${two.boundary}`,
        },
        body: two.body,
      })
      assert.strictEqual(twoRes.status, 200)
      assert.strictEqual(JSON.parse(twoRes.body).count, 2)
      const twoPaths = observed.map((item) => item.tempFilePath)
      assert.strictEqual(
        await waitUntil(() => twoPaths.every((p) => !fs.existsSync(p))),
        true,
      )

      observed = []
      const three = buildMultipart([
        {
          name: 'file1',
          filename: '1.txt',
          contentType: 'text/plain',
          content: 'one',
        },
        {
          name: 'file2',
          filename: '2.txt',
          contentType: 'text/plain',
          content: 'two',
        },
        {
          name: 'file3',
          filename: '3.txt',
          contentType: 'text/plain',
          content: 'three',
        },
      ])
      const threeRes = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/upload/probe',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${three.boundary}`,
        },
        body: three.body,
      })
      assert.strictEqual(threeRes.status, 200)
      assert.ok(JSON.parse(threeRes.body).count <= 2)
      const threePaths = observed.map((item) => item.tempFilePath)
      assert.strictEqual(
        await waitUntil(() => threePaths.every((p) => !fs.existsSync(p))),
        true,
      )
    } finally {
      await server.close()
    }

    await withEnv({ MAX_UPLOAD_SIZE_MB: '0.001' }, async () => {
      const limited = await startServer(moduleDefs)
      try {
        const big = buildMultipart([
          {
            name: 'file',
            filename: 'big.bin',
            contentType: 'application/octet-stream',
            content: Buffer.alloc(2048, 1),
          },
        ])
        const res = await httpRequest({
          port: limited.port,
          method: 'POST',
          path: '/upload/probe',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${big.boundary}`,
          },
          body: big.body,
        })
        assert.strictEqual(res.status, 413)
      } finally {
        await limited.close()
      }
    })
  })

  it('S8-07 302 仅跳转受信任 CDN，非法地址返回 400 且不回放', async () => {
    const moduleDefs = [
      {
        identifier: 'redirect_valid',
        route: '/redirect/valid',
        module: async () => ({
          status: 302,
          body: '',
          cookie: ['MUSIC_U=redirect-cookie'],
          redirectUrl: 'https://m701.music.126.net/demo.mp3',
        }),
      },
      {
        identifier: 'redirect_http',
        route: '/redirect/http',
        module: async () => ({
          status: 302,
          body: '',
          redirectUrl: 'http://m10.music.126.net/demo.mp3',
        }),
      },
      {
        identifier: 'redirect_evil',
        route: '/redirect/evil',
        module: async () => ({
          status: 302,
          body: '',
          redirectUrl: 'https://evil.example/phish',
        }),
      },
      {
        identifier: 'redirect_js',
        route: '/redirect/js',
        module: async () => ({
          status: 302,
          body: '',
          redirectUrl: 'javascript:alert(1)',
        }),
      },
    ]
    const server = await startServer(moduleDefs)
    try {
      const valid = await httpRequest({
        port: server.port,
        path: '/redirect/valid',
      })
      assert.strictEqual(valid.status, 302)
      assert.strictEqual(
        valid.headers.location,
        'https://m701.music.126.net/demo.mp3',
      )
      assert.ok(
        String(valid.headers['set-cookie']).includes('MUSIC_U=redirect-cookie'),
      )

      const httpRes = await httpRequest({
        port: server.port,
        path: '/redirect/http',
      })
      assert.strictEqual(httpRes.status, 302)
      assert.strictEqual(
        httpRes.headers.location,
        'http://m10.music.126.net/demo.mp3',
      )

      const evil = await httpRequest({
        port: server.port,
        path: '/redirect/evil',
      })
      assert.strictEqual(evil.status, 400)
      assert.strictEqual(evil.headers.location, undefined)
      assert.strictEqual(JSON.parse(evil.body).code, 400)

      const js = await httpRequest({
        port: server.port,
        path: '/redirect/js',
      })
      assert.strictEqual(js.status, 400)
      assert.strictEqual(js.headers.location, undefined)
    } finally {
      await server.close()
    }
  })

  it('S8-03 缓存补充覆盖 Origin/Authorization/HEAD/敏感查询参数', async () => {
    let hits = 0
    const moduleDefs = [
      {
        identifier: 'cache_extra',
        route: '/cache/extra',
        module: (query) => ({
          status: 200,
          body: { code: 200, hits: ++hits, id: query.id },
        }),
      },
    ]
    const server = await startServer(moduleDefs)
    try {
      const originA = await httpRequest({
        port: server.port,
        path: '/cache/extra?o=1',
        headers: { Origin: 'https://a.example' },
      })
      const originARepeat = await httpRequest({
        port: server.port,
        path: '/cache/extra?o=1',
        headers: { Origin: 'https://a.example' },
      })
      assert.strictEqual(JSON.parse(originA.body).hits, 1)
      assert.strictEqual(JSON.parse(originARepeat.body).hits, 1)

      const originB = await httpRequest({
        port: server.port,
        path: '/cache/extra?o=1',
        headers: { Origin: 'https://b.example' },
      })
      assert.strictEqual(JSON.parse(originB.body).hits, 2)

      const authFirst = await httpRequest({
        port: server.port,
        path: '/cache/extra?a=1',
        headers: { Authorization: 'Bearer secret-token' },
      })
      const authSecond = await httpRequest({
        port: server.port,
        path: '/cache/extra?a=1',
        headers: { Authorization: 'Bearer secret-token' },
      })
      assert.notStrictEqual(
        JSON.parse(authFirst.body).hits,
        JSON.parse(authSecond.body).hits,
      )

      const hitsBeforeHead = hits
      const headRes = await httpRequest({
        port: server.port,
        method: 'HEAD',
        path: '/cache/extra?h=1',
      })
      assert.strictEqual(headRes.status, 200)
      assert.strictEqual(headRes.body, '')
      const getAfterHead = await httpRequest({
        port: server.port,
        path: '/cache/extra?h=1',
      })
      assert.strictEqual(JSON.parse(getAfterHead.body).hits, hitsBeforeHead + 2)

      for (const [index, sensitive] of [
        'phone=13800138000',
        'password=p%40ss',
        'token=tok123',
        'headers=%7B%22Cookie%22%3A%22secret-query-cookie%22%7D',
      ].entries()) {
        const path = `/cache/extra?q=${index}&${sensitive}`
        const first = await httpRequest({ port: server.port, path })
        const second = await httpRequest({ port: server.port, path })
        assert.notStrictEqual(
          JSON.parse(first.body).hits,
          JSON.parse(second.body).hits,
          sensitive,
        )
      }
    } finally {
      await server.close()
    }
  })

  it('S8-04 server 成功与失败访问日志均脱敏且失败日志不含响应体', async () => {
    const infoLogs = []
    const errorLogs = []
    const originalInfo = logger.info
    const originalError = logger.error
    logger.info = (...args) => infoLogs.push(args)
    logger.error = (...args) => errorLogs.push(args)
    const moduleDefs = [
      {
        identifier: 'log_ok',
        route: '/log/ok',
        module: async () => ({ status: 200, body: { code: 200 } }),
      },
      {
        identifier: 'log_fail',
        route: '/log/fail',
        module: async () => {
          throw { status: 502, body: { code: 502, msg: 'upstream failed' } }
        },
      },
    ]
    let server
    try {
      server = await startServer(moduleDefs)
      const query =
        'phone=13800138000&password=p%40ss&cookie=MUSIC_U%3Dsecret&token=tok123&headers=%7B%22Cookie%22%3A%22header-secret-value%22%7D&keywords=%E5%91%A8%E6%9D%B0%E4%BC%A6&page=2'
      const okRes = await httpRequest({
        port: server.port,
        path: `/log/ok?${query}`,
      })
      assert.strictEqual(okRes.status, 200)
      const failRes = await httpRequest({
        port: server.port,
        path: `/log/fail?${query}`,
      })
      assert.strictEqual(failRes.status, 502)
    } finally {
      if (server) await server.close()
      logger.info = originalInfo
      logger.error = originalError
    }

    const allLogs = JSON.stringify({ infoLogs, errorLogs })
    for (const secret of [
      '13800138000',
      'p@ss',
      'MUSIC_U=secret',
      'tok123',
      'header-secret-value',
    ]) {
      assert.strictEqual(allLogs.includes(secret), false, secret)
    }
    const okLog = infoLogs.find((args) => String(args[0]).includes('/log/ok'))
    assert.ok(okLog)
    assert.ok(String(okLog[0]).includes('keywords=周杰伦'))
    assert.strictEqual(String(okLog[0]).includes('cookie=***'), true)
    const failLog = errorLogs.find((args) =>
      String(args[0]).includes('/log/fail'),
    )
    assert.ok(failLog)
    assert.deepStrictEqual(Object.keys(failLog[1]), ['status'])
    assert.strictEqual(failLog[1].status, 502)
  })

  it('S8-05 嵌套 multipart 字段名与 404 路径临时文件均会清理', async () => {
    const uploadDir = getPrivateTempSubdir('uploads')
    const directPaths = ['direct-a', 'direct-b'].map((name) =>
      path.join(
        uploadDir,
        `${name}-${crypto.randomBytes(4).toString('hex')}.tmp`,
      ),
    )
    directPaths.forEach((filePath) =>
      fs.writeFileSync(filePath, 'x', { mode: 0o600 }),
    )
    await cleanupRequestFiles({
      nested: { list: [{ tempFilePath: directPaths[0] }] },
      'deep.level': { file: { tempFilePath: directPaths[1] } },
      data: Buffer.from('not-a-file'),
    })
    assert.strictEqual(
      directPaths.every((filePath) => !fs.existsSync(filePath)),
      true,
    )

    let observed = []
    const moduleDefs = [
      {
        identifier: 'upload_nested',
        route: '/upload/nested',
        module: async (query) => {
          const files = [query.a && query.a.b, query.c && query.c.d].filter(
            Boolean,
          )
          observed = files.map((file) => ({
            content: fs.readFileSync(file.tempFilePath, 'utf8'),
            tempFilePath: file.tempFilePath,
          }))
          return {
            status: 200,
            body: {
              code: 200,
              count: files.length,
              content: observed.map((item) => item.content).join(','),
            },
          }
        },
      },
    ]
    const server = await startServer(moduleDefs)
    try {
      const nested = buildMultipart([
        {
          name: 'a[b]',
          filename: 'one.txt',
          contentType: 'text/plain',
          content: 'nested-one',
        },
        {
          name: 'c.d',
          filename: 'two.txt',
          contentType: 'text/plain',
          content: 'nested-two',
        },
      ])
      const nestedRes = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/upload/nested',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${nested.boundary}`,
        },
        body: nested.body,
      })
      assert.strictEqual(nestedRes.status, 200)
      assert.strictEqual(JSON.parse(nestedRes.body).count, 2)
      assert.strictEqual(
        JSON.parse(nestedRes.body).content,
        'nested-one,nested-two',
      )
      const nestedPaths = observed.map((item) => item.tempFilePath)
      assert.strictEqual(
        nestedPaths.every((filePath) => isPrivateUploadTempFilePath(filePath)),
        true,
      )
      assert.strictEqual(
        await waitUntil(
          () => nestedPaths.every((filePath) => !fs.existsSync(filePath)),
          2000,
        ),
        true,
      )

      const beforeFiles = new Set(fs.readdirSync(uploadDir))
      const missing = buildMultipart([
        {
          name: 'x[y]',
          filename: 'orphan.txt',
          contentType: 'text/plain',
          content: 'orphan-content',
        },
      ])
      const missingRes = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/missing/nested/upload',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${missing.boundary}`,
        },
        body: missing.body,
      })
      assert.strictEqual(missingRes.status, 404)
      assert.strictEqual(
        await waitUntil(
          () =>
            fs
              .readdirSync(uploadDir)
              .every((fileName) => beforeFiles.has(fileName)),
          2000,
        ),
        true,
      )
    } finally {
      await server.close()
    }
  })

  it('S8-05 abortOnLimit 413 时清理同请求已落盘临时文件', async () => {
    const moduleDefs = [
      {
        identifier: 'upload_limit_probe',
        route: '/upload/limit-probe',
        module: async () => ({ status: 200, body: { code: 200 } }),
      },
    ]
    await withEnv({ MAX_UPLOAD_SIZE_MB: '0.001' }, async () => {
      const server = await startServer(moduleDefs)
      try {
        const uploadDir = getPrivateTempSubdir('uploads')
        const beforeFiles = new Set(fs.readdirSync(uploadDir))
        const multi = buildMultipart([
          {
            name: 'file1',
            filename: 'ok.txt',
            contentType: 'text/plain',
            content: 'small-ok-file',
          },
          {
            name: 'file2',
            filename: 'big.bin',
            contentType: 'application/octet-stream',
            content: Buffer.alloc(2048, 1),
          },
        ])
        const res = await httpRequest({
          port: server.port,
          method: 'POST',
          path: '/upload/limit-probe',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${multi.boundary}`,
          },
          body: multi.body,
        })
        assert.strictEqual(res.status, 413)
        assert.strictEqual(
          await waitUntil(
            () =>
              fs
                .readdirSync(uploadDir)
                .every((fileName) => beforeFiles.has(fileName)),
            2000,
          ),
          true,
        )
      } finally {
        await server.close()
      }
    })
  })

  it('S8-05 writePromise 失败 next(err) 路径清理已落盘临时文件', async () => {
    const moduleDefs = [
      {
        identifier: 'upload_error_probe',
        route: '/upload/error-probe',
        module: async () => ({ status: 200, body: { code: 200 } }),
      },
    ]
    const server = await startServer(moduleDefs)
    const originalCreateWriteStream = fs.createWriteStream
    let uploadStreamCalls = 0
    try {
      const uploadDir = getPrivateTempSubdir('uploads')
      const beforeFiles = new Set(fs.readdirSync(uploadDir))
      fs.createWriteStream = function patchedCreateWriteStream(
        targetPath,
        ...rest
      ) {
        if (
          isPrivateUploadTempFilePath(String(targetPath)) &&
          ++uploadStreamCalls === 2
        ) {
          const stream = new PassThrough()
          process.nextTick(() =>
            stream.emit('error', new Error('simulated write failure')),
          )
          return stream
        }
        return originalCreateWriteStream.call(fs, targetPath, ...rest)
      }
      const two = buildMultipart([
        {
          name: 'file1',
          filename: 'first.txt',
          contentType: 'text/plain',
          content: 'first-file',
        },
        {
          name: 'file2',
          filename: 'second.txt',
          contentType: 'text/plain',
          content: 'second-file',
        },
      ])
      const res = await httpRequest({
        port: server.port,
        method: 'POST',
        path: '/upload/error-probe',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${two.boundary}`,
        },
        body: two.body,
      })
      assert.strictEqual(res.status, 500)
      assert.ok(uploadStreamCalls >= 2)
      assert.strictEqual(
        await waitUntil(
          () =>
            fs
              .readdirSync(uploadDir)
              .every((fileName) => beforeFiles.has(fileName)),
          2000,
        ),
        true,
      )
    } finally {
      fs.createWriteStream = originalCreateWriteStream
      await server.close()
    }
  })

  it('S8-04 generateConfig 启动失败日志仅输出脱敏摘要', async () => {
    const modulePaths = [
      require.resolve('../main'),
      require.resolve('../util/xeapiKey'),
      require.resolve('../module/register_neapikey'),
      require.resolve('../util/neapiKey'),
      require.resolve('../generateConfig'),
    ]
    const saved = new Map()
    modulePaths.forEach((modulePath) => {
      if (require.cache[modulePath])
        saved.set(modulePath, require.cache[modulePath])
    })
    const setStub = (modulePath, exports) => {
      require.cache[modulePath] = {
        id: modulePath,
        filename: modulePath,
        loaded: true,
        exports,
      }
    }
    setStub(modulePaths[0], {
      register_anonimous: async () => {
        throw {
          status: 502,
          body: {
            code: 502,
            msg: 'anon-login-fail',
            cookie: ['MUSIC_U=startup-secret-cookie'],
            detail: 'startup-secret-response',
          },
          cookie: ['MUSIC_U=startup-secret-cookie'],
        }
      },
    })
    setStub(modulePaths[1], {
      getXeapiPublicKey: async () => {
        const error = new Error('xeapi startup failed')
        error.status = 500
        error.config = {
          headers: { Cookie: 'deviceId=secret-device-cookie' },
        }
        error.response = { data: { secret: 'xeapi-secret-detail' } }
        error.cookie = ['MUSIC_A=secret-xeapi-cookie']
        throw error
      },
    })
    setStub(modulePaths[2], async () => {
      throw {
        status: 502,
        body: {
          code: 502,
          msg: 'neapi startup fail',
          cookie: ['MUSIC_U=neapi-secret'],
        },
      }
    })
    setStub(modulePaths[3], { loadNeapiKey: () => null })
    delete require.cache[modulePaths[4]]

    const startupErrors = []
    const originalError = logger.error
    logger.error = (...args) => startupErrors.push(args)
    try {
      const freshGenerateConfig = require('../generateConfig')
      await freshGenerateConfig()
    } finally {
      logger.error = originalError
      modulePaths.forEach((modulePath) => {
        const savedModule = saved.get(modulePath)
        if (savedModule) require.cache[modulePath] = savedModule
        else delete require.cache[modulePath]
      })
    }

    assert.strictEqual(startupErrors.length, 3)
    const logText = JSON.stringify(startupErrors)
    for (const secret of [
      'startup-secret-cookie',
      'startup-secret-response',
      'secret-device-cookie',
      'xeapi-secret-detail',
      'secret-xeapi-cookie',
      'neapi-secret',
    ]) {
      assert.strictEqual(logText.includes(secret), false, secret)
    }
    assert.ok(logText.includes('anon-login-fail'))
    assert.ok(logText.includes('xeapi startup failed'))
    assert.ok(logText.includes('neapi startup fail'))
    startupErrors.forEach((args) => {
      assert.ok(args[1] && typeof args[1] === 'object')
      assert.ok(
        Object.keys(args[1]).every((key) =>
          ['status', 'code', 'message'].includes(key),
        ),
      )
      if (typeof args[1].message === 'string') {
        assert.ok(args[1].message.length <= 200)
      }
    })
    assert.ok(
      startupErrors.some(
        (args) => args[1].status === 502 && args[1].code === 502,
      ),
    )
  })
})
