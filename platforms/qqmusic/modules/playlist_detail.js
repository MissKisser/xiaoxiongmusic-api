/**
 * QQ 音乐：歌单详情与歌曲
 *
 * 读取任意歌单（自建或他人收藏）的详情与歌曲列表。
 * 歌单号是 `tid`，自己的歌单可额外传 `dirId` 以命中收藏目录。
 * 歌单概要优先取主响应 `dirinfo`，仅在标题或封面缺失时才走兜底查询。
 */

const { qmRequest } = require('../core/request')
const { readSession } = require('../core/credential')
const { success, badRequest, upstreamError } = require('../../shared/response')
const { parseCookie } = require('../../shared/cookie')
const { createLogger } = require('../../shared/logger')
const { resolveExplicitTitle } = require('../../shared/explicit')

const logger = createLogger('qqmusic')

/**
 * 取第一个非空字符串
 * @param {...any} values 待检查的值
 * @returns {string} 第一个非空字符串，全为空时返回空串
 */
const firstText = (...values) => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/**
 * 归一化歌曲条目里的歌手
 *
 * 上游 `singer[]` 同时给出歌手号与歌手主键，两者都要透传：
 * 歌手主键是歌手页唯一的平台内定位依据，只给名字时
 * 歌手页拿不到定位键，只能退化成派生 id，查询必然落空。
 * @param {unknown} singers 上游歌手数组
 * @returns {Array<{ id: string, mid: string, name: string }>} 归一化后的歌手数组
 */
const normalizeSongSingers = (singers) =>
  (Array.isArray(singers) ? singers : []).map((singer) => ({
    id: String((singer && singer.id) ?? ''),
    mid: String((singer && singer.mid) ?? ''),
    name: String((singer && singer.name) ?? ''),
  }))

/**
 * 归一化歌曲条目
 * @param {Record<string, any>} song 接口返回的歌曲
 * @returns {Record<string, any>} 归一化后的歌曲
 */
const normalizeSong = (song) => {
  const { name, explicit } = resolveExplicitTitle(song.name ?? '', [
    song.title_extra,
    song.title,
  ])
  return {
    id: song.id ?? 0,
    mid: song.mid ?? '',
    name,
    ...(explicit ? { explicit: true } : {}),
    artist: (song.singer ?? [])
      .map((item) => item.name ?? '')
      .filter(Boolean)
      .join(' / '),
    artists: normalizeSongSingers(song.singer),
    album: song.album ?? '',
    duration: (song.interval ?? 0) * 1000,
  }
}

/**
 * 读取歌单概要信息
 *
 * 主响应缺少标题或封面时的兜底查询，任何失败都不应让整个歌单详情请求失败。
 * @param {string} tid 歌单号
 * @param {{ uin: string, cookies: Record<string, string> } | null} authSession 请求凭据
 * @returns {Promise<Record<string, any> | null>} dirinfo 数据段，失败时返回 null
 */
const fetchDirInfo = async (tid, authSession) => {
  try {
    const data = await qmRequest(
      'music.srfDissInfo.aiDissInfo',
      'uniform_get_Dissinfo',
      { disstid: Number(tid) },
      { session: authSession, referer: 'https://y.qq.com/' },
    )
    return (data && data.dirinfo) || null
  } catch (err) {
    logger.warn('读取歌单概要失败，封面降级为空:', err && err.message)
    return null
  }
}

/**
 * 在自建歌单列表里查找指定歌单
 *
 * @param {string} tid 歌单号
 * @param {{ uin: string, cookies: Record<string, string> } | null} authSession 请求凭据
 * @returns {Promise<Record<string, any> | null>} 命中的歌单条目，未命中或失败时返回 null
 */
const fetchOwnPlaylist = async (tid, authSession) => {
  if (!authSession || !authSession.uin) return null
  try {
    const data = await qmRequest(
      'music.musicasset.PlaylistBaseRead',
      'GetPlaylistByUin',
      { uin: authSession.uin, offset: 0, size: 100, order: 1 },
      { session: authSession, referer: 'https://y.qq.com/' },
    )
    const list = (data && data.v_playlist) || []
    return list.find((item) => String((item && item.tid) ?? '') === tid) || null
  } catch (err) {
    logger.warn('读取自建歌单列表失败，封面降级为空:', err && err.message)
    return null
  }
}

