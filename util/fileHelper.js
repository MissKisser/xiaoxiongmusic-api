const fs = require('fs')
const crypto = require('crypto')
const logger = require('./logger')
const { isPrivateUploadTempFilePath } = require('./privateTmp')

/**
 * 判断上传文件对象是否指向受控上传临时目录中的临时文件。
 *
 * @param {any} file 上传文件对象
 * @returns {boolean} 是否为受控临时文件
 */
function isTempFile(file) {
  return !!(
    file &&
    typeof file.tempFilePath === 'string' &&
    isPrivateUploadTempFilePath(file.tempFilePath)
  )
}

async function getFileSize(file) {
  if (isTempFile(file)) {
    const stats = await fs.promises.stat(file.tempFilePath)
    return stats.size
  }
  return file.data ? file.data.byteLength : file.size || 0
}

async function getFileMd5(file) {
  if (file.md5) {
    return file.md5
  }

  if (isTempFile(file)) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('md5')
      const stream = fs.createReadStream(file.tempFilePath)
      stream.on('data', (chunk) => hash.update(chunk))
      stream.on('end', () => resolve(hash.digest('hex')))
      stream.on('error', reject)
    })
  }

  if (file.data) {
    return crypto.createHash('md5').update(file.data).digest('hex')
  }

  throw new Error('无法计算文件MD5: 缺少文件数据')
}

function getUploadData(file) {
  if (isTempFile(file)) {
    return fs.createReadStream(file.tempFilePath)
  }
  return file.data
}

/**
 * 清理受控上传临时目录中的单个临时文件。
 *
 * @param {string} filePath 临时文件路径
 */
async function cleanupTempFile(filePath) {
  if (!filePath || !isPrivateUploadTempFilePath(filePath)) return
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fs.promises.unlink(filePath)
      return
    } catch (e) {
      if (e.code === 'ENOENT') return
      if (attempt < 2 && ['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        continue
      }
      logger.info('临时文件清理失败:', e.message)
      return
    }
  }
}

/**
 * 递归清理请求级私有上传临时目录。
 *
 * @param {string} dirPath 请求级临时目录路径
 */
async function cleanupUploadTempDir(dirPath) {
  if (!dirPath || !isPrivateUploadTempFilePath(dirPath)) return
  try {
    await fs.promises.rm(dirPath, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    })
  } catch (e) {
    if (e.code !== 'ENOENT') {
      logger.info('临时文件清理失败:', e.message)
    }
  }
}

/**
 * 清理 express-fileupload 挂在 req.files 上的全部临时文件。
 *
 * @param {Record<string, any>} [files] req.files 对象
 * @returns {Promise<void>}
 */
async function cleanupRequestFiles(files) {
  if (!files || typeof files !== 'object') return
  const paths = new Set()
  const visited = new WeakSet()
  const collect = (value) => {
    if (!value || typeof value !== 'object') return
    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return
    if (visited.has(value)) return
    visited.add(value)
    if (Array.isArray(value)) {
      value.forEach(collect)
      return
    }
    if (isTempFile(value)) {
      paths.add(value.tempFilePath)
    }
    Object.keys(value).forEach((key) => collect(value[key]))
  }
  collect(files)
  await Promise.all(
    Array.from(paths).map((filePath) => cleanupTempFile(filePath)),
  )
}

async function readFileChunk(filePath, offset, length) {
  const fd = await fs.promises.open(filePath, 'r')
  const buffer = Buffer.alloc(length)
  await fd.read(buffer, 0, length, offset)
  await fd.close()
  return buffer
}

function getFileExtension(filename) {
  if (!filename) return 'mp3'
  if (filename.includes('.')) {
    return filename.split('.').pop().toLowerCase()
  }
  return 'mp3'
}

function sanitizeFilename(filename) {
  if (!filename) return 'unknown'
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/\s/g, '')
    .replace(/\./g, '_')
}

module.exports = {
  isTempFile,
  getFileSize,
  getFileMd5,
  getUploadData,
  cleanupTempFile,
  cleanupRequestFiles,
  cleanupUploadTempDir,
  readFileChunk,
  getFileExtension,
  sanitizeFilename,
}
