/**
 * QQ 音乐歌曲歌手归一化回归测试
 *
 * 上游 `singer[]` 同时给出歌手号与歌手主键，只拼歌手名会让歌手页失去
 * 平台内唯一的定位键。这里把网络层打桩，离线校验三个歌曲出口都把
 * 歌手号与歌手主键透传到 `artists` 字段，同时不改变既有的 `artist` 字符串。
 */

const assert = require('assert')

/** 原始 fetch，每个用例结束后恢复 */
let originalFetch

/** 当前用例的桩路由表，键为 `模块/方法` */
let stubRoutes

/** 本次用例实际请求过的上游调用，按调用顺序记录 */
let calls

/**
 * 构造桩响应
 *
 * 形状与请求层的消费方式对齐：先看 `ok`，再读 `json()`。
 * @param {Record<string, any>} data 该接口的数据段
 * @returns {{ ok: boolean, status: number, json: () => Promise<Record<string, any>> }} 桩响应
 */
const buildStubResponse = (data) => ({
  ok: true,
  status: 200,
  json: async () => ({ code: 0, request: { code: 0, data } }),
})

/**
 * 注册一条桩路由
 * @param {string} module 接口模块名
 * @param {string} method 接口方法名
 * @param {Record<string, any>} data 该接口的数据段
 * @returns {void}
 */
const stubRoute = (module, method, data) => {
  stubRoutes[`${module}/${method}`] = data
}

describe('QQ 音乐歌曲歌手主键透传', () => {
  // 钩子写在本层 describe 内：根级钩子会作用于整个测试进程，
  // 同进程里另一个测试文件也在替换全局 fetch，先装的桩会被覆盖。
  beforeEach(() => {
    originalFetch = globalThis.fetch
    stubRoutes = {}
    calls = []
    globalThis.fetch = async (_url, init) => {
      const request = init && init.body ? JSON.parse(init.body).request : {}
      calls.push({
        module: (request && request.module) || '',
        method: (request && request.method) || '',
        param: (request && request.param) || {},
      })
      const key = `${(request && request.module) || ''}/${
        (request && request.method) || ''
      }`
      return buildStubResponse(stubRoutes[key] || {})
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe('QQ 音乐歌单详情：歌手主键透传', () => {
    it('歌曲条目应同时给出歌手名与歌手号、歌手主键', async () => {
      stubRoute('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        total_song_num: 1,
        hasmore: 0,
        cdlist: [{ dissname: '测试歌单' }],
        songlist: [
          {
            id: 123,
            mid: '003abc',
            name: '歌名',
            album: '专辑',
            interval: 240,
            singer: [
              { id: 19420, mid: '0005IWqX2ELhn0', name: '云力思' },
              { id: 4558, mid: '0025NhlN2yWrP4', name: '周杰伦' },
            ],
          },
        ],
      })
      stubRoute('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', {
        dirinfo: { title: '测试歌单' },
      })

      const playlistDetail = require('../platforms/qqmusic/modules/playlist_detail')
      const res = await playlistDetail({ id: '7011264340' })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.songs[0].artist, '云力思 / 周杰伦')
      assert.deepStrictEqual(res.body.songs[0].artists, [
        { id: '19420', mid: '0005IWqX2ELhn0', name: '云力思' },
        { id: '4558', mid: '0025NhlN2yWrP4', name: '周杰伦' },
      ])
    })
  })

  describe('QQ 音乐「我喜欢的音乐」：歌手主键透传', () => {
    it('歌曲条目应同时给出歌手名与歌手号、歌手主键', async () => {
      stubRoute('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', {
        v_playlist: [{ tid: 777, dirId: 201 }],
      })
      stubRoute('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        total_song_num: 1,
        hasmore: 0,
        songlist: [
          {
            id: 456,
            mid: '004def',
            name: '另一首',
            album: '专辑',
            interval: 200,
            singer: [{ id: 19420, mid: '0005IWqX2ELhn0', name: '云力思' }],
          },
        ],
      })

      const likedSongs = require('../platforms/qqmusic/modules/user_liked_songs')
      const res = await likedSongs({
        cookie: 'qm_keyst=test_key; qm_str_musicid=12345',
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.tid, 777)
      assert.strictEqual(res.body.songs[0].artist, '云力思')
      assert.deepStrictEqual(res.body.songs[0].artists, [
        { id: '19420', mid: '0005IWqX2ELhn0', name: '云力思' },
      ])
    })
  })

  describe('QQ 音乐歌曲详情：歌手主键透传', () => {
    it('歌曲条目应同时给出歌手名与歌手号、歌手主键', async () => {
      stubRoute('music.pf_song_detail_svr', 'get_song_detail_yqq', {
        track_info: {
          id: 123,
          mid: '003abc',
          name: '歌名',
          singer: [{ id: 19420, mid: '0005IWqX2ELhn0', name: '云力思' }],
          album: { name: '专辑' },
          interval: 240,
        },
      })

      const songDetail = require('../platforms/qqmusic/modules/song_detail')
      const res = await songDetail({ mid: '003abc' })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.artist, '云力思')
      assert.deepStrictEqual(res.body.artists, [
        { id: '19420', mid: '0005IWqX2ELhn0', name: '云力思' },
      ])
      assert.deepStrictEqual(calls, [
        {
          module: 'music.pf_song_detail_svr',
          method: 'get_song_detail_yqq',
          param: { song_type: 0, song_mid: '003abc' },
        },
      ])
    })
  })
})
