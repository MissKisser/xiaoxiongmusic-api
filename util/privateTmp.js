const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const PRIVATE_DIR_PREFIX = 'xiaoxiongmusic-api'
const SAFE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/

/**
 * 生成按当前运行用户区分的临时目录后缀。
 *
 * @returns {string} 目录后缀
 */
const getUserSuffix = () => {
  try {
    if (typeof process.getuid === 'function') return String(process.getuid())
  } catch (error) {
    // 忽略无法获取 uid 的平台错误
  }
  try {
    const username = os.userInfo().username
    if (username) {
      return crypto
        .createHash('sha256')
        .update(username)
        .digest('hex')
        .slice(0, 12)
    }
  } catch (error) {
    // 忽略无法获取用户名的平台错误
  }
  return 'default'
}

/**
 * 校验临时文件或子目录名，禁止路径分隔符与上级目录跳转。
 *
 * @param {string} name 名称
 * @returns {string} 校验通过的名称
 */
const assertSafeName = (name) => {
  if (
    typeof name !== 'string' ||
    !SAFE_NAME_PATTERN.test(name) ||
    name === '.' ||
    name === '..' ||
    name.includes('..')
  ) {
    throw new Error('Invalid temporary file name')
  }
  return name
}

/**
 * 确保目录存在、不是符号链接且权限为仅当前用户可访问。
 *
 * @param {string} dir 目录绝对路径
 * @returns {string} 目录绝对路径
 */
const ensureSecureDirectory = (dir) => {
  let stat = null
  try {
    stat = fs.lstatSync(dir)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (!stat) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    stat = fs.lstatSync(dir)
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Unsafe temporary directory')
  }
  if (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o700) {
    fs.chmodSync(dir, 0o700)
  }
  return dir
}

/**
 * 返回应用私有临时目录。
 *
 * @returns {string} 目录绝对路径
 */
const getPrivateTempDir = () =>
  ensureSecureDirectory(
    path.join(os.tmpdir(), `${PRIVATE_DIR_PREFIX}-${getUserSuffix()}`),
  )

/**
 * 返回并确保应用私有临时目录下的子目录。
 *
 * @param {string} name 子目录名
 * @returns {string} 子目录绝对路径
 */
const getPrivateTempSubdir = (name) =>
  ensureSecureDirectory(path.join(getPrivateTempDir(), assertSafeName(name)))

/**
 * 返回应用私有临时目录下的文件路径。
 *
 * @param {string} name 文件名
 * @returns {string} 文件绝对路径
 */
const getPrivateTempFilePath = (name) =>
  path.join(getPrivateTempDir(), assertSafeName(name))

/**
 * 判断路径是否位于应用私有的上传临时目录内。
 *
 * @param {string} filePath 待校验路径
 * @returns {boolean} 是否属于受控上传临时目录
 */
const isPrivateUploadTempFilePath = (filePath) => {
  if (typeof filePath !== 'string' || filePath.length === 0) return false
  const uploadDir = path.resolve(getPrivateTempSubdir('uploads'))
  const resolved = path.resolve(filePath)
  return resolved.startsWith(uploadDir + path.sep)
}

/**
 * 在私有上传目录下创建本次请求专用的临时子目录。
 *
 * @returns {string} 请求级临时目录绝对路径
 */
const createPrivateUploadTempDir = () => {
  const baseDir = getPrivateTempSubdir('uploads')
  const dir = fs.mkdtempSync(path.join(baseDir, 'req-'))
  if (process.platform !== 'win32') {
    fs.chmodSync(dir, 0o700)
  }
  const stat = fs.lstatSync(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Unsafe temporary directory')
  }
  return dir
}

/**
 * 读取应用私有临时文件；文件不存在、为符号链接或非普通文件时返回 null。
 *
 * @param {string} name 文件名
 * @returns {string|null} 文件内容
 */
const readPrivateFileSync = (name) => {
  const filePath = getPrivateTempFilePath(name)
  try {
    const linkStat = fs.lstatSync(filePath)
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) return null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const flags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0)
  let fd
  try {
    fd = fs.openSync(filePath, flags)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ELOOP') return null
    throw error
  }
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) return null
    return fs.readFileSync(fd, 'utf-8')
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * 原子写入应用私有临时文件，文件权限固定为 0600 且不跟随目标符号链接。
 *
 * @param {string} name 文件名
 * @param {string} data 写入内容
 */
const writePrivateFileSync = (name, data) => {
  const dir = getPrivateTempDir()
  const filePath = path.join(dir, assertSafeName(name))
  const tempPath = path.join(
    dir,
    `.${name}.${crypto.randomBytes(8).toString('hex')}.tmp`,
  )
  let fd = null
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600)
    fs.writeFileSync(
      fd,
      typeof data === 'string' ? data : String(data),
      'utf-8',
    )
    fs.closeSync(fd)
    fd = null
    if (process.platform !== 'win32') {
      fs.chmodSync(tempPath, 0o600)
    }
    try {
      fs.renameSync(tempPath, filePath)
    } catch (error) {
      let targetStat = null
      try {
        targetStat = fs.lstatSync(filePath)
      } catch (statError) {
        if (statError.code !== 'ENOENT') throw error
      }
      if (targetStat && (targetStat.isSymbolicLink() || targetStat.isFile())) {
        fs.unlinkSync(filePath)
      }
      fs.renameSync(tempPath, filePath)
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(filePath, 0o600)
    }
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch (closeError) {
        // 忽略关闭描述符失败
      }
    }
    try {
      fs.unlinkSync(tempPath)
    } catch (unlinkError) {
      // 忽略临时文件清理失败
    }
    throw error
  }
}

/**
 * 若应用私有临时文件不存在则创建空文件。
 *
 * @param {string} name 文件名
 */
const createEmptyPrivateFileIfMissing = (name) => {
  if (readPrivateFileSync(name) === null) {
    writePrivateFileSync(name, '')
  }
}

module.exports = {
  getPrivateTempDir,
  getPrivateTempSubdir,
  getPrivateTempFilePath,
  isPrivateUploadTempFilePath,
  createPrivateUploadTempDir,
  readPrivateFileSync,
  writePrivateFileSync,
  createEmptyPrivateFileIfMissing,
}
