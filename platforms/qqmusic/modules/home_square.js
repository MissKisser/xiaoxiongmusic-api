/**
 * QQ 音乐首页「精选歌单」歌单广场
 *
 * 走 `playlist.PlayListPlazaServer` / `get_playlist_by_category`：
 * 条目在 `v_playlist` 里，歌单号是 `tid`，歌单名是 `title`，
 * 封面是 `cover_url_big`，播放量是 `access_num`，
 * 创建者昵称在 `creator_info.nick`。
 * 端点匿名可用，返回内容随时间变化，不做跨请求缓存。
 */

const { qmRequest } = require('../core/request')
const { readSession } = require('../core/session')
const { success, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('qqmusic')

/** 默认返回条数 */
const DEFAULT_LIMIT = 24

/** 单次返回条数上限 */
const MAX_LIMIT = 60

/** 默认分类号（官方歌单） */
const DEFAULT_CATEGORY = 3317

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

module.exports = async (query = {}) => {
  const category =
    Number(query.category ?? DEFAULT_CATEGORY) || DEFAULT_CATEGORY
  const page = Math.max(1, Number(query.page ?? 1) || 1)
  const limit = clampLimit(query.limit, DEFAULT_LIMIT, MAX_LIMIT)
  const session = readSession(query)

  try {
    const data = await qmRequest(
      'playlist.PlayListPlazaServer',
      'get_playlist_by_category',
      {
        id: category,
        curPage: page,
        size: limit,
        order: 5,
        titleid: category,
      },
      { session },
    )

    const source = Array.isArray(data && data.v_playlist) ? data.v_playlist : []
    const list = source
      .slice(0, limit)
      .map((item) => ({
        id: String((item && item.tid) ?? ''),
        name: stripHighlight((item && item.title) ?? ''),
        cover: (item && item.cover_url_big) ?? '',
        playCount: Number((item && item.access_num) ?? 0),
        creatorName: stripHighlight(
          (item && item.creator_info && item.creator_info.nick) ?? '',
        ),
        createTime: Number((item && item.create_time) ?? 0),
      }))
      .filter((item) => !!item.id)

    return success({
      code: 200,
      total: Number((data && data.total) ?? source.length),
      category,
      page,
      list,
    })
  } catch (err) {
    logger.error('QQ 音乐歌单广场获取异常:', err && err.message)
    return upstreamError(`QQ 音乐歌单广场获取失败: ${err && err.message}`)
  }
}
