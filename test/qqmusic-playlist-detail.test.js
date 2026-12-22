/**
 * QQ 音乐歌单详情离线回归测试
 *
 * 主请求 CgiGetDiss 的响应已包含歌单概要 dirinfo，这里把网络层打桩，
 * 离线校验优先复用主响应字段、仅在缺失时触发兜底查询，并确认主请求不携带 uin。
 */

const assert = require('assert')

/** 测试用登录 cookie */
const TEST_COOKIE = 'qm_keyst=test_key; qm_str_musicid=12345'

/** 原始 fetch，每个用例结束后恢复 */
let originalFetch

/** 当前用例的桩路由表，键为 `模块/方法`，值为数据段或按参数生成数据段的函数 */
let stubRoutes

/** 当前用例需要返回业务失败的上游路由，键为 `模块/方法`，值为内层业务码 */
let failingRoutes

/** 本次用例实际请求过的上游调用，按调用顺序记录 */
let calls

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
 * 构造业务失败的桩响应
 * @param {number} code 内层业务码
 * @returns {{ ok: boolean, status: number, json: () => Promise<Record<string, any>> }} 桩响应
 */
const buildErrorResponse = (code) => ({
  ok: true,
  status: 200,
  json: async () => ({ code: 0, request: { code, data: {} } }),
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

/**
 * 注册一条业务失败的桩路由
 * @param {string} module 接口模块名
 * @param {string} method 接口方法名
 * @param {number} [code] 内层业务码
 * @returns {void}
 */
const stubFailure = (module, method, code = 500) => {
  failingRoutes[`${module}/${method}`] = code
}

describe('QQ 音乐歌单详情', () => {
  // 钩子写在本层 describe 内：根级钩子会作用于整个测试进程，
  // 同进程里另一个测试文件也在替换全局 fetch，先装的桩会被覆盖。
  beforeEach(() => {
    originalFetch = globalThis.fetch
    stubRoutes = {}
    failingRoutes = {}
    calls = []
    globalThis.fetch = async (_url, init) => {
      const request = init && init.body ? JSON.parse(init.body).request : {}
      const module = (request && request.module) || ''
      const method = (request && request.method) || ''
      const param = (request && request.param) || {}
      calls.push({ module, method, param })
      const key = `${module}/${method}`
      if (Object.prototype.hasOwnProperty.call(failingRoutes, key)) {
        return buildErrorResponse(failingRoutes[key])
      }
      const route = stubRoutes[key]
      const data = typeof route === 'function' ? route(param) : route
      return buildStubResponse(data || {})
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe('主响应 dirinfo 完整时', () => {
    it('只发起主请求并返回主响应中的标题与封面', async () => {
      stubRoute('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        total_song_num: 1,
        hasmore: 0,
        dirinfo: {
          title: '主响应歌单',
          picurl: 'https://img.example/main-cover.jpg',
          desc: '主响应简介',
          host_nick: '主响应创建者',
          songnum: 1,
        },
        songlist: [
          {
            id: 123,
            mid: '003abc',
            name: '歌名',
            album: '专辑',
            interval: 240,
            singer: [{ id: 4558, mid: '0025NhlN2yWrP4', name: '周杰伦' }],
          },
        ],
      })

      const playlistDetail = require('../platforms/qqmusic/modules/playlist_detail')
      const res = await playlistDetail({
        id: '7011264340',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(res.cookie, [])
      assert.strictEqual(res.body.name, '主响应歌单')
      assert.strictEqual(res.body.cover, 'https://img.example/main-cover.jpg')
      assert.strictEqual(res.body.description, '主响应简介')
      assert.strictEqual(res.body.creator, '主响应创建者')
      assert.strictEqual(res.body.total, 1)
      assert.strictEqual(res.body.songs.length, 1)
      assert.deepStrictEqual(
        calls.map((call) => `${call.module}/${call.method}`),
        ['music.srfDissInfo.DissInfo/CgiGetDiss'],
      )
      assert.strictEqual('uin' in calls[0].param, false)
    })
  })

  describe('主响应缺少必要字段时', () => {
    it('调用概要接口兜底补齐标题与封面', async () => {
      stubRoute('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        total_song_num: 1,
        hasmore: 0,
        dirinfo: { picurl: '', title: '' },
        songlist: [{ id: 123, mid: '003abc', name: '歌名', singer: [] }],
      })
      stubRoute('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', {
        dirinfo: {
          title: '兜底歌单',
          picurl: 'https://img.example/fallback-cover.jpg',
          desc: '兜底简介',
          creator: { nick: '兜底创建者' },
        },
      })

      const playlistDetail = require('../platforms/qqmusic/modules/playlist_detail')
      const res = await playlistDetail({
        id: '7011264340',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.name, '兜底歌单')
      assert.strictEqual(
        res.body.cover,
        'https://img.example/fallback-cover.jpg',
      )
      assert.strictEqual(res.body.description, '兜底简介')
      assert.strictEqual(res.body.creator, '兜底创建者')
      assert.deepStrictEqual(
        calls.map((call) => `${call.module}/${call.method}`),
        [
          'music.srfDissInfo.DissInfo/CgiGetDiss',
          'music.srfDissInfo.aiDissInfo/uniform_get_Dissinfo',
        ],
      )
      assert.strictEqual('uin' in calls[0].param, false)
    })

    it('概要兜底仍缺封面时再查自建歌单列表补齐并保留主响应标题', async () => {
      stubRoute('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        total_song_num: 0,
        hasmore: 0,
        dirinfo: { title: '主响应标题' },
        songlist: [],
      })
      stubRoute('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', {
        dirinfo: { title: '兜底标题', picurl: '', desc: '兜底简介' },
      })
      stubRoute('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', {
        v_playlist: [
          {
            tid: 7011264340,
            picUrl: 'https://img.example/own-cover.jpg',
          },
        ],
      })

      const playlistDetail = require('../platforms/qqmusic/modules/playlist_detail')
      const res = await playlistDetail({
        id: '7011264340',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.name, '主响应标题')
      assert.strictEqual(res.body.cover, 'https://img.example/own-cover.jpg')
      assert.strictEqual(res.body.description, '兜底简介')
      assert.deepStrictEqual(
        calls.map((call) => `${call.module}/${call.method}`),
        [
          'music.srfDissInfo.DissInfo/CgiGetDiss',
          'music.srfDissInfo.aiDissInfo/uniform_get_Dissinfo',
          'music.musicasset.PlaylistBaseRead/GetPlaylistByUin',
        ],
      )
    })

    it('兜底查询失败时降级为空字段且仍返回歌曲列表', async () => {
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
      stubFailure('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo')
      stubFailure('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin')

      const playlistDetail = require('../platforms/qqmusic/modules/playlist_detail')
      const res = await playlistDetail({
        id: '7011264340',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.name, '')
      assert.strictEqual(res.body.creator, '')
      assert.strictEqual(res.body.cover, '')
      assert.strictEqual(res.body.description, '')
      assert.strictEqual(res.body.total, 1)
      assert.strictEqual(res.body.songs.length, 1)
      assert.strictEqual(res.body.songs[0].id, 456)
      assert.strictEqual(res.body.songs[0].artist, '云力思')
      assert.deepStrictEqual(
        calls.map((call) => `${call.module}/${call.method}`),
        [
          'music.srfDissInfo.DissInfo/CgiGetDiss',
          'music.srfDissInfo.aiDissInfo/uniform_get_Dissinfo',
          'music.musicasset.PlaylistBaseRead/GetPlaylistByUin',
        ],
      )
    })
  })
})
