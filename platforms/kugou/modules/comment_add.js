/**
 * 酷狗评论发布（发主评论 / 回复楼层）
 *
 * 协议口径来自开源实现 Linsxyx/KugouMusic.NET 的
 * `src/Libraries/KuGou.Net/Protocol/Raw/RawCommentApi.cs`（发评、回复、删评三段），
 * 本仓只实现发评与回复两段。
 *
 * 发主评论：POST https://gateway.kugou.com/index.php?r=commentsv3/add
 * - 路由头 `x-router: m.comment.service.kugou.com`。写接口**必须**带该头：
 *   请求路径 `/index.php` 由评论服务处理，不带路由头会落到别的服务。
 *   与读评论（`/mcomment/v1/cmtlist`）的约束相反——读接口带了该头会被网关
 *   判为路径未授权并回 `Access Deny !!!`，所以读接口一律不带。
 * - 查询参数：r / code（评论池）/ childrenid / childrenname / kugouid / ver /
 *   clienttoken / appid / clientver / mid / clienttime / uuid / dfid / key
 * - key = md5(appid + 盐值 + clientver + clienttime + mid + 请求体)，
 *   与本仓 core/crypto 的 signParamsKey 同构。
 * - 请求体：`{"data":{"content":"…","album_audio_id":"…","images":[]}}`
 *
 * 回复楼层：POST https://gateway.kugou.com/index.php?r=commentsv2/reply
 * - content / tid / is_t / pid 走查询参数，请求体为空。
 * - key = md5(appid + 盐值 + clientver + clienttime + mid)
 * - 引用被回复者时正文拼 `//@昵称:原评论`。
 *
 * 登录态：token 与 userid 缺一不可，缺任一项时直接返回未登录，不发请求。
 */

const { kgGatewayRequest, kgErrorCode } = require('../core/request')
const { readSession, isLoggedIn } = require('../core/session')
const { getDeviceMid, signParamsKey } = require('../core/crypto')
const { getKgAppid, getKgClientver } = require('../core/config')
const {
  success,
  badRequest,
  unauthorized,
  upstreamError,
} = require('../../shared/response')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('kugou')

/** 歌曲评论池 */
const COMMENT_POOL_SONG = 'fc4be23b4e972707f36b8a828a93ba8a'

/** 专辑评论池 */
const COMMENT_POOL_ALBUM = '94f1792ced1df89aa68a7939eaf2efca'

/** 歌单评论池 */
const COMMENT_POOL_PLAYLIST = 'ca53b96fe5a1d9c22d71c8f522ef7c4f'

/** 评论池与对象类型的对应关系 */
const POOL_BY_TYPE = {
  song: COMMENT_POOL_SONG,
  album: COMMENT_POOL_ALBUM,
  playlist: COMMENT_POOL_PLAYLIST,
}

/** 评论服务路由头 */
const COMMENT_SERVICE_ROUTER = 'm.comment.service.kugou.com'

/** 评论正文长度上限（按码点计） */
const MAX_COMMENT_LENGTH = 200

/**
 * 取第一个非空字符串
 * @param {...any} values 候选值
 * @returns {string} 第一个非空字符串，全为空时返回空串
 */
const firstNonEmpty = (...values) => {
  for (const value of values) {
    if (value === undefined || value === null) continue
    const text = String(value).trim()
    if (text) return text
  }
  return ''
}

/**
 * 解析评论对象 id
 *
 * 歌曲走 album_audio_id 口径（社区叫 mixsongid），专辑 / 歌单直接用各自的 id。
 * @param {Record<string, any>} query 调用参数
 * @param {string} type 评论对象类型：song / album / playlist
 * @returns {string} 解析出的 id，取不到时返回空串
 */
const resolveTargetId = (query, type) => {
  const songCandidates = [
    query?.mixsongid,
    query?.mixSongId,
    query?.albumAudioId,
    query?.album_audio_id,
    query?.extId,
  ]
  const resourceCandidates = [
    query?.id,
    query?.albumId,
    query?.album_id,
    query?.playlistId,
    query?.playlist_id,
    query?.specialid,
    query?.global_collection_id,
  ]
  return firstNonEmpty(
    ...(type === 'song' ? songCandidates : resourceCandidates),
  )
}

/**
 * 统计正文字符数（按码点计，emoji 记 1 个）
 * @param {string} text 正文
 * @returns {number} 字符数
 */
const countCharacters = (text) => Array.from(String(text || '')).length

/**
 * 把秒级时间戳格式化为 `YYYY-MM-DD HH:mm:ss`
 * @param {number} timestamp 秒级时间戳
 * @returns {string} 格式化后的时间
 */
const formatTime = (timestamp) => {
  const date = new Date(timestamp * 1000)
  const pad = (value) => String(value).padStart(2, '0')
  return [
    date.getFullYear(),
    '-',
    pad(date.getMonth() + 1),
    '-',
    pad(date.getDate()),
    ' ',
    pad(date.getHours()),
    ':',
    pad(date.getMinutes()),
    ':',
    pad(date.getSeconds()),
  ].join('')
}

