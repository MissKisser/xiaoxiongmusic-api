/**
 * QQ 音乐歌手详情：空数据与上游故障的区分
 *
 * 上游对无效 mid 静默返回空列表且业务码为 0，
 * 因此这里把全局 fetch 打桩，验证模块能自己识别这种情况，
 * 同时保证真实的上游故障不会被误判成「歌手不存在」。
 */

const assert = require('assert')

const artist = require('../platforms/qqmusic/modules/artist')

/** 歌曲接口路由键 */
const SONG_ROUTE = 'musichall.song_list_server#GetSingerSongList'

/** 专辑接口路由键 */
const ALBUM_ROUTE = 'music.web_singer_info_svr#get_singer_album'

/** 合法歌手 mid */
const VALID_MID = '0005IWqX2ELhn0'

/**
 * 构造业务成功的上游响应
 * @param {Record<string, any>} data 业务数据段
 * @returns {Record<string, any>} 假 fetch 的响应对象
 */
const okResponse = (data) => ({
  ok: true,
  json: async () => ({ code: 0, request: { code: 0, data } }),
})

/**
 * 构造业务失败的上游响应
 * @param {number} code 内层业务码
 * @returns {Record<string, any>} 假 fetch 的响应对象
 */
const errorResponse = (code) => ({
  ok: true,
  json: async () => ({ code: 0, request: { code, data: {} } }),
})

/**
 * 构造歌曲接口的业务数据
 * @returns {Record<string, any>} 歌曲列表数据
 */
const buildSongData = () => ({
  totalNum: 1,
  singerMid: VALID_MID,
  songList: [
    {
      songInfo: {
        id: 123,
        mid: '003abc',
        title: '歌名',
        interval: 240,
        singer: [{ id: 19420, mid: VALID_MID, name: '云力思' }],
        album: { name: '专辑', mid: '001alb' },
      },
    },
  ],
})

/**
 * 构造专辑接口的业务数据
 * @returns {Record<string, any>} 专辑列表数据
 */
const buildAlbumData = () => ({
  total: 1,
  singer_mid: VALID_MID,
  singer_name: '云力思',
  list: [
    {
      album_mid: '001alb',
      album_name: '专辑',
      singer_name: '云力思',
      pub_time: '2020-01-01',
      latest_song: { song_count: 1 },
    },
  ],
})

/** 原始 fetch，测试结束后还原 */
let originalFetch

/** 路由表：`模块#方法` → 响应构造函数 */
let routes

/** 本次用例实际请求过的路由，按调用顺序记录 */
let calls

describe('QQ 音乐歌手详情的空数据处理', () => {
  // 钩子写在本层 describe 内：根级钩子会作用于整个测试进程，
  // 同进程里另一个测试文件也在替换全局 fetch，先装的桩会被覆盖。
  beforeEach(() => {
    originalFetch = globalThis.fetch
    routes = {}
    calls = []
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body)
      const key = `${body.request.module}#${body.request.method}`
      calls.push(key)
      const route = routes[key]
      return route ? route() : { ok: true, json: async () => ({}) }
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('合法 mid 正常返回歌手资料、歌曲与专辑', async () => {
    routes[SONG_ROUTE] = () => okResponse(buildSongData())
    routes[ALBUM_ROUTE] = () => okResponse(buildAlbumData())

    const res = await artist({ mid: VALID_MID })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.artist.name, '云力思')
    assert.strictEqual(res.body.artist.mid, VALID_MID)
    assert.strictEqual(res.body.songs.length, 1)
    assert.strictEqual(res.body.albums.length, 1)
  })

  it('无效 mid 且只取单曲分区时明确报错', async () => {
    routes[SONG_ROUTE] = () => okResponse({ totalNum: 0, songList: [] })

    const res = await artist({ mid: '4558', section: 'songs' })

    assert.strictEqual(res.status, 502)
    assert.strictEqual(res.body.code, 502)
    assert.ok(res.body.message.includes('歌手不存在或 mid 无效'))
    assert.deepStrictEqual(calls, [SONG_ROUTE])
  })

  it('无效 mid 且歌曲与专辑接口都成功但都为空时明确报错', async () => {
    routes[SONG_ROUTE] = () => okResponse({ totalNum: 0, songList: [] })
    routes[ALBUM_ROUTE] = () => okResponse({ total: 0, list: [] })

    const res = await artist({ mid: '4558' })

    assert.strictEqual(res.status, 502)
    assert.strictEqual(res.body.code, 502)
    assert.ok(res.body.message.includes('歌手不存在或 mid 无效'))
    assert.deepStrictEqual(calls.sort(), [ALBUM_ROUTE, SONG_ROUTE].sort())
  })

  it('真实上游故障不被误报为歌手不存在', async () => {
    routes[SONG_ROUTE] = () => errorResponse(500)

    const res = await artist({ mid: VALID_MID, section: 'songs' })

    assert.strictEqual(res.status, 502)
    assert.ok(!res.body.message.includes('歌手不存在'))
    assert.ok(res.body.message.startsWith('读取歌手失败'))
  })
})
