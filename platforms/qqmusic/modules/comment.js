/**
 * QQ 音乐：歌曲评论
 *
 * 按歌曲取评论。`type` 为 `hot` 时取热门评论，为 `new` 时按时间取最新评论。
 * 游标翻页用 `cursor` 传入上一次的 `nextCursor`。
 *
 * 评论接口的业务主键是**数字歌曲 ID**，不是歌曲 mid：
 * 直接把 mid 填进 `BizId` 会被接口判为无效（返回空列表）。
 * 因此传入 mid 时先经歌曲详情接口换算出数字 ID 再查评论；
 * 调用方直接传数字 ID 时则跳过换算，少一次请求。
 *
 * 传入 `action: 'add'`（或 `'publish'`）时改为发布评论：
 * - `content`：评论正文，必填；
 * - `replyId`：被回复的评论 id，可选，回复时带上 `RepliedCmId`；
 * - 未传 `action` 时保持读评论行为，向后兼容既有调用方。
 *
 * 发布评论必须登录，未登录时直接返回未登录错误且不发请求。
 */

const { qmRequest } = require('../core/request')
const { readSession } = require('../core/credential')
const { isQQMusicAuthExpired } = require('../core/auth')
const {
  success,
  unauthorized,
  badRequest,
  upstreamError,
} = require('../../shared/response')
const { parseCookie } = require('../../shared/cookie')
const { createLogger } = require('../../shared/logger')

const logger = createLogger('qqmusic')

/**
 * 写类接口要求的 Referer
 *
 * QQ 音乐对写接口校验来源：无尾斜杠的 `https://y.qq.com` 会被判为非法来源，
 * 写接口统一返回 inner=1000 / authorize fail；带尾斜杠的 `https://y.qq.com/` 才能写入。
 */
const WRITE_REFERER = 'https://y.qq.com/'

/** 发布评论的接口模块名 */
const COMMENT_WRITE_MODULE = 'music.globalComment.CommentWriteServer'

/** 发布评论的接口方法名 */
const COMMENT_WRITE_METHOD = 'AddComment'

/** 歌曲评论的业务类型码 */
const BIZ_TYPE_SONG = 1

/** 评论正文长度上限（与客户端「剩余 {n} 字」上限一致） */
const MAX_CONTENT_LENGTH = 300

/**
 * 从歌曲详情响应中取出歌曲主体
 * @param {Record<string, any>} data 接口返回的数据段
 * @returns {Record<string, any> | null} 歌曲主体
 */
const pickTrack = (data) => {
  if (!data) return null
  if (data.track_info) return data.track_info
  if (data.song_info) return data.song_info
  if (Array.isArray(data.songs) && data.songs[0]) return data.songs[0]
  if (data.songid || data.mid) return data
  return null
}

/**
 * 归一化评论条目
 *
 * 上游字段是大驼峰，这里统一转成小驼峰。
 * @param {Record<string, any>} item 接口返回的评论
 * @returns {Record<string, any>} 归一化后的评论
 */
const normalizeComment = (item) => {
  const source = item || {}

  return {
    id: source.CmId ?? '',
    content: source.Content ?? '',
    nick: source.Nick ?? '',
    avatar: source.Avatar ?? '',
    location: source.Location ?? '',
    pic: source.Pic ?? '',
    encryptedUin: source.EncryptUin ?? '',
    praiseNum: source.PraiseNum ?? 0,
    replyCount: source.ReplyCnt ?? 0,
    publishTime: source.PubTime ?? 0,
    seqNo: source.SeqNo ?? '',
    songId: source.SongId ?? '',
    replies: (source.RepliedComments || []).map(normalizeComment),
    subComments: (source.SubComments || []).map(normalizeComment),
  }
}

/**
 * 解析歌曲的数字 ID
 *
 * 传入的已是数字 ID 时直接返回；传入 mid 时用歌曲详情接口换算。
 * @param {string} value 歌曲 mid 或数字 ID
 * @param {{ uin: string, cookies: Record<string, string> } | null} session 登录凭据
 * @returns {Promise<string>} 数字歌曲 ID，解析不出来时返回空串
 */
const resolveSongId = async (value, session) => {
  const text = String(value).trim()
  if (/^\d+$/.test(text)) return text

  const detail = await qmRequest(
    'music.pf_song_detail_svr',
    'get_song_detail_yqq',
    { song_type: 0, song_mid: text },
    { session: session || null },
  )
  const track = pickTrack(detail)
  return track ? String(track.id ?? '') : ''
}

/**
 * 取出可用的登录凭据
 *
 * 发布评论是写操作，必须有账号标识与登录密钥，否则一律按未登录处理。
 * @param {Record<string, any>} query 调用参数
 * @returns {{ uin: string, cookies: Record<string, string> } | null} 凭据，取不到时返回 null
 */
const resolveAuthSession = (query) => {
  const session = readSession(query)
  if (!session) return null

  const cookies =
    typeof session.cookies === 'string'
      ? parseCookie(session.cookies)
      : session.cookies || {}
  const uin = String(
    session.uin || cookies.qm_str_musicid || cookies.uin || cookies.wxuin || '',
  ).replace(/^o/, '')
  const hasKey = Boolean(
    cookies.qm_keyst ||
    cookies.qqmusic_key ||
    cookies.pskey ||
    cookies.p_skey ||
    cookies.skey,
  )
  if (!uin || uin === '0' || !hasKey) return null

  return { ...session, uin, cookies }
}

