/**
 * QQ 音乐听歌识曲
 *
 * 接收调用方解码好的 8kHz / 16bit / 单声道小端 PCM（推荐 8 秒，约 128000 字节，
 * 最短 3 秒、最长 30 秒），通过 `youtu/humming/search` 接口识别歌曲。
 * 接口匿名可用，不依赖登录态。
 *
 * 入参（二选一）：
 * - pcm：Base64 编码的 PCM 字节
 * - audio：multipart 上传的原始 PCM 文件
 *
 * 可选参数：
 * - fpType：5 为原声/原曲（默认），4 为哼唱/翻唱
 * - fallbackHumming：原声未命中时是否自动再用哼唱模式识别，默认 true
 *
 * 返回：success({ code, matched, total, results, matchType, attempts, raw })
 */

const fs = require('node:fs')
const { success, badRequest, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')
const { resolveExplicitTitle } = require('../../shared/explicit')

const logger = createLogger('qqmusic')

/** 主域名 */
const PRIMARY_HOST = 'c6.y.qq.com'

/** 备用域名 */
const FALLBACK_HOST = 'c.y.qq.com'

/** 识曲接口路径 */
const MATCH_PATH = '/youtu/humming/search'

/** 单次请求超时（毫秒） */
const REQUEST_TIMEOUT_MS = 15000

/** 8kHz 16bit 单声道 PCM 每秒字节数 */
const PCM_BYTES_PER_SECOND = 8000 * 2

/** 最短可识别时长（秒） */
const MIN_SECONDS = 3

/** 最长支持时长（秒） */
const MAX_SECONDS = 30

/** 识别模式对应的对外匹配类型 */
const MATCH_TYPE_BY_FP_TYPE = {
  5: 'original',
  4: 'humming',
}

/**
 * 解析识别模式
 * @param {any} value 原始参数值
 * @returns {number | null} 5 或 4；非法时返回 null
 */
const parseFpType = (value) => {
  if (value === undefined || value === null || value === '') return 5
  const text = String(value).trim()
  if (text === '5') return 5
  if (text === '4') return 4
  return null
}

/**
 * 解析是否启用哼唱兜底识别
 * @param {any} value 原始参数值
 * @returns {boolean} 是否启用
 */
const parseFallbackHumming = (value) => {
  if (value === undefined || value === null || value === '') return true
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const text = String(value).trim().toLowerCase()
  return !(text === 'false' || text === '0' || text === 'no')
}

/**
 * 从调用参数中提取 PCM 字节
 * @param {Record<string, any>} query 调用参数
 * @returns {Buffer | null} PCM 字节；缺失或格式无效时返回 null
 */
const extractPcm = (query) => {
  const pcm = query.pcm
  if (Buffer.isBuffer(pcm)) return pcm
  if (pcm instanceof Uint8Array) return Buffer.from(pcm)
  if (typeof pcm === 'string') {
    const text = pcm.trim()
    if (!text || !/^[A-Za-z0-9+/=\s]+$/.test(text)) return null
    return Buffer.from(text, 'base64')
  }

  const audio = query.audio
  if (!audio || typeof audio !== 'object') return null
  if (Buffer.isBuffer(audio.data) && audio.data.length > 0) return audio.data
  if (audio.data instanceof Uint8Array && audio.data.length > 0) {
    return Buffer.from(audio.data)
  }
  if (typeof audio.tempFilePath === 'string' && audio.tempFilePath) {
    try {
      return fs.readFileSync(audio.tempFilePath)
    } catch {
      return null
    }
  }
  if (typeof audio.data === 'string' && audio.data.trim()) {
    return Buffer.from(audio.data.trim(), 'base64')
  }
  return null
}

/**
 * 校验 PCM 数据是否满足识曲接口要求
 * @param {Buffer | null} pcm PCM 字节
 * @returns {string} 校验失败原因；通过时返回空串
 */
const validatePcm = (pcm) => {
  if (!pcm || pcm.length === 0) {
    return '缺少 PCM 数据：请传入 Base64 编码的 pcm 或 multipart 文件 audio'
  }
  if (pcm.length % 2 !== 0) {
    return 'PCM 字节长度必须为偶数（8kHz/16bit/单声道）'
  }
  if (pcm.length < PCM_BYTES_PER_SECOND * MIN_SECONDS) {
    return `PCM 过短：至少需要 ${MIN_SECONDS} 秒 8kHz/16bit/单声道 PCM`
  }
  if (pcm.length > PCM_BYTES_PER_SECOND * MAX_SECONDS) {
    return `PCM 过长：最多支持 ${MAX_SECONDS} 秒 8kHz/16bit/单声道 PCM`
  }
  return ''
}

/**
 * 解码 Base64 文本字段
 * @param {any} text Base64 文本
 * @returns {string} 解码后的 UTF-8 文本
 */
const decodeB64 = (text) => {
  if (text == null) return ''
  const source = String(text)
  if (!source) return ''
  try {
    const decoded = Buffer.from(source, 'base64').toString('utf8')
    return decoded || source
  } catch {
    return source
  }
}

/**
 * 拼接识曲请求地址
 * @param {string} host 域名
 * @param {number} sessionId 会话 ID
 * @param {number} fpType 识别模式
 * @returns {string} 请求地址
 */
const buildUrl = (host, sessionId, fpType) => {
  const url = new URL(`https://${host}${MATCH_PATH}`)
  url.searchParams.set('sessionid', String(sessionId))
  url.searchParams.set('recognizetype', '1')
  url.searchParams.set('fpType', String(fpType))
  return url.toString()
}

/**
 * 向指定域名发送一次识曲请求
 * @param {string} host 域名
 * @param {number} fpType 识别模式
 * @param {string} payload Base64 编码的 PCM 请求体
 * @param {number} sessionId 会话 ID
 * @returns {Promise<Response>} fetch 响应
 */
const postHumming = (host, fpType, payload, sessionId) =>
  fetch(buildUrl(host, sessionId, fpType), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: payload,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

/**
 * 提取错误摘要
 * @param {any} err 错误对象
 * @returns {string} 错误摘要
 */
const summarizeError = (err) =>
  err && err.message ? String(err.message) : String(err)

/**
 * 解析响应正文
 * @param {Response} response fetch 响应
 * @returns {Promise<Record<string, any>>} 解析后的 JSON 对象
 */
const parseResponse = async (response) => {
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error('QQ 音乐听歌识曲响应不是合法 JSON')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('QQ 音乐听歌识曲响应格式异常')
  }
  return body
}

/**
 * 发起识曲请求并在主域名失败时回退备用域名
 * @param {number} fpType 识别模式
 * @param {string} payload Base64 编码的 PCM 请求体
 * @param {number} sessionId 会话 ID
 * @returns {Promise<Record<string, any>>} 响应 JSON
 */
const requestHumming = async (fpType, payload, sessionId) => {
  let response
  try {
    response = await postHumming(PRIMARY_HOST, fpType, payload, sessionId)
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
  } catch (primaryError) {
    logger.warn(
      'QQ 音乐听歌识曲主域名请求失败，尝试备用域名：',
      summarizeError(primaryError),
    )
    try {
      response = await postHumming(FALLBACK_HOST, fpType, payload, sessionId)
    } catch (fallbackError) {
      throw new Error(
        `QQ 音乐听歌识曲接口请求失败：${summarizeError(fallbackError)}`,
      )
    }
    if (!response.ok) {
      throw new Error(`QQ 音乐听歌识曲接口 HTTP ${response.status}`)
    }
  }
  return parseResponse(response)
}

/**
 * 判定响应是否为未命中类结果
 * @param {Record<string, any>} body 响应体
 * @returns {boolean} 是否为未命中
 */
const isNotMatchResponse = (body) =>
  body.message === 'not_match' || body.subcode === -1 || body.subcode === -7

/**
 * 判定响应是否携带上游业务错误
 * @param {Record<string, any>} body 响应体
 * @returns {boolean} 是否为业务错误
 */
const hasBusinessError = (body) => {
  const hasCode =
    Object.prototype.hasOwnProperty.call(body, 'code') &&
    body.code !== undefined &&
    body.code !== null &&
    body.code !== ''
  return hasCode && Number(body.code) !== 0 && !isNotMatchResponse(body)
}

/**
 * 构造上游业务错误文案
 * @param {Record<string, any>} body 响应体
 * @returns {string} 错误文案
 */
const describeBusinessError = (body) => {
  const parts = [`code=${body.code}`]
  if (
    body.subcode !== undefined &&
    body.subcode !== null &&
    body.subcode !== ''
  ) {
    parts.push(`subcode=${body.subcode}`)
  }
  if (body.message) parts.push(String(body.message))
  return `QQ 音乐听歌识曲失败：${parts.join(' ')}`
}

/**
 * 取出响应中的命中条目
 * @param {Record<string, any>} body 响应体
 * @returns {any[]} 命中条目
 */
const pickHits = (body) => (Array.isArray(body.songlist) ? body.songlist : [])

/**
 * 把识曲命中条目归一化为对外结构
 * @param {any} raw 接口返回的歌曲条目
 * @param {string} matchType 匹配类型
 * @returns {Record<string, any>} 归一化后的歌曲
 */
const normalizeHit = (raw, matchType) => {
  const source = raw || {}
  const songId = String(source.songid ?? '')
  const { name, explicit } = resolveExplicitTitle(decodeB64(source.songname))
  const artist = decodeB64(source.singername)
  const album = decodeB64(source.albumname)
  const albumMid = source.albummid || ''
  const interval = Number(source.playtime) || 0
  const rawScore = source.score
  const score =
    rawScore !== '' && rawScore != null && Number.isFinite(Number(rawScore))
      ? Number(rawScore)
      : null
  const artists = []
  if (artist) {
    artists.push({
      id: String(source.singerid ?? ''),
      mid: source.singermid ?? '',
      name: artist,
    })
  }

  return {
    id: songId,
    songId,
    songMid: source.songmid ?? '',
    name,
    ...(explicit ? { explicit: true } : {}),
    artist,
    artists,
    album,
    albumId: String(source.albumid ?? ''),
    albumMid,
    cover: albumMid
      ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg`
      : '',
    interval,
    duration: interval * 1000,
    score,
    matchType,
  }
}

/**
 * 执行听歌识曲
 * @param {Record<string, any>} query 调用参数
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
module.exports = async (query = {}) => {
  const fpType = parseFpType(query.fpType)
  if (fpType === null) {
    return badRequest('fpType 仅支持 5（原声/原曲）或 4（哼唱/翻唱）')
  }

  const pcm = extractPcm(query)
  const invalid = validatePcm(pcm)
  if (invalid) return badRequest(invalid)

  const fallbackHumming = parseFallbackHumming(query.fallbackHumming)
  const sessionId = Date.now()
  const payload = pcm.toString('base64')
  const attempts = []

  try {
    attempts.push(fpType)
    let body = await requestHumming(fpType, payload, sessionId)
    if (hasBusinessError(body)) {
      return upstreamError(describeBusinessError(body), { raw: body })
    }

    let matchType = MATCH_TYPE_BY_FP_TYPE[fpType]
    let hits = pickHits(body)
    let lastBody = body

    if (hits.length === 0 && fpType === 5 && fallbackHumming) {
      attempts.push(4)
      body = await requestHumming(4, payload, sessionId)
      if (hasBusinessError(body)) {
        return upstreamError(describeBusinessError(body), { raw: body })
      }
      matchType = MATCH_TYPE_BY_FP_TYPE[4]
      hits = pickHits(body)
      lastBody = body
    }

    const results = hits.map((hit) => normalizeHit(hit, matchType))

    return success({
      code: 200,
      matched: results.length > 0,
      total: results.length,
      results,
      matchType: results.length > 0 ? matchType : null,
      attempts,
      raw: lastBody,
    })
  } catch (err) {
    logger.warn('QQ 音乐听歌识曲失败：', summarizeError(err))
    return upstreamError(`QQ 音乐听歌识曲失败：${summarizeError(err)}`)
  }
}
