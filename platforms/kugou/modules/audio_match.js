/**
 * 酷狗听歌识曲
 *
 * 接收调用方解码好的 8kHz / 16bit / 单声道小端 PCM（推荐 8 秒，约 128000 字节），
 * 通过网关指纹服务识别歌曲。接口匿名可用，不依赖登录态；调用方传入凭据时透传 useid。
 *
 * 入参（二选一）：
 * - pcm：Base64 编码的 PCM 字节
 * - audio：multipart 上传的原始 PCM 文件
 *
 * 可选参数：
 * - userid：透传给识别请求的 useid，缺省为 0（匿名）
 * - session：可选会话凭据，用于请求签名透传
 *
 * 返回：success({ code, matched, total, results, raw })
 */

const fs = require('node:fs')
const { kgGatewayBinaryRequest, kgErrorCode } = require('../core/request')
const { success, badRequest, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')
const { resolveExplicitTitle } = require('../../shared/explicit')

const logger = createLogger('kugou')

/** 听歌识曲网关路径 */
const MATCH_PATH = '/fingerprint.service/v1/music_trackid_mulit'

/** 指纹服务要求的客户端 UA */
const MATCH_UA = 'KuGou/11490 (Android)'

/** 8kHz 16bit 单声道 PCM 每秒字节数 */
const PCM_BYTES_PER_SECOND = 8000 * 2

/** 最短可识别时长（秒） */
const MIN_SECONDS = 2

/** 最长支持时长（秒） */
const MAX_SECONDS = 30

/** HTML 实体反转义映射 */
const ENTITY_MAP = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&#039;': "'",
}

/**
 * HTML 实体反转义
 * @param {unknown} str 原始文本
 * @returns {string} 反转义后的文本
 */
const decodeName = (str) => {
  if (str == null) return ''
  return String(str).replace(
    /&nbsp;|&amp;|&lt;|&gt;|&quot;|&apos;|&#039;/g,
    (s) => ENTITY_MAP[s] ?? s,
  )
}

/**
 * 把 http 链接升级为 https
 * @param {string | undefined} url 原始链接
 * @returns {string} 安全链接
 */
const secureUrl = (url) =>
  url ? String(url).replace(/^http:\/\//, 'https://') : ''

/**
 * 填充并安全化酷狗图片模板中的尺寸占位符
 * @param {string | undefined} url 封面模板
 * @param {number} [size] 尺寸
 * @returns {string} 封面链接，无封面时返回空串
 */
const fillCover = (url, size = 300) => {
  if (!url) return ''
  return secureUrl(String(url).replace(/\{size\}/g, String(size)))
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
 * 校验 PCM 数据是否满足指纹服务要求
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
 * 把网关返回的匹配条目归一化为对外结构
 * @param {any} raw 网关命中条目
 * @returns {Record<string, any>} 归一化后的歌曲
 */
const normalizeHit = (raw) => {
  const trans = raw.trans_param || {}
  const hashes = {}
  const sizes = {}

  if (raw.hash_128) {
    hashes['128k'] = raw.hash_128
    sizes['128k'] = raw.filesize_128 ?? 0
  }
  if (raw.hash_320) {
    hashes['320k'] = raw.hash_320
    sizes['320k'] = raw.filesize_320 ?? 0
  }
  if (raw.hash_flac) {
    hashes.flac = raw.hash_flac
    sizes.flac = raw.filesize_flac ?? 0
  }

  const albumEntry = Array.isArray(raw.album) ? raw.album[0] : null
  const albumName = albumEntry
    ? albumEntry.albumname
    : typeof raw.album === 'string'
      ? raw.album
      : ''
  const albumId = raw.album_id ?? (albumEntry && albumEntry.albumid) ?? ''
  const coverTpl =
    raw.union_cover ||
    (albumEntry && albumEntry.img
      ? `http://imge.kugou.com/stdmusic/{size}/${albumEntry.img}`
      : '')
  const artistName = decodeName(raw.singername || '')
    .split(/、|,|;|\//)
    .map((s) => s.trim())
    .filter(Boolean)
  const artists = artistName.map((name) => ({ id: name, name }))
  const durationMs =
    Number(
      raw.timelength_320 ||
        raw.timelength_128 ||
        raw.timelength_flac ||
        raw.duration ||
        0,
    ) || 0
  const hash = raw.hash_128 || raw.hash_320 || raw.hash_flac || ''
  const { name, explicit } = resolveExplicitTitle(
    decodeName(raw.songname || ''),
    [trans.songname_suffix],
  )

  return {
    id: String(raw.songid ?? raw.ori_mixsongid ?? hash),
    songId: String(raw.songid ?? ''),
    mixSongId: String(raw.ori_mixsongid ?? raw.mixsongid ?? ''),
    hash,
    name,
    ...(explicit ? { explicit: true } : {}),
    artist: artistName.join(' / '),
    artists,
    album: decodeName(albumName),
    albumId: String(albumId),
    cover: fillCover(coverTpl, 300),
    coverOriginal: fillCover(coverTpl, 480),
    interval: Math.round(durationMs / 1000),
    duration: durationMs,
    qualities: Object.keys(hashes),
    hashes,
    sizes,
    confidence: {
      fpHit: Number(raw.FpHit ?? 0),
      peakHit: Number(raw.PeakHit ?? 0),
      hit: Number(raw.hit ?? 0),
      similarity: Number(raw.similary ?? 0),
    },
  }
}

/**
 * 从网关响应中取出命中条目列表
 * @param {any} body 网关响应体
 * @returns {any[]} 原始命中条目
 */
const pickHits = (body) => (Array.isArray(body && body.data) ? body.data : [])

/**
 * 执行听歌识曲
 * @param {Record<string, any>} query 调用参数
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
module.exports = async (query = {}) => {
  const pcm = extractPcm(query)
  const invalid = validatePcm(pcm)
  if (invalid) return badRequest(invalid)

  const session =
    query.session && typeof query.session === 'object' ? query.session : null
  const userId = Number(query.userid ?? (session && session.userid) ?? 0) || 0

  const requestOnce = () =>
    kgGatewayBinaryRequest(MATCH_PATH, pcm, {
      params: {
        fpid: Date.now(),
        area_code: 1,
        include_unpublish: 1,
        useid: userId,
        multi_result: 1,
      },
      headers: { 'User-Agent': MATCH_UA },
      session,
    })

  try {
    let body = await requestOnce()
    let code = kgErrorCode(body)
    if (code !== 0) {
      return upstreamError(`酷狗听歌识曲失败：error_code=${code}`, {
        raw: body,
      })
    }

    let hits = pickHits(body)
    if (hits.length === 0) {
      body = await requestOnce()
      code = kgErrorCode(body)
      if (code !== 0) {
        return upstreamError(`酷狗听歌识曲失败：error_code=${code}`, {
          raw: body,
        })
      }
      hits = pickHits(body)
    }

    const results = hits
      .map(normalizeHit)
      .sort((a, b) => b.confidence.fpHit - a.confidence.fpHit)

    return success({
      code: 200,
      matched: results.length > 0,
      total: results.length,
      results,
      raw: body,
    })
  } catch (err) {
    logger.warn('酷狗听歌识曲失败：', err && err.message ? err.message : err)
    return upstreamError(
      `酷狗听歌识曲失败：${err && err.message ? err.message : err}`,
    )
  }
}
