/**
 * QQ 音乐首页「为你推荐」编辑推荐歌单
 *
 * 走 `playlist.HotRecommendServer` / `get_hot_recommend`：
 * 条目在 `v_hot` 里，歌单号是 `content_id`，歌单名是 `title`，
 * 封面是 `cover`，播放量是 `listen_num`，创建者昵称是 `username`。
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

module.exports = async (query = {}) => {
  const limit = clampLimit(query.limit, DEFAULT_LIMIT, MAX_LIMIT)
  const session = readSession(query)

  try {
    const data = await qmRequest(
      'playlist.HotRecommendServer',
      'get_hot_recommend',
      { async: 1, cmd: 2 },
      { session },
    )

    const source = Array.isArray(data && data.v_hot) ? data.v_hot : []
    const list = source
      .slice(0, limit)
      .map((item) => ({
        id: String((item && item.content_id) ?? ''),
        name: stripHighlight((item && item.title) ?? ''),
        cover: (item && item.cover) ?? '',
        playCount: Number((item && item.listen_num) ?? 0),
        creatorName: stripHighlight((item && item.username) ?? ''),
      }))
      .filter((item) => !!item.id)

    return success({
      code: 200,
      total: source.length,
      list,
    })
  } catch (err) {
    logger.error('QQ 音乐为你推荐获取异常:', err && err.message)
    return upstreamError(`QQ 音乐为你推荐获取失败: ${err && err.message}`)
  }
}
