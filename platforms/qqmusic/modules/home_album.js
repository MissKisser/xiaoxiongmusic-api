/**
 * QQ 音乐首页「新碟上架」
 *
 * 走 `newalbum.NewAlbumServer` / `get_new_album_info`：
 * 条目在 `albums` 里，专辑主键是 `mid`，专辑名是 `name`，
 * 发行时间是 `release_time`。上游不给曲目数，按专辑主键回查
 * `music.musichallAlbum.AlbumSongList` / `GetAlbumSongList` 的 `totalNum` 补齐。
 * 端点匿名可用，返回内容随时间变化，不做跨请求缓存。
 */

const { qmRequest } = require('../core/request')
const { readSession } = require('../core/session')
const { success, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('qqmusic')

/** 默认返回条数 */
const DEFAULT_LIMIT = 12

/** 单次返回条数上限 */
const MAX_LIMIT = 30

/**
 * 限制条数参数的取值范围
 * @param {any} value 原始参数
 * @param {number} fallback 缺省值
 * @param {number} max 上限
 * @returns {number} 合法条数
 */
const clampLimit = (value, fallback, max) => {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return fallback
  return Math.min(max, Math.floor(num))
}

/**
 * 去除文本里的命中高亮标签
 * @param {any} text 原始文本
 * @returns {string} 处理后的文本
 */
const stripHighlight = (text) =>
  typeof text === 'string' ? text.replace(/<\/?em>/g, '') : ''

/**
 * 拼接歌手名
 * @param {any} singers 歌手数组
 * @returns {string} 形如 `A / B` 的歌手名
 */
const formatSingerName = (singers) => {
  if (!Array.isArray(singers)) return ''
  return singers
    .map((item) => stripHighlight(item && item.name))
    .filter(Boolean)
    .join(' / ')
}

/**
 * 回查专辑的曲目数
 *
 * 新碟列表接口不回曲目数，卡片上的「N 首」要按专辑主键回查一次；
 * 单次只取一首，响应里的 `totalNum` 仍是完整曲目数。
 * @param {string} mid 专辑主键
 * @param {any} session 调用方凭据，缺省时匿名访问
 * @returns {Promise<number>} 曲目数，取不到时为 0
 */
const fetchAlbumTrackCount = async (mid, session) => {
  if (!mid) return 0
  try {
    const data = await qmRequest(
      'music.musichallAlbum.AlbumSongList',
      'GetAlbumSongList',
      {
        albumMid: mid,
        albumID: 0,
        begin: 0,
        num: 1,
        order: 2,
      },
      { session },
    )
    return Number((data && data.totalNum) ?? 0)
  } catch (err) {
    logger.warn('专辑曲目数回查失败:', mid, err && err.message)
    return 0
  }
}

module.exports = async (query = {}) => {
  const limit = clampLimit(query.limit, DEFAULT_LIMIT, MAX_LIMIT)
  const area = Number(query.area ?? 1) || 1
  const session = readSession(query)

  try {
    const data = await qmRequest(
      'newalbum.NewAlbumServer',
      'get_new_album_info',
      { area, sin: 0, num: limit },
      { session },
    )

    const source = Array.isArray(data && data.albums) ? data.albums : []
    const picked = source.slice(0, limit)
    const counts = await Promise.all(
      picked.map((item) =>
        fetchAlbumTrackCount(String((item && item.mid) ?? ''), session),
      ),
    )
    const list = picked
      .map((item, index) => ({
        id: String((item && item.id) ?? ''),
        mid: String((item && item.mid) ?? ''),
        name: stripHighlight((item && item.name) ?? ''),
        artist: formatSingerName(item && item.singers),
        releaseTime: stripHighlight((item && item.release_time) ?? ''),
        trackCount: counts[index],
      }))
      .filter((item) => !!item.mid)

    return success({
      code: 200,
      total: Number((data && data.total) ?? source.length),
      list,
    })
  } catch (err) {
    logger.error('QQ 音乐新碟上架获取异常:', err && err.message)
    return upstreamError(`QQ 音乐新碟上架获取失败: ${err && err.message}`)
  }
}
