const { getCookieHeader, hasCookie } = require('./index')
const { normalizeCrypto } = require('./security')

/**
 * 创建出站请求选项。
 *
 * 出站加密方式仅由模块显式指定；query 中的 domain、proxy、realIP、
 * timeout、crypto 与 checkToken 均不作为请求选项来源；headers 仅保留 Cookie
 * 凭据兼容读取，不作为出站请求头透传。
 *
 * @param {Record<string, any>} query 请求参数
 * @param {string} [crypto] 模块指定的加密方式
 * @param {string|boolean} [checkToken] 模块指定的反作弊 token 版本
 * @returns {Record<string, any>} 请求选项
 */
const createOption = (query, crypto = '', checkToken = false) => {
  const headerCookie = getCookieHeader(query.headers)

  return {
    crypto: normalizeCrypto(crypto),
    cookie: hasCookie(query.cookie)
      ? query.cookie
      : hasCookie(headerCookie)
        ? headerCookie
        : process.env.NETEASE_COOKIE,
    ua: typeof query.ua === 'string' ? query.ua : '',
    randomCNIP:
      process.env.ENABLE_RANDOM_CN_IP === 'true'
        ? !['false', false].includes(query.randomCNIP)
        : ['true', true].includes(query.randomCNIP),
    e_r: query.e_r || undefined,
    checkToken: checkToken || false,
  }
}

module.exports = createOption
