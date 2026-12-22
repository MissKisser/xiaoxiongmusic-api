/**
 * 酷狗音乐首页「场景电台」主题卡
 *
 * 端点：`POST http://gateway.kugou.com/everydayrec.service/v1/mul_theme_category_recommend`
 * body `{"show_theme_category_ids":""}`：
 * - `data.all_theme_detail_list[]` 是主题目录，卡片字段在条目本身或 `theme_detail`
 * - `data.theme_list[]` 是带曲目的主题，卡片字段在 `theme_detail`
 *
 * 主题目录在前、带曲目的主题在后补充，同一主题号只保留一条；
 * 卡片字段取主题号、标题、标签、副标题与主题图，封面尺寸统一填充为 300。
 */

const { kgGatewayRequest } = require('../core/request')
const { success, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('kugou')

/** 多主题推荐端点（网关相对路径） */
const KG_MUL_THEME_PATH = '/everydayrec.service/v1/mul_theme_category_recommend'

/** 主题推荐网关地址 */
const KG_GATEWAY_BASE_URL = 'http://gateway.kugou.com'

/** 默认条数 */
const DEFAULT_LIMIT = 6

/** 条数上限 */
const MAX_LIMIT = 12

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
 * 归一化主题卡
 * @param {any} detail 上游主题详情
 * @returns {{ id: string, title: string, tag: string, subTitle: string, cover: string }} 归一化后的主题卡
 */
const normalizeTheme = (detail) => {
  const source = detail || {}
  return {
    id: String(source.id ?? source.theme_category_id ?? ''),
    title: decodeName(source.title ?? ''),
    tag: decodeName(source.tag ?? ''),
    subTitle: decodeName(source.sub_title ?? ''),
    cover: fillCover(source.pic ?? source.card_pic ?? '', 300),
  }
}

/**
 * 读取酷狗音乐场景电台主题卡
 * @param {Record<string, any>} [query] 调用参数
 * @param {number} [query.limit] 返回条数，默认 6，上限 12
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
module.exports = async (query = {}) => {
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(query.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT),
  )

  try {
    const body = await kgGatewayRequest(
      KG_MUL_THEME_PATH,
      { show_theme_category_ids: '' },
      {
        method: 'POST',
        baseURL: KG_GATEWAY_BASE_URL,
      },
    )

    const data = (body && body.data) || {}
    const details = []
    const seen = new Set()
    const catalog = Array.isArray(data.all_theme_detail_list)
      ? data.all_theme_detail_list
      : []
    const themed = Array.isArray(data.theme_list) ? data.theme_list : []
    for (const detail of [...catalog, ...themed]) {
      const raw = (detail && detail.theme_detail) ?? detail
      const id = String((raw && raw.id) ?? '')
      if (!id || seen.has(id)) continue
      seen.add(id)
      details.push(raw)
    }

    const list = details
      .slice(0, limit)
      .map(normalizeTheme)
      .filter((item) => !!item.id)

    return success({
      code: 200,
      total: details.length,
      list,
    })
  } catch (err) {
    logger.error('酷狗场景电台获取异常:', err && err.message)
    return upstreamError(`酷狗场景电台获取失败: ${err && err.message}`)
  }
}
