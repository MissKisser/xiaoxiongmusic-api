/**
 * QQ 音乐首页「歌手推荐」
 *
 * 走 `Music.SingerListServer` / `get_singer_list`：
 * 条目在 `singerlist` 里，歌手号是 `singer_id`，主键是 `singer_mid`，
 * 歌手名是 `singer_name`，头像是 `singer_pic`。
 * 上游固定返回一池歌手，模块按 `limit` 裁剪。
 */

const { qmRequest } = require('../core/request')
const { readSession } = require('../core/session')
const { success, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('qqmusic')

/** 默认返回条数 */
const DEFAULT_LIMIT = 12

/** 单次返回条数上限 */
const MAX_LIMIT = 80

/** 歌手列表上游固定返回的条数 */
const SINGER_POOL_SIZE = 80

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
      'Music.SingerListServer',
      'get_singer_list',
      {
        area: -100,
        sex: -100,
        genre: -100,
        index: -100,
        sin: 0,
        num: SINGER_POOL_SIZE,
      },
      { session },
    )

    const source = Array.isArray(data && data.singerlist) ? data.singerlist : []
    const list = source
      .slice(0, limit)
      .map((item) => ({
        id: String((item && item.singer_id) ?? ''),
        mid: String((item && item.singer_mid) ?? ''),
        name: stripHighlight((item && item.singer_name) ?? ''),
        cover: (item && item.singer_pic) ?? '',
      }))
      .filter((item) => !!item.mid)

    return success({
      code: 200,
      total: Number((data && data.total) ?? source.length),
      list,
    })
  } catch (err) {
    logger.error('QQ 音乐歌手推荐获取异常:', err && err.message)
    return upstreamError(`QQ 音乐歌手推荐获取失败: ${err && err.message}`)
  }
}
