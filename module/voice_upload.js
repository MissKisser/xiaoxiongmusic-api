const { default: axios } = require('axios')
const crypto = require('crypto')
const fs = require('fs')
var xml2js = require('xml2js')

const uploadPlugin = require('../plugins/upload')
const createOption = require('../util/option.js')
const {
  getFileExtension,
  readFileChunk,
  isTempFile,
} = require('../util/fileHelper')

var parser = new xml2js.Parser()

/**
 * 生成上传去重键。
 *
 * @returns {string} 随机 UUID
 */
function createDupkey() {
  return crypto.randomUUID()
}

module.exports = async (query, request, dependencies = {}) => {
  if (!query.songFile) {
    return Promise.reject({
      status: 500,
      body: {
        msg: '请上传音频文件',
        code: 500,
      },
    })
  }

  const axiosRequest = dependencies.axios || axios
  const uploadImage = dependencies.uploadPlugin || uploadPlugin
  const ext = getFileExtension(query.songFile.name)
  const filename =
    query.songName ||
    query.songFile.name
      .replace('.' + ext, '')
      .replace(/\s/g, '')
      .replace(/\./g, '_')
  const coverImgId = query.imgFile
    ? (await uploadImage(query, request)).imgId
    : query.coverImgId

  const tokenRes = await request(
    `/api/nos/token/alloc`,
    {
      bucket: 'ymusic',
      ext: ext,
      filename: filename,
      local: false,
      nos_product: 0,
      type: 'other',
    },
    createOption(query, 'weapi'),
  )

  const objectKey = tokenRes.body.result.objectKey.replace(/\//g, '%2F')
  const docId = tokenRes.body.result.docId
  const res = await axiosRequest({
    method: 'post',
    url: `https://ymusic.nos-hz.163yun.com/${objectKey}?uploads`,
    headers: {
      'x-nos-token': tokenRes.body.result.token,
      'X-Nos-Meta-Content-Type': query.songFile.mimetype || 'audio/mpeg',
    },
    data: null,
  })

  const res2 = await parser.parseStringPromise(res.data)

  const useTempFile = isTempFile(query.songFile)
  let fileSize = query.songFile.size

  if (useTempFile) {
    const stats = await fs.promises.stat(query.songFile.tempFilePath)
    fileSize = stats.size
  }

  const blockSize = 10 * 1024 * 1024
  let offset = 0
  let blockIndex = 1

  let etags = []

  while (offset < fileSize) {
    let chunk
    if (useTempFile) {
      chunk = await readFileChunk(
        query.songFile.tempFilePath,
        offset,
        Math.min(blockSize, fileSize - offset),
      )
    } else {
      chunk = query.songFile.data.slice(
        offset,
        Math.min(offset + blockSize, fileSize),
      )
    }

    const res3 = await axiosRequest({
      method: 'put',
      url: `https://ymusic.nos-hz.163yun.com/${objectKey}?partNumber=${blockIndex}&uploadId=${res2.InitiateMultipartUploadResult.UploadId[0]}`,
      headers: {
        'x-nos-token': tokenRes.body.result.token,
        'Content-Type': query.songFile.mimetype || 'audio/mpeg',
      },
      data: chunk,
    })
    const etag = res3.headers.etag
    etags.push(etag)
    offset += blockSize
    blockIndex++
  }

  let completeStr = '<CompleteMultipartUpload>'
  for (let i = 0; i < etags.length; i++) {
    completeStr += `<Part><PartNumber>${i + 1}</PartNumber><ETag>${
      etags[i]
    }</ETag></Part>`
  }
  completeStr += '</CompleteMultipartUpload>'

  await axiosRequest({
    method: 'post',
    url: `https://ymusic.nos-hz.163yun.com/${objectKey}?uploadId=${res2.InitiateMultipartUploadResult.UploadId[0]}`,
    headers: {
      'Content-Type': 'text/plain;charset=UTF-8',
      'X-Nos-Meta-Content-Type': query.songFile.mimetype || 'audio/mpeg',
      'x-nos-token': tokenRes.body.result.token,
    },
    data: completeStr,
  })

  const voiceData = JSON.stringify([
    {
      name: filename,
      autoPublish: query.autoPublish == 1 ? true : false,
      autoPublishText: query.autoPublishText || '',
      description: query.description,
      voiceListId: query.voiceListId,
      coverImgId,
      dfsId: docId,
      categoryId: query.categoryId,
      secondCategoryId: query.secondCategoryId,
      composedSongs: query.composedSongs ? query.composedSongs.split(',') : [],
      privacy: query.privacy == 1 ? true : false,
      publishTime: query.publishTime || 0,
      orderNo: query.orderNo || 1,
    },
  ])

  await request(
    `/api/voice/workbench/voice/batch/upload/preCheck`,
    {
      dupkey: createDupkey(),
      voiceData,
    },
    {
      ...createOption(query),
      headers: {
        'x-nos-token': tokenRes.body.result.token,
      },
    },
  )
  const result = await request(
    `/api/voice/workbench/voice/batch/upload/v2`,
    {
      dupkey: createDupkey(),
      voiceData,
    },
    {
      ...createOption(query),
      headers: {
        'x-nos-token': tokenRes.body.result.token,
      },
    },
  )
  return {
    status: 200,
    body: {
      code: 200,
      data: result.body.data,
    },
  }
}