/**
 * 读取歌曲评论
 * @param {Record<string, any>} query 调用参数
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
const readComments = async (query = {}) => {
  const raw = String(query.mid ?? query.song_mid ?? query.id ?? '').trim()
  if (!raw) return badRequest('id required')

  const type = query.type === 'new' ? 'new' : 'hot'
  const page = Math.max(1, Number(query.page ?? 1) || 1)
  const limit = Math.min(100, Math.max(1, Number(query.limit ?? 20) || 20))
  const cursor = String(query.cursor ?? '')
  const session = readSession(query)

  try {
    const songId = await resolveSongId(raw, session)
    if (!songId) {
      return upstreamError(`解析歌曲 ID 失败: ${raw}`)
    }

    const param = {
      BizType: 1,
      BizId: songId,
      LastCommentSeqNo: cursor,
      PageSize: limit,
      PageNum: page - 1,
      PicEnable: 1,
      ...(type === 'hot'
        ? { HotType: 1, WithAirborne: 0 }
        : { HashTagID: '', SelfSeeEnable: 1, AudioEnable: 1 }),
    }

    const data = await qmRequest(
      'music.globalComment.CommentRead',
      type === 'hot' ? 'GetHotCommentList' : 'GetNewCommentList',
      param,
      { session: session || null },
    )

    const list = (data && data.CommentList) || {}
    const comments = (list.Comments || []).map(normalizeComment)
    const hasMore = list.HasMore === 1

    return success({
      id: songId,
      mid: /^\d+$/.test(raw) ? '' : raw,
      type,
      page,
      total: list.Total ?? comments.length,
      hasMore,
      nextCursor: hasMore
        ? comments.length > 0
          ? comments[comments.length - 1].seqNo
          : ''
        : '',
      comments,
      raw: data,
    })
  } catch (err) {
    logger.error('读取歌曲评论异常:', err && err.message)
    return upstreamError(`读取歌曲评论失败: ${err && err.message}`)
  }
}

/**
 * 发布歌曲评论
 *
 * 上游写接口与客户端协议一致：`music.globalComment.CommentWriteServer.AddComment`，
 * 参数为 `BizType` / `BizId` / `Content`，回复时附 `RepliedCmId`。
 * @param {Record<string, any>} query 调用参数
 * @returns {Promise<{ status: number, body: any, cookie: string[] }>} 统一响应
 */
const publishComment = async (query = {}) => {
  const authSession = resolveAuthSession(query)
  if (!authSession) return unauthorized('未登录 QQ 音乐账号')

  const raw = String(query.mid ?? query.song_mid ?? query.id ?? '').trim()
  if (!raw) return badRequest('id required')

  const content = String(query.content ?? '').trim()
  if (!content) return badRequest('content required')
  if ([...content].length > MAX_CONTENT_LENGTH) {
    return badRequest(`评论内容最多 ${MAX_CONTENT_LENGTH} 字`)
  }

  // 读接口的 type 是排序口径（hot / new），发布时同样指向歌曲评论
  const resourceType = String(query.type ?? 'song')
    .trim()
    .toLowerCase()
  if (!['song', 'hot', 'new'].includes(resourceType)) {
    return badRequest(`暂仅支持歌曲评论，当前类型: ${resourceType}`)
  }

  const replyId = String(query.replyId ?? query.parentId ?? '').trim()

  try {
    const songId = await resolveSongId(raw, authSession)
    if (!songId) {
      return upstreamError(`解析歌曲 ID 失败: ${raw}`)
    }

    const param = {
      BizType: BIZ_TYPE_SONG,
      BizId: songId,
      Content: content,
    }
    if (replyId) param.RepliedCmId = replyId

    const data = await qmRequest(
      COMMENT_WRITE_MODULE,
      COMMENT_WRITE_METHOD,
      param,
      { session: authSession, referer: WRITE_REFERER },
    )

    if (!data) {
      return upstreamError('发布评论未返回结果')
    }

    const subCode = Number(data.SubCode ?? 0)
    if (subCode !== 0) {
      logger.warn('发布评论被上游拒绝:', subCode, data.Msg)
      return upstreamError('发布评论失败', {
        subCode,
        msg: String(data.Msg ?? ''),
      })
    }

    return success({
      id: songId,
      mid: /^\d+$/.test(raw) ? '' : raw,
      type: resourceType,
      content,
      replyId,
      commentId: String(data.AddedCmId ?? ''),
      parentId: String(data.ParentCmId ?? ''),
      floor: Number((data.Floor && data.Floor.Num) || 0),
      subCode,
      msg: String(data.Msg ?? ''),
      verifyUrl: String(data.VerifyUrl ?? ''),
      raw: data,
    })
  } catch (err) {
    if (err && err.inner === 1000) {
      // 写接口的 1000 表示互联 cookie 授权失败，不代表登录态过期
      logger.warn('发布评论授权失败:', err && err.message)
      return upstreamError('发布评论被拒: 授权失败（缺少互联 cookie 授权）', {
        inner: 1000,
      })
    }
    if (isQQMusicAuthExpired(err)) {
      logger.warn('QQ 音乐凭据已失效:', err && err.message)
      return unauthorized('QQ 音乐登录已过期，请重新登录')
    }
    logger.error('发布歌曲评论异常:', err && err.message)
    return upstreamError(`发布歌曲评论失败: ${err && err.message}`)
  }
}

module.exports = async (query = {}) => {
  const action = String(query.action ?? '')
    .trim()
    .toLowerCase()
  if (action === 'add' || action === 'publish') {
    return publishComment(query)
  }
  return readComments(query)
}