/**
 * 从评论列表响应里取出评论池标识与资源名
 *
 * `childrenid` 在响应顶层（部分形态在 data 下），逐条评论里的
 * `special_child_id` 是同一语义的兜底。
 * @param {any} response 评论列表响应
 * @returns {{ childrenid: string, childrenname: string }} 评论池信息
 */
const extractPool = (response) => {
  const root = response && typeof response === 'object' ? response : {}
  const payload = root.data && typeof root.data === 'object' ? root.data : {}
  const list = Array.isArray(root.list) ? root.list : []
  const first = list[0] && typeof list[0] === 'object' ? list[0] : {}

  return {
    childrenid: firstNonEmpty(
      root.childrenid,
      payload.childrenid,
      first.special_child_id,
    ),
    childrenname: firstNonEmpty(
      root.childrenname,
      payload.childrenname,
      first.special_child_name,
    ),
  }
}

/**
 * 读取歌曲评论池标识
 *
 * 走读评论接口取回评论池标识（childrenid）与资源名（childrenname）。
 * 该接口**不带** `x-router` 头，带了会被网关判为路径未授权。
 * @param {string} id 歌曲 id（album_audio_id 口径）
 * @param {string} code 评论池 code
 * @returns {Promise<{ childrenid: string, childrenname: string }>} 评论池信息
 */
const readCommentPool = async (id, code) => {
  const response = await kgGatewayRequest(
    '/mcomment/v1/cmtlist',
    {},
    {
      method: 'POST',
      params: {
        ver: 6,
        mixsongid: id,
        need_show_image: 1,
        p: 1,
        pagesize: 1,
        show_classify: 0,
        show_hotword_list: 0,
        extdata: '0',
        code,
      },
    },
  )

  if (typeof response === 'string') return { childrenid: '', childrenname: '' }
  return extractPool(response)
}

/**
 * 解析评论池标识
 *
 * 显式传入优先；专辑 / 歌单的评论池标识就是对象 id；
 * 歌曲的评论池标识需从评论列表响应里取。
 * @param {Record<string, any>} query 调用参数
 * @param {string} type 评论对象类型
 * @param {string} id 评论对象 id
 * @param {string} code 评论池 code
 * @returns {Promise<{ childrenid: string, childrenname: string }>} 评论池信息
 */
const resolvePool = async (query, type, id, code) => {
  const explicit = {
    childrenid: firstNonEmpty(
      query?.childrenid,
      query?.childrenId,
      query?.specialId,
      query?.special_id,
    ),
    childrenname: firstNonEmpty(
      query?.childrenname,
      query?.childrenName,
      query?.songName,
      query?.name,
    ),
  }

  if (explicit.childrenid) return explicit
  if (type !== 'song') {
    return { childrenid: id, childrenname: explicit.childrenname }
  }

  const pool = await readCommentPool(id, code)
  return {
    childrenid: pool.childrenid,
    childrenname: firstNonEmpty(pool.childrenname, explicit.childrenname),
  }
}

/**
 * 解析酷狗业务错误
 * @param {any} response 业务响应体
 * @returns {string} 错误描述，响应正常时返回空串
 */
const businessError = (response) => {
  if (!response || typeof response !== 'object') return '响应格式异常'

  const errCode = kgErrorCode(response)
  if (errCode !== 0) {
    if (errCode === 20018) return '登录状态已过期，请重新登录酷狗账号'
    if (errCode === 20028 || errCode === 34139) {
      return `触发酷狗安全验证（error_code=${errCode}），请稍后再试或在酷狗客户端完成验证`
    }
    const message = response.errmsg || response.msg || response.message || ''
    return `error_code=${errCode} ${message}`.trim()
  }

  const rawStatus = response.status
  const status =
    rawStatus === undefined || rawStatus === null ? 1 : Number(rawStatus)
  if (status !== 1 && status !== 200) return `status=${status}`

  return ''
}

/**
 * 从业务响应里取出新增评论的 id
 * @param {any} response 业务响应体
 * @returns {string} 评论 id，取不到时返回空串
 */
const extractCommentId = (response) => {
  const root = response && typeof response === 'object' ? response : {}
  const data = root.data && typeof root.data === 'object' ? root.data : {}
  return firstNonEmpty(
    data.id,
    data.comment_id,
    data.cid,
    root.id,
    root.comment_id,
    root.cid,
  )
}

/**
 * 构造写接口的公共查询参数
 * @param {{ token: string, userid: string, dfid: string }} session 酷狗会话凭据
 * @param {number} clienttime 秒级时间戳
 * @param {string} mid 设备 MID
 * @returns {Record<string, any>} 公共查询参数
 */
const buildBaseParams = (session, clienttime, mid) => ({
  kugouid: session.userid,
  ver: 6,
  clienttoken: session.token,
  appid: getKgAppid(),
  clientver: getKgClientver(),
  mid,
  clienttime,
  uuid: '-',
  dfid: session.dfid || '-',
})

