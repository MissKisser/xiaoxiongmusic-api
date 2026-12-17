#!/usr/bin/env node
const { createEmptyPrivateFileIfMissing } = require('./util/privateTmp')

async function start() {
  // 检测是否存在 anonymous_token 文件,没有则生成
  createEmptyPrivateFileIfMissing('anonymous_token')
  // 启动时更新anonymous_token
  const generateConfig = require('./generateConfig')
  await generateConfig()
  require('./server').serveNcmApi({
    checkVersion: true,
  })
}
start()
