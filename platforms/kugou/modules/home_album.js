/**
 * 酷狗音乐首页「新碟上架」
 *
 * 列表端点：`GET http://mobilecdn.kugou.com/api/v3/album/list`
 * （`mobilecdn.kugou.com` 的 https 证书不受信，只能走 http）：
 * - 条目在 `data.info[]`，专辑号为 `albumid`，专辑名为 `albumname`，
 *   歌手名为 `singername`，发行时间为 `publishtime`，
 *   封面为 `imgurl` 模板（尺寸写成 `{size}` 占位符）
 * - `data.total` 是上游专辑总数
 *
 * 上游列表不给曲目数，卡片曲目数按专辑号回查
 * `GET http://mobilecdn.kugou.com/api/v3/album/song` 的 `data.total` 补齐，
 * 单次回查只取 1 条，失败时曲目数记为 0。
 */

const { kgRequest } = require('../core/request')
const { success, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('kugou')

/** 新碟列表端点（https 证书不受信，只能走 http） */
const KG_ALBUM_LIST_URL = 'http://mobilecdn.kugou.com/api/v3/album/list'

/** 专辑曲目数回查端点 */
const KG_ALBUM_SONG_URL = 'http://mobilecdn.kugou.com/api/v3/album/song'

/** 默认条数 */
const DEFAULT_LIMIT = 12

/** 条数上限 */
const MAX_LIMIT = 50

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
 * @param {any} str 原始字符串
 * @returns {string} 清洗后的字符串
 */
const decodeName = (str) => {
  if (!str) return ''
  return String(str).replace(
    /&nbsp;|&amp;|&lt;|&gt;|&quot;|&apos;|&#039;/g,
    (entity) => ENTITY_MAP[entity] ?? entity,
  )
}

/**
 * 填充并安全化封面模板中的尺寸占位符
 * @param {any} url 封面模板
 * @param {number} [size] 尺寸
 * @returns {string} 封面地址，无封面时返回空串
 */
const fillCover = (url, size = 300) => {
  if (!url) return ''
  return String(url)
    .replace(/\{size\}/g, String(size))
    .replace(/^http:\/\//, 'https://')
}

/**
 * 归一化新碟条目
 * @param {any} item 上游新碟条目
 * @returns {{ id: string, name: string, artist: string, publishTime: string, cover: string }} 归一化后的新碟条目
 */
const normalizeAlbum = (item) => {
  const source = item || {}
  const albumId = String(source.albumid ?? source.album_id ?? '')
  return {
    id: albumId,
    name: decodeName(source.albumname ?? source.album_name ?? ''),
    artist: decodeName(source.singername ?? ''),
    publishTime: String(source.publishtime ?? source.publish_date ?? ''),
    cover: fillCover(source.imgurl, 300),
  }
}

/**
 * 回查专辑的曲目数
 * @param {string} albumId 专辑号
 * @returns {Promise<number>} 曲目数，取不到时为 0
 */
const fetchAlbumTrackCount = async (albumId) => {
  if (!albumId) return 0
  try {
    const body = await kgRequest(
      `${KG_ALBUM_SONG_URL}?albumid=${encodeURIComponent(albumId)}&page=1&pagesize=1&format=json`,
    )
    return Number((body && body.data && body.data.total) ?? 0)
  } catch (err) {
    logger.warn('酷狗专辑曲目数回查失败：', albumId, err && err.message)
    return 0
  }
}

/**
 * 读取酷狗音乐新碟上架列表
 * @param {Record<string, any>} [query] 调用参数
 * @param {number} [query.page] 页码，从 1 开始
 * @param {number} [query.limit] 返回条数，默认 12，上限 50
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
module.exports = async (query = {}) => {
  const page = Math.max(1, Number(query.page ?? 1) || 1)
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(query.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT),
  )

  try {
    const body = await kgRequest(
      `${KG_ALBUM_LIST_URL}?page=${page}&pagesize=${limit}&format=json`,
    )

    const data = (body && body.data) || {}
    const info = Array.isArray(data.info) ? data.info : []
    const picked = info.slice(0, limit)
    const counts = await Promise.all(
      picked.map((item) =>
        fetchAlbumTrackCount(
          String((item && (item.albumid ?? item.album_id)) ?? ''),
        ),
      ),
    )
    const list = picked
      .map((item, index) => ({
        ...normalizeAlbum(item),
        trackCount: counts[index],
      }))
      .filter((item) => !!item.id)

    return success({
      code: 200,
      total: Number(data.total ?? info.length),
      page,
      list,
    })
  } catch (err) {
    logger.error('酷狗新碟上架获取异常:', err && err.message)
    return upstreamError(`酷狗新碟上架获取失败: ${err && err.message}`)
  }
}
