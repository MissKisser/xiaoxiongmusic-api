const { URL } = require('url')
const decode = require('safe-decode-uri-component')
const { APP_CONF } = require('./config.json')

const ALLOWED_CRYPTO = Object.freeze([
  'api',
  'eapi',
  'weapi',
  'linuxapi',
  'xeapi',
  'neapi',
])

const ALLOWED_REQUEST_HEADERS = Object.freeze(['x-nos-token'])

const ALLOWED_ORIGINS = new Set(
  [
    APP_CONF.domain,
    APP_CONF.apiDomain,
    APP_CONF.eapiDomain,
    APP_CONF.xeapiDomain,
    APP_CONF.neapiDomain,
    APP_CONF.clDomian,
    APP_CONF.clDomian3,
  ]
    .filter((value) => typeof value === 'string' && value.length > 0)
    .map((value) => {
      try {
        const parsed = new URL(value)
        return parsed.protocol === 'https:' ? parsed.origin : ''
      } catch (error) {
        return ''
      }
    })
    .filter(Boolean),
)

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

const SENSITIVE_QUERY_PARAM_NAMES = Object.freeze([
  'cookie',
  'password',
  'md5_password',
  'captcha',
  'phone',
  'cellphone',
  'mobile',
  'token',
  'tokenstr',
  'key',
  'uin',
  'email',
  'auth',
  'authorization',
  'session',
  'music_u',
  'music_a',
  'csrf',
  '__csrf',
  'headers',
])

const SENSITIVE_QUERY_KEYS = new Set(SENSITIVE_QUERY_PARAM_NAMES)

/**
 * 判断查询参数名是否属于敏感凭据类字段。
 *
 * @param {string} name 参数名
 * @returns {boolean} 是否敏感
 */
const isSensitiveQueryParam = (name) =>
  typeof name === 'string' &&
  SENSITIVE_QUERY_KEYS.has(name.trim().toLowerCase())

/**
 * 对访问日志中的 URL 做安全解码并掩码敏感查询参数值。
 *
 * @param {string} rawUrl 原始请求 URL
 * @returns {string} 脱敏后的 URL
 */
const redactUrlForLog = (rawUrl) => {
  const text =
    typeof rawUrl === 'string'
      ? rawUrl
      : rawUrl === undefined || rawUrl === null
        ? ''
        : String(rawUrl)
  const queryIndex = text.indexOf('?')
  if (queryIndex === -1) return decode(text)
  const pathPart = text.slice(0, queryIndex)
  const queryPart = text.slice(queryIndex + 1)
  const redactedQuery = queryPart
    .split('&')
    .map((pair) => {
      if (!pair) return pair
      const eqIndex = pair.indexOf('=')
      const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex)
      const decodedKey = decode(rawKey).trim()
      if (isSensitiveQueryParam(decodedKey)) {
        return eqIndex === -1 ? rawKey : `${rawKey}=***`
      }
      return decode(pair)
    })
    .join('&')
  return `${decode(pathPart)}?${redactedQuery}`
}

/**
 * 解析 CORS 白名单配置；未配置或配置无有效源时返回 null（默认不启用跨域响应头）。
 *
 * @param {string|undefined} corsAllowOrigin CORS_ALLOW_ORIGIN 环境变量值
 * @returns {{ wildcard: boolean, origins: string[] }|null} 解析后的策略
 */
const parseCorsAllowOrigins = (corsAllowOrigin) => {
  if (typeof corsAllowOrigin !== 'string') return null
  const entries = corsAllowOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  if (entries.length === 0) return null
  if (entries.includes('*')) {
    return { wildcard: true, origins: [] }
  }
  const origins = []
  entries.forEach((entry) => {
    try {
      const parsed = new URL(entry)
      if (
        (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        (parsed.pathname !== '/' && parsed.pathname !== '')
      ) {
        return
      }
      if (!origins.includes(parsed.origin)) origins.push(parsed.origin)
    } catch (error) {
      // 忽略无法解析的源
    }
  })
  return origins.length > 0 ? { wildcard: false, origins } : null
}

/**
 * 计算当前请求应返回的 CORS 响应头策略。
 * 未配置时不反射 Origin；通配符模式不与 Allow-Credentials 同时启用。
 *
 * @param {{ wildcard: boolean, origins: string[] }|null} policy 已解析的 CORS 策略
 * @param {string|undefined} requestOrigin 请求 Origin 头
 * @returns {{ allowOrigin: string|null, allowCredentials: boolean, varyOrigin: boolean }} 响应策略
 */
const resolveCorsPolicy = (policy, requestOrigin) => {
  if (!policy) {
    return { allowOrigin: null, allowCredentials: false, varyOrigin: false }
  }
  if (policy.wildcard) {
    return { allowOrigin: '*', allowCredentials: false, varyOrigin: false }
  }
  const origin = typeof requestOrigin === 'string' ? requestOrigin : ''
  if (origin && policy.origins.includes(origin)) {
    return { allowOrigin: origin, allowCredentials: true, varyOrigin: true }
  }
  return { allowOrigin: null, allowCredentials: false, varyOrigin: true }
}

const ALLOWED_REDIRECT_PROTOCOLS = new Set(['https:', 'http:'])
const ALLOWED_REDIRECT_HOST_SUFFIX = '.126.net'
const ALLOWED_REDIRECT_HOST = '126.net'

/**
 * 校验 302 重定向目标是否为受信任的网易 CDN 地址。
 *
 * @param {string} value 待校验的重定向地址
 * @returns {boolean} 是否允许重定向
 */
const isAllowedRedirectUrl = (value) => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    CONTROL_CHARS.test(value)
  ) {
    return false
  }
  let parsed
  try {
    parsed = new URL(value)
  } catch (error) {
    return false
  }
  if (
    !ALLOWED_REDIRECT_PROTOCOLS.has(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    return false
  }
  const hostname = parsed.hostname.toLowerCase()
  return (
    hostname === ALLOWED_REDIRECT_HOST ||
    hostname.endsWith(ALLOWED_REDIRECT_HOST_SUFFIX)
  )
}

