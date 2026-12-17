const { cookieToJson } = require('../util/index')
const createOption = require('../util/option.js')

const API_URI_PATTERN = /^\/api\/[A-Za-z0-9._~\-/]+$/

/**
 * 校验通用网关仅可访问固定上游域名下的 /api/ 业务路径。
 *
 * @param {any} uri 目标路径
 * @returns {boolean} 是否为合法路径
 */
const isValidApiUri = (uri) =>
  typeof uri === 'string' &&
  API_URI_PATTERN.test(uri) &&
  !uri.includes('..') &&
  !uri.includes('//') &&
  !uri.includes('\\')

module.exports = (query, request) => {
  const uri = query.uri
  if (!isValidApiUri(uri)) {
    return {
      status: 400,
      body: { code: 400, msg: 'invalid uri' },
    }
  }
  let data = {}
  try {
    data =
      typeof query.data === 'string' ? JSON.parse(query.data) : query.data || {}
    if (typeof data.cookie === 'string') {
      data.cookie = cookieToJson(data.cookie)
      query.cookie = data.cookie
    }
  } catch (e) {
    data = {}
  }

  return request(uri, data, createOption(query, 'api'))
}
