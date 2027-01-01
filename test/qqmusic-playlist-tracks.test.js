/**
 * QQ 音乐歌单写操作离线回归测试
 *
 * 覆盖红心写入后的红心状态读回（SongFavRead/IsSongFanById）
 * 与普通歌单写路径的读回校验。
 */

const assert = require('assert')

/** 原始 fetch，每个用例结束后恢复 */
let originalFetch

/** 当前用例的桩路由表，键为 `模块/方法`，值为数据段或按参数生成数据段的函数 */
let stubRoutes

/** 本次用例实际请求过的上游调用，按调用顺序记录 */
let calls

/** 测试用登录 cookie */
const TEST_COOKIE = 'qm_keyst=test_key; qm_str_musicid=12345'

/**
 * 构造业务成功的桩响应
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
 * @param {any} data 该接口的数据段或按参数生成数据段的函数
 * @returns {void}
 */
const stubRoute = (module, method, data) => {
  stubRoutes[`${module}/${method}`] = data
}

describe('QQ 音乐歌单写操作', () => {
  // 钩子写在本层 describe 内：根级钩子会作用于整个测试进程，
  // 同进程里另一个测试文件也在替换全局 fetch，先装的桩会被覆盖。
  beforeEach(() => {
    originalFetch = globalThis.fetch
    stubRoutes = {}
    calls = []
    globalThis.fetch = async (_url, init) => {
      const request = init && init.body ? JSON.parse(init.body).request : {}
      const module = (request && request.module) || ''
      const method = (request && request.method) || ''
      const param = (request && request.param) || {}
      calls.push({ module, method, param })
      const route = stubRoutes[`${module}/${method}`]
      const data = typeof route === 'function' ? route(param) : route
      return buildStubResponse(data || {})
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe('红心写入读回', () => {
    it('加红心后请求 SongFavRead/IsSongFanById 读回状态', async () => {
      stubRoute('music.musicasset.PlaylistDetailWrite', 'AddSonglist', {
        retCode: 0,
        result: { dirId: 201, tid: 0 },
      })
      stubRoute('music.musicasset.SongFavRead', 'IsSongFanById', {
        m_fan: { 123: true },
      })

      const playlistTracks = require('../platforms/qqmusic/modules/playlist_tracks')
      const res = await playlistTracks({
        cookie: TEST_COOKIE,
        like: true,
        op: 'add',
        songs: [{ id: 123 }],
      })

      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(calls, [
        {
          module: 'music.musicasset.PlaylistDetailWrite',
          method: 'AddSonglist',
          param: { dirId: 201, v_songInfo: [{ songId: 123, songType: 0 }] },
        },
        {
          module: 'music.musicasset.SongFavRead',
          method: 'IsSongFanById',
          param: { v_songId: [123] },
        },
      ])
      assert.deepStrictEqual(res.body, {
        changed: true,
        op: 'add',
        dirId: 201,
        tid: null,
        songs: [123],
        verified: true,
      })
    })

    it('取消收藏收到字符串 false 时确认成功，缺失时保持失败', async () => {
      stubRoute('music.musicasset.PlaylistDetailWrite', 'DelSonglist', {
        retCode: 0,
        result: { dirId: 201, tid: 0 },
      })
      const playlistTracks = require('../platforms/qqmusic/modules/playlist_tracks')
      const query = {
        cookie: TEST_COOKIE,
        like: true,
        op: 'del',
        songs: [{ id: 123 }],
      }
      stubRoute('music.musicasset.SongFavRead', 'IsSongFanById', {
        m_fan: { 123: 'false' },
      })
      assert.strictEqual((await playlistTracks(query)).status, 200)
      stubRoute('music.musicasset.SongFavRead', 'IsSongFanById', { m_fan: {} })
      assert.strictEqual((await playlistTracks(query)).status, 502)
    })

    it('取消红心后读回状态为 false 才判定成功', async () => {
      stubRoute('music.musicasset.PlaylistDetailWrite', 'DelSonglist', {
        retCode: 0,
        result: { dirId: 201, tid: 0 },
      })
      stubRoute('music.musicasset.SongFavRead', 'IsSongFanById', {
        m_fan: { 456: false },
      })

      const playlistTracks = require('../platforms/qqmusic/modules/playlist_tracks')
      const res = await playlistTracks({
        cookie: TEST_COOKIE,
        like: true,
        op: 'del',
        songs: [{ id: 456 }],
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.verified, true)
      assert.strictEqual(res.body.tid, null)
      assert.deepStrictEqual(calls[1], {
        module: 'music.musicasset.SongFavRead',
        method: 'IsSongFanById',
        param: { v_songId: [456] },
      })
    })

    it('红心读回与预期不符时返回 502', async () => {
      stubRoute('music.musicasset.PlaylistDetailWrite', 'AddSonglist', {
        retCode: 0,
        result: { dirId: 201, tid: 0 },
      })
      stubRoute('music.musicasset.SongFavRead', 'IsSongFanById', {
        m_fan: { 123: false, 456: true },
      })

      const playlistTracks = require('../platforms/qqmusic/modules/playlist_tracks')
      const res = await playlistTracks({
        cookie: TEST_COOKIE,
        like: true,
        op: 'add',
        songs: [{ id: 123 }, { id: 456 }],
      })

      assert.strictEqual(res.status, 502)
      assert.strictEqual(res.body.code, 502)
      assert.ok(
        res.body.message.includes('红心状态读回校验失败：1 首与预期不符'),
      )
    })
  })

  describe('普通歌单写路径', () => {
    it('加歌仍按歌单读回确认并保留原返回结构', async () => {
      stubRoute('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', {
        v_playlist: [{ tid: 777, dirId: 12, dirType: 0 }],
      })
      stubRoute('music.musicasset.PlaylistDetailWrite', 'AddSonglist', {
        retCode: 0,
        result: { dirId: 12, tid: 777 },
      })
      stubRoute('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        total_song_num: 1,
        songlist: [{ id: 123 }],
      })

      const playlistTracks = require('../platforms/qqmusic/modules/playlist_tracks')
      const res = await playlistTracks({
        cookie: TEST_COOKIE,
        tid: 777,
        op: 'add',
        songs: [{ id: 123 }],
      })

      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(res.body, {
        changed: true,
        op: 'add',
        dirId: 12,
        tid: 777,
        songs: [123],
        verified: true,
      })
      assert.deepStrictEqual(
        calls.map((call) => `${call.module}/${call.method}`),
        [
          'music.musicasset.PlaylistBaseRead/GetPlaylistByUin',
          'music.musicasset.PlaylistDetailWrite/AddSonglist',
          'music.srfDissInfo.DissInfo/CgiGetDiss',
        ],
      )
      assert.deepStrictEqual(calls[1].param, {
        dirId: 12,
        v_songInfo: [{ songId: 123, songType: 0 }],
      })
    })
  })
})