/**
 * 校验并返回模块指定的加密方式；仅允许既有合法枚举或空值。
 *
 * @param {string} [crypto] 模块指定的加密方式
 * @returns {string} 合法加密方式或空字符串
 */
const normalizeCrypto = (crypto) => {
  if (crypto === undefined || crypto === null || crypto === '') {
    return ''
  }
  if (typeof crypto !== 'string' || !ALLOWED_CRYPTO.includes(crypto)) {
    throw new Error('Unsupported crypto')
  }
  return crypto
}

/**
 * 校验并返回服务端配置允许的出站基础域名。
 *
 * @param {string} [domain] 模块指定的基础域名
 * @returns {string} 规范化后的同源地址或空字符串
 */
const normalizeAllowedDomain = (domain) => {
  if (domain === undefined || domain === null || domain === '') {
    return ''
  }
  if (typeof domain !== 'string') {
    throw new Error('Invalid request domain')
  }
  let parsed
  try {
    parsed = new URL(domain)
  } catch (error) {
    throw new Error('Invalid request domain')
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    !ALLOWED_ORIGINS.has(parsed.origin)
  ) {
    throw new Error('Invalid request domain')
  }
  return parsed.origin
}

/**
 * 校验最终出站地址的协议、域名白名单与预期路径前缀。
 *
 * @param {string} url 最终出站地址
 * @param {string} expectedPathPrefix 预期路径前缀
 * @returns {string} 校验通过的出站地址
 */
const assertAllowedTargetUrl = (url, expectedPathPrefix) => {
  let parsed
  try {
    parsed = new URL(url)
  } catch (error) {
    throw new Error('Blocked request target')
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !ALLOWED_ORIGINS.has(parsed.origin) ||
    !parsed.pathname.startsWith(expectedPathPrefix)
  ) {
    throw new Error('Blocked request target')
  }
  return url
}

/**
 * 校验上游接口路径，仅允许以 /api/ 开头且不含路径穿越、反斜杠或控制字符。
 *
 * @param {string} uri 上游接口路径
 * @returns {string} 校验通过的路径
 */
const assertSafeRequestUri = (uri) => {
  if (
    typeof uri !== 'string' ||
    !uri.startsWith('/api/') ||
    uri.includes('..') ||
    uri.includes('\\') ||
    CONTROL_CHARS.test(uri)
  ) {
    throw new Error('Invalid request uri')
  }
  return uri
}

/**
 * 仅保留显式白名单内的自定义请求头，避免透传任意入站头。
 *
 * @param {Record<string, any>} [headers] 模块提供的请求头
 * @returns {Record<string, string>} 过滤后的请求头
 */
const sanitizeRequestHeaders = (headers) => {
  const sanitized = {}
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    return sanitized
  }
  Object.keys(headers).forEach((name) => {
    if (!ALLOWED_REQUEST_HEADERS.includes(name.toLowerCase())) return
    const value = headers[name]
    if (typeof value === 'string' || typeof value === 'number') {
      sanitized[name] = String(value)
    }
  })
  return sanitized
}

module.exports = {
  ALLOWED_CRYPTO,
  ALLOWED_ORIGINS,
  ALLOWED_REQUEST_HEADERS,
  SENSITIVE_QUERY_KEYS,
  isSensitiveQueryParam,
  redactUrlForLog,
  parseCorsAllowOrigins,
  resolveCorsPolicy,
  isAllowedRedirectUrl,
  normalizeCrypto,
  normalizeAllowedDomain,
  assertAllowedTargetUrl,
  assertSafeRequestUri,
  sanitizeRequestHeaders,
}
