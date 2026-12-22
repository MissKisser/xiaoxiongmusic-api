/**
 * 酷狗音乐热搜榜
 *
 * 主通道走酷狗网关原生热搜榜接口：
 * - `GET /api/v3/search/hot_tab`（`x-router: msearch.kugou.com`，`navid=1`、`plat=2`）
 * - 返回 `data.list[]` 为榜单 tab 列表，每个 tab 带 `name` 与 `keywords[]`
 *
 * 兜底通道走移动服务公开热搜列表：
 * - `GET https://mobileservice.kugou.com/api/v5/search/hot/list`
 * - 返回 `data.info[]`，条目带 `keyword`
 *
 * 上游不返回真实热度值，条目只保留榜位、关键词与描述占位；
 * 上游 `reason` 与 `keyword` 恒等，`description` 统一留空避免重复展示。
 */

const { kgGatewayRequest, kgRequest } = require('../core/request')
const { KG_ANDROID_UA } = require('../core/config')
const { success, upstreamError } = require('../../shared/response')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('kugou')

/** 原生热搜榜端点（网关相对路径） */
const KG_HOT_TAB_PATH = '/api/v3/search/hot_tab'

/** 原生热搜榜路由头 */
const KG_HOT_TAB_ROUTER = 'msearch.kugou.com'

/** 兜底热搜列表地址 */
const KG_HOT_LIST_URL = 'https://mobileservice.kugou.com/api/v5/search/hot/list'

/** 默认榜单 tab 名 */
const DEFAULT_TAB_NAME = '热搜榜'

/** 默认条数 */
const DEFAULT_LIMIT = 20

/** 条数上限 */
const MAX_LIMIT = 50

/**
 * 归一化热搜条目
 * @param {any} item 上游热搜条目
 * @param {number} index 条目序号（从 0 开始）
 * @returns {{ rank: number, keyword: string, description: string }} 归一化后的热搜条目
 */
const normalizeHotItem = (item, index) => {
  const source = item || {}
  return {
    rank: index + 1,
    keyword: String(source.keyword ?? '').trim(),
    description: '',
  }
}

/**
 * 归一化热搜条目列表（丢弃空关键词并重排榜位）
 * @param {any[]} items 上游热搜条目列表
 * @returns {Array<{ rank: number, keyword: string, description: string }>} 归一化后的热搜条目列表
 */
const normalizeHotList = (items) => {
  const list = []
  for (const item of items) {
    const normalized = normalizeHotItem(item, list.length)
    if (!normalized.keyword) continue
    list.push(normalized)
  }
  return list
}

/**
 * 读取原生热搜榜指定 tab 的关键词
 * @param {string} tabName 目标榜单 tab 名
 * @returns {Promise<any[]>} 榜内热搜条目
 */
const fetchHotTab = async (tabName) => {
  const body = await kgGatewayRequest(
    KG_HOT_TAB_PATH,
    {},
    {
      method: 'GET',
      params: { navid: 1, plat: 2 },
      headers: { 'x-router': KG_HOT_TAB_ROUTER },
    },
  )

  const tabs =
    body && body.data && Array.isArray(body.data.list) ? body.data.list : []
  const target =
    tabs.find((tab) => String((tab && tab.name) ?? '').trim() === tabName) ??
    tabs[0] ??
    null
  return target && Array.isArray(target.keywords) ? target.keywords : []
}

/**
 * 读取兜底热搜列表
 * @returns {Promise<any[]>} 上游热搜条目
 */
const fetchHotList = async () => {
  const body = await kgRequest(KG_HOT_LIST_URL, {
    headers: { 'User-Agent': KG_ANDROID_UA },
  })
  return body && body.data && Array.isArray(body.data.info)
    ? body.data.info
    : []
}

/**
 * 读取酷狗音乐热搜榜
 * @param {Record<string, any>} [query] 调用参数
 * @param {string} [query.tab] 榜单 tab 名，默认「热搜榜」
 * @param {number} [query.limit] 返回条数，默认 20，上限 50
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
module.exports = async (query = {}) => {
  const tabName =
    String(query.tab ?? DEFAULT_TAB_NAME).trim() || DEFAULT_TAB_NAME
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(query.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT),
  )

  try {
    let list = []
    try {
      list = normalizeHotList(await fetchHotTab(tabName))
    } catch (err) {
      logger.warn(
        '酷狗原生热搜榜获取失败，降级到兜底通道：',
        err && err.message,
      )
    }

    if (!list.length) list = normalizeHotList(await fetchHotList())

    const limited = list.slice(0, limit)
    return success({
      code: 200,
      total: limited.length,
      list: limited,
    })
  } catch (err) {
    logger.error('酷狗热搜获取异常:', err && err.message)
    return upstreamError(`酷狗热搜获取失败: ${err && err.message}`)
  }
}