/**
 * 判断字段值是否为空
 *
 * 空串、空白串、空数组与空对象都视为缺失，用于决定是否用兜底数据补齐。
 * @param {unknown} value 待判断的值
 * @returns {boolean} 是否为空
 */
const isEmptyValue = (value) => {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}

/**
 * 合并主响应与兜底响应的歌单概要
 *
 * 主响应已有的非空字段优先保留，缺失字段用兜底响应补齐。
 * @param {Record<string, any> | null} primary 主响应 dirinfo
 * @param {Record<string, any> | null} fallback 兜底响应 dirinfo
 * @returns {Record<string, any> | null} 合并后的 dirinfo，两者都为空时返回 null
 */
const mergeDirInfo = (primary, fallback) => {
  if (!primary) return fallback || null
  if (!fallback) return primary
  const merged = { ...fallback }
  for (const [key, value] of Object.entries(primary)) {
    if (!isEmptyValue(value)) merged[key] = value
  }
  return merged
}

/**
 * 按优先级挑选歌单封面
 *
 * 优先级：概要信息的 picurl/picurl2/headurl → 详情接口的 logo/pic/picurl
 * → 自建歌单列表的 picUrl/bigpicUrl。
 * @param {Record<string, any> | null} dirinfo 概要信息
 * @param {Record<string, any> | null} cd 详情接口的 cdlist 首项
 * @param {Record<string, any> | null} ownPlaylist 自建歌单列表里的同号歌单
 * @returns {string} 封面地址，取不到时为空串
 */
const pickPlaylistCover = (dirinfo, cd, ownPlaylist) =>
  firstText(
    dirinfo && dirinfo.picurl,
    dirinfo && dirinfo.picurl2,
    dirinfo && dirinfo.headurl,
    cd && cd.logo,
    cd && cd.pic,
    cd && cd.picurl,
    ownPlaylist && ownPlaylist.picUrl,
    ownPlaylist && ownPlaylist.bigpicUrl,
  )

module.exports = async (query = {}) => {
  const id = String(query.id ?? query.tid ?? '').trim()
  if (!id) return badRequest('id required')

  const session = readSession(query)
  const cookies =
    session && typeof session.cookies === 'string'
      ? parseCookie(session.cookies)
      : (session && session.cookies) || {}
  const uin = String(
    (session && session.uin) ||
      cookies.qm_str_musicid ||
      cookies.uin ||
      cookies.wxuin ||
      '',
  ).replace(/^o/, '')
  const authSession = session ? { ...session, uin, cookies } : null

  try {
    const data = await qmRequest(
      'music.srfDissInfo.DissInfo',
      'CgiGetDiss',
      {
        disstid: Number(id),
        dirid: Number(query.dirId ?? 0),
        tag: true,
        song_begin: Number(query.song_begin ?? 0),
        song_num: Number(query.song_num ?? 100),
        userinfo: true,
        orderlist: true,
        enc_host_uin: cookies.euin ?? '',
      },
      { session: authSession, referer: 'https://y.qq.com/' },
    )

    const cd = (data && data.cdlist && data.cdlist[0]) || {}
    let dirinfo = (data && data.dirinfo) || null
    let name = firstText(cd.dissname, dirinfo && dirinfo.title)
    let cover = pickPlaylistCover(dirinfo, cd, null)

    if (!name || !cover) {
      const fallbackDirInfo = await fetchDirInfo(id, authSession)
      dirinfo = mergeDirInfo(dirinfo, fallbackDirInfo)
      name = firstText(cd.dissname, dirinfo && dirinfo.title)
      cover = pickPlaylistCover(dirinfo, cd, null)
    }

    if (!cover) {
      const ownPlaylist = await fetchOwnPlaylist(id, authSession)
      cover = pickPlaylistCover(dirinfo, cd, ownPlaylist)
    }

    return success({
      id,
      name,
      creator: firstText(
        cd.nickname,
        dirinfo && dirinfo.creator && dirinfo.creator.nick,
        dirinfo && dirinfo.host_nick,
      ),
      cover,
      description: firstText(cd.desc, dirinfo && dirinfo.desc),
      total:
        (data && data.total_song_num) ??
        (dirinfo && dirinfo.songnum) ??
        ((data && data.songlist) || []).length,
      hasmore: (data && data.hasmore) ?? 0,
      songs: ((data && data.songlist) || []).map(normalizeSong),
    })
  } catch (err) {
    logger.error('读取歌单详情异常:', err && err.message)
    return upstreamError(`读取歌单详情失败: ${err && err.message}`)
  }
}
