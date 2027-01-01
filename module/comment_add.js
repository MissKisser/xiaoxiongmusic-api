const { resourceTypeMap } = require('../util/config.json')
const createOption = require('../util/option.js')
const { cookieToJson, getCookieHeader, hasCookie } = require('../util/index.js')

// 动态(A_EV_2_)的评论无法由资源 id 拼出 threadId，必须由调用方直接传入
const EVENT_RESOURCE_PREFIX = 'A_EV_2_'

/**
 * 解析登录凭据，解析顺序与 util/option.js 的 createOption 保持一致：
 * query.cookie -> 请求头 Cookie -> NETEASE_COOKIE 环境变量。
 *
 * @param {Record<string, any>} query 请求参数
 * @returns {Record<string, string>} cookie 键值表
 */
const resolveCookie = (query) => {
  if (hasCookie(query.cookie)) {
    return typeof query.cookie === 'string'
      ? cookieToJson(query.cookie)
      : query.cookie
  }

  const headerCookie = getCookieHeader(query.headers)
  if (hasCookie(headerCookie)) {
    return cookieToJson(headerCookie)
  }

  const envCookie = process.env.NETEASE_COOKIE
  if (hasCookie(envCookie)) {
    return cookieToJson(envCookie)
  }

  return {}
}

/**
 * 判断凭据是否具备登录态。MUSIC_U 是网易云登录后的用户票据，
 * 缺失时上游写接口只会返回 301(需要登录)。
 *
 * @param {Record<string, string>} cookie cookie 键值表
 * @returns {boolean} 是否已登录
 */
const hasLogin = (cookie) => {
  const musicU = cookie.MUSIC_U || cookie.music_u
  return typeof musicU === 'string' && musicU.length > 0
}

/**
 * 将上游错误码映射为可读提示。
 *
 * @param {any} code 上游业务码
 * @param {any} msg 上游原始提示
 * @returns {string} 可读错误提示
 */
const describeUpstreamError = (code, msg) => {
  if (typeof msg === 'string' && msg.length > 0) {
    return msg
  }
  switch (Number(code)) {
    case 301:
      return '需要登录'
    case 400:
      return '评论内容或参数不被上游接受'
    case 405:
      return '上游拒绝了该评论请求'
    case 460:
    case -460:
      return '触发上游风控，请稍后重试'
    default:
      return '发表评论失败'
  }
}

/**
 * 发表评论。参数口径与仓库内其它评论模块保持一致：
 * type 为资源类型(0 歌曲 / 1 MV / 2 歌单 / 3 专辑 / 4 电台 / 5 视频 / 6 动态 / 7 电台节目)，
 * id 为资源 id，content 为评论正文。
 *
 * 动态(type=6)的 threadId 无法由 id 推导，需通过 threadId 参数直接传入。
 *
 * @param {Record<string, any>} query 请求参数
 * @param {Function} request 出站请求封装
 * @returns {Promise<any>} 上游应答或结构化的本地校验错误
 */
module.exports = async (query, request) => {
  const type = String(query.type ?? '')
  const id = String(query.id ?? '').trim()
  const content = typeof query.content === 'string' ? query.content : ''

  if (!resourceTypeMap[type]) {
    return {
      status: 400,
      body: {
        code: 400,
        msg: '缺少或非法的 type 参数(0 歌曲 / 1 MV / 2 歌单 / 3 专辑 / 4 电台 / 5 视频 / 6 动态 / 7 电台节目)',
      },
    }
  }

  if (!id) {
    return {
      status: 400,
      body: {
        code: 400,
        msg: '缺少 id 参数(资源 id)',
      },
    }
  }

  if (!content.trim()) {
    return {
      status: 400,
      body: {
        code: 400,
        msg: '缺少 content 参数(评论内容)',
      },
    }
  }

  const cookie = resolveCookie(query)
  if (!hasLogin(cookie)) {
    return {
      status: 401,
      body: {
        code: 401,
        msg: '需要登录: 请先在客户端登录网易云账号后再发表评论',
      },
    }
  }

  const prefix = resourceTypeMap[type]
  const threadId =
    prefix === EVENT_RESOURCE_PREFIX
      ? String(query.threadId || '').trim()
      : prefix + id

  if (!threadId) {
    return {
      status: 400,
      body: {
        code: 400,
        msg: '动态评论(type=6)需要额外传入 threadId 参数',
      },
    }
  }

  const data = {
    threadId,
    content,
    resourceType: '0',
    expressionPicId: '-1',
    bubbleId: '-1',
  }

  try {
    const response = await request(
      `/api/resource/comments/add`,
      data,
      createOption(query, 'xeapi', 'v3'),
    )

    const body = (response && response.body) || {}

    if (Number(body.code) !== 200) {
      return {
        status: (response && response.status) || 400,
        body: {
          code: body.code === undefined ? 400 : body.code,
          msg: describeUpstreamError(body.code, body.msg),
        },
      }
    }

    return {
      status: 200,
      body: {
        code: 200,
        data: {
          commentId: body.id ?? body.commentId ?? null,
          threadId,
          type,
        },
      },
      cookie: (response && response.cookie) || [],
    }
  } catch (error) {
    const upstreamBody =
      (error && typeof error === 'object' && error.body) || {}
    const upstreamCode = upstreamBody.code
    const status =
      Number(upstreamCode) === 301 ? 401 : (error && error.status) || 502

    return {
      status,
      body: {
        code: upstreamCode === undefined ? status : upstreamCode,
        msg: describeUpstreamError(upstreamCode, upstreamBody.msg),
      },
    }
  }
}
