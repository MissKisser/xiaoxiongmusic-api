const { register_anonimous } = require('./main')
const { cookieToJson, generateRandomChineseIP } = require('./util/index')
const { getXeapiPublicKey } = require('./util/xeapiKey')
const { loadNeapiKey } = require('./util/neapiKey')
const registerNeapikey = require('./module/register_neapikey')
const {
  readPrivateFileSync,
  writePrivateFileSync,
} = require('./util/privateTmp')
const logger = require('./util/logger.js')

/**
 * 提取启动阶段错误的安全摘要，避免 Cookie、请求头与上游响应体进入日志。
 *
 * @param {any} error 捕获的错误对象
 * @returns {{ status?: number, code?: any, message?: string }} 脱敏摘要
 */
const summarizeStartupError = (error) => {
  const summary = {}
  if (!error || typeof error !== 'object') {
    summary.message = String(error === undefined ? '' : error).slice(0, 200)
    return summary
  }
  if (typeof error.status === 'number') {
    summary.status = error.status
  }
  const body = error.body && typeof error.body === 'object' ? error.body : null
  if (body && body.code !== undefined && typeof body.code !== 'object') {
    summary.code = body.code
  }
  let message = ''
  if (typeof error.message === 'string') {
    message = error.message
  } else if (body && typeof body.msg === 'string') {
    message = body.msg
  }
  if (message) {
    summary.message = message.slice(0, 200)
  }
  return summary
}

async function generateConfig() {
  global.cnIp = generateRandomChineseIP()
  try {
    const res = await register_anonimous()
    const cookie = res.body.cookie
    if (cookie) {
      const cookieObj = cookieToJson(cookie)
      if (
        typeof cookieObj.MUSIC_A === 'string' &&
        cookieObj.MUSIC_A.length > 0
      ) {
        writePrivateFileSync('anonymous_token', cookieObj.MUSIC_A)
      }
    }
  } catch (error) {
    logger.error(
      'generateConfig anonymous_token 更新失败:',
      summarizeStartupError(error),
    )
  }
  try {
    let currentPublicKey = {}
    try {
      const storedKey = readPrivateFileSync('xeapi_public_key')
      if (storedKey) currentPublicKey = JSON.parse(storedKey)
    } catch (_) {}
    const publicKey = await getXeapiPublicKey(currentPublicKey, global.deviceId)
    writePrivateFileSync('xeapi_public_key', JSON.stringify(publicKey))
  } catch (error) {
    logger.error(
      'generateConfig xeapi_public_key 更新失败:',
      summarizeStartupError(error),
    )
  }
  try {
    const current = loadNeapiKey()
    await registerNeapikey(
      {
        version: current ? current.version : 0,
        behavior: current ? 'update' : 'open',
      },
      null,
    )
  } catch (error) {
    logger.error(
      'generateConfig neapi_key 更新失败:',
      summarizeStartupError(error),
    )
  }
}
module.exports = generateConfig
