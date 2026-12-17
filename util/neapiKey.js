const { readPrivateFileSync, writePrivateFileSync } = require('./privateTmp')
const logger = require('./logger')

// 配置会轮换，启动时由 /register/neapikey 拉取后缓存到这里
const NEAPI_KEY_FILE = 'neapi_key'

let neapi_key = null

const loadNeapiKey = () => {
  if (!neapi_key) {
    const content = readPrivateFileSync(NEAPI_KEY_FILE)
    if (content) {
      try {
        const stored = JSON.parse(content)
        neapi_key = {
          version: stored.version,
          circleTime: stored.circleTime,
          fetchedAt: stored.fetchedAt,
          keyBlob: Buffer.from(stored.keyBlob, 'base64'),
          encryptKey: Buffer.from(stored.encryptKey, 'base64'),
          decryptKey: Buffer.from(stored.decryptKey, 'base64'),
        }
      } catch (error) {
        logger.error('[ERR]', 'neapi_key parse failed')
      }
    }
  }
  return neapi_key
}

const saveNeapiKey = (config, circleTime) => {
  const fetchedAt = Date.now()
  writePrivateFileSync(
    NEAPI_KEY_FILE,
    JSON.stringify({
      version: config.version,
      circleTime,
      fetchedAt,
      keyBlob: config.keyBlob.toString('base64'),
      encryptKey: config.encryptKey.toString('base64'),
      decryptKey: config.decryptKey.toString('base64'),
    }),
  )
  neapi_key = { ...config, circleTime, fetchedAt }
  return neapi_key
}

module.exports = {
  loadNeapiKey,
  saveNeapiKey,
}