/**
 * 发表酷狗评论
 * @param {Record<string, any>} [query] 调用参数
 * @param {string} [query.action] 动作：add（默认，发主评论）/ reply（回复楼层）
 * @param {string} [query.content] 评论正文
 * @param {string} [query.mixsongid] 歌曲 id（album_audio_id 口径）
 * @param {string} [query.type] 评论对象类型：song / album / playlist
 * @param {string} [query.childrenid] 评论池标识，显式传入时不再回查
 * @param {string} [query.tid] 回复目标评论 id（回复时必填）
 * @param {string} [query.pid] 被回复的父评论 id（回复时可选）
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
module.exports = async (query = {}) => {
  const action = String(query.action || 'add')
    .trim()
    .toLowerCase()
  const isReply = action === 'reply'

  const content = String(
    query.content ?? query.text ?? query.comment ?? '',
  ).trim()
  if (!content) return badRequest('评论内容不能为空')

  const length = countCharacters(content)
  if (length > MAX_COMMENT_LENGTH) {
    return badRequest(`评论最多 ${MAX_COMMENT_LENGTH} 字，当前 ${length} 字`)
  }

  const session = readSession(query)
  if (!isLoggedIn(session)) {
    return unauthorized('未登录：发表酷狗评论需要账号 token 与 userid')
  }

  const type = String(query.type || 'song').toLowerCase()
  const code = String(query.code || POOL_BY_TYPE[type] || COMMENT_POOL_SONG)
  const id = resolveTargetId(query, type)
  if (!id) {
    return badRequest(
      type === 'song'
        ? 'id required：酷狗评论需要 album_audio_id 口径的 id（字段名可用 mixsongid / mixSongId / albumAudioId / album_audio_id / extId）'
        : 'id required：专辑 / 歌单评论需要对象 id（字段名可用 id / albumId / playlistId / specialid）',
    )
  }

  const tid = firstNonEmpty(query.tid, query.commentId, query.comment_id)
  if (isReply && !tid) {
    return badRequest(
      '回复需要目标评论 id（字段名可用 tid / commentId / comment_id）',
    )
  }

  const pid = firstNonEmpty(query.pid, query.parentId, query.parent_id, '0')

  let pool
  try {
    pool = await resolvePool(query, type, id, code)
  } catch (err) {
    logger.warn('解析酷狗评论池标识失败：', err.message || err)
    return upstreamError(`解析酷狗评论池标识失败：${err.message || err}`)
  }

  if (!pool.childrenid) {
    return upstreamError(
      '无法解析该对象的评论池标识（childrenid），暂时无法发表评论',
    )
  }

  const clienttime = Math.floor(Date.now() / 1000)
  const mid = getDeviceMid()
  const dfid = session.dfid || '-'
  const params = {
    ...buildBaseParams(session, clienttime, mid),
    code,
    childrenid: pool.childrenid,
  }
  if (pool.childrenname) params.childrenname = pool.childrenname

  let body = {}
  if (isReply) {
    const replyUser = firstNonEmpty(query.replyUserName, query.reply_user_name)
    const replyText = firstNonEmpty(query.replyContent, query.reply_content)
    let finalContent = content
    if (replyUser && replyText && !finalContent.includes('//@')) {
      finalContent = `${finalContent}//@${replyUser}:${replyText}`
    }
    params.r = 'commentsv2/reply'
    params.content = finalContent
    params.tid = tid
    params.is_t = pid === '0' ? '1' : '0'
    params.pid = pid
    params.key = signParamsKey(`${clienttime}${mid}`)
  } else {
    body = {
      data: {
        content,
        // album_audio_id 只对歌曲成立：歌曲评论用 album_audio_id 口径，
        // 专辑 / 歌单的评论对象是各自的 id，不能塞进这个字段
        ...(type === 'song' && id ? { album_audio_id: id } : {}),
        images: [],
      },
    }
    params.r = 'commentsv3/add'
    params.key = signParamsKey(`${clienttime}${mid}${JSON.stringify(body)}`)
  }

  let response
  try {
    response = await kgGatewayRequest('/index.php', body, {
      method: 'POST',
      params,
      headers: {
        'x-router': COMMENT_SERVICE_ROUTER,
        dfid,
        mid,
        clienttime: String(clienttime),
      },
      session,
    })
  } catch (err) {
    logger.warn('发表酷狗评论失败：', err.message || err)
    return upstreamError(`发表酷狗评论失败：${err.message || err}`)
  }

  if (typeof response === 'string') {
    logger.warn('酷狗评论发布接口返回非 JSON 文本：', response)
    return upstreamError('酷狗评论发布接口返回非预期内容', { raw: response })
  }

  const error = businessError(response)
  if (error) {
    logger.warn('发表酷狗评论失败：', error)
    return upstreamError(`发表酷狗评论失败：${error}`, { raw: response })
  }

  const commentId = extractCommentId(response)

  return success({
    code: 200,
    action: isReply ? 'reply' : 'add',
    id,
    type,
    childrenid: pool.childrenid,
    commentId,
    comment: {
      id: commentId,
      content,
      time: formatTime(clienttime),
      likedCount: 0,
      replyCount: 0,
      parentId: pid,
      isAuthor: false,
      user: {
        id: String(session.userid),
        name: '',
        avatar: '',
      },
      images: [],
      replies: [],
      location: '',
    },
    raw: response,
  })
}
