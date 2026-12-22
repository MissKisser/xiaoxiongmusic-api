/**
 * QQ 音乐首页推荐模块离线回归测试
 *
 * 用全局 fetch 桩校验四个首页模块请求的上游端点、参数与返回字段归一化，
 * 同时覆盖上游失败时的错误返回形状。
 */

const assert = require('assert')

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

describe('QQ 音乐首页推荐模块', () => {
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

  describe('home_recommend', () => {
    it('请求 playlist.HotRecommendServer/get_hot_recommend 并归一化条目', async () => {
      stubRoute('playlist.HotRecommendServer', 'get_hot_recommend', {
        v_hot: [
          {
            content_id: 7011264340,
            title: '<em>精选</em>歌单',
            cover: 'https://img.example/cover.jpg',
            listen_num: '12345',
            username: '<em>编辑</em>推荐',
          },
          { content_id: '', title: '缺少歌单号' },
        ],
      })

      const homeRecommend = require('../platforms/qqmusic/modules/home_recommend')
      const res = await homeRecommend({})

      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(calls, [
        {
          module: 'playlist.HotRecommendServer',
          method: 'get_hot_recommend',
          param: { async: 1, cmd: 2 },
        },
      ])
      assert.deepStrictEqual(res.body, {
        code: 200,
        total: 2,
        list: [
          {
            id: '7011264340',
            name: '精选歌单',
            cover: 'https://img.example/cover.jpg',
            playCount: 12345,
            creatorName: '编辑推荐',
          },
        ],
      })
    })

    it('limit 按条数裁剪并为缺失字段填充默认值', async () => {
      stubRoute('playlist.HotRecommendServer', 'get_hot_recommend', {
        v_hot: [{ content_id: 1 }, { content_id: 2 }, { content_id: 3 }],
      })

      const homeRecommend = require('../platforms/qqmusic/modules/home_recommend')
      const res = await homeRecommend({ limit: 2 })

      assert.strictEqual(res.body.list.length, 2)
      assert.deepStrictEqual(res.body.list[0], {
        id: '1',
        name: '',
        cover: '',
        playCount: 0,
        creatorName: '',
      })
    })

    it('上游失败时返回 502 错误形状', async () => {
      stubFailure('playlist.HotRecommendServer', 'get_hot_recommend')

      const homeRecommend = require('../platforms/qqmusic/modules/home_recommend')
      const res = await homeRecommend({})

      assert.strictEqual(res.status, 502)
      assert.strictEqual(res.body.code, 502)
      assert.ok(res.body.message.startsWith('QQ 音乐为你推荐获取失败'))
    })
  })

  describe('home_square', () => {
    it('请求 playlist.PlayListPlazaServer/get_playlist_by_category 并归一化条目', async () => {
      stubRoute('playlist.PlayListPlazaServer', 'get_playlist_by_category', {
        total: 100,
        v_playlist: [
          {
            tid: 987654,
            title: '<em>官方</em>精选',
            cover_url_big: 'https://img.example/square.jpg',
            access_num: '888',
            creator_info: { nick: '<em>小编</em>' },
            create_time: 1700000000,
          },
          { tid: null, title: '缺少歌单号' },
        ],
      })

      const homeSquare = require('../platforms/qqmusic/modules/home_square')
      const res = await homeSquare({ category: 59, page: 2, limit: 10 })

      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(calls, [
        {
          module: 'playlist.PlayListPlazaServer',
          method: 'get_playlist_by_category',
          param: { id: 59, curPage: 2, size: 10, order: 5, titleid: 59 },
        },
      ])
      assert.deepStrictEqual(res.body, {
        code: 200,
        total: 100,
        category: 59,
        page: 2,
        list: [
          {
            id: '987654',
            name: '官方精选',
            cover: 'https://img.example/square.jpg',
            playCount: 888,
            creatorName: '小编',
            createTime: 1700000000,
          },
        ],
      })
    })

    it('缺省参数回落到官方歌单分类与第一页', async () => {
      stubRoute('playlist.PlayListPlazaServer', 'get_playlist_by_category', {
        v_playlist: [],
      })

      const homeSquare = require('../platforms/qqmusic/modules/home_square')
      const res = await homeSquare({})

      assert.deepStrictEqual(calls[0].param, {
        id: 3317,
        curPage: 1,
        size: 24,
        order: 5,
        titleid: 3317,
      })
      assert.strictEqual(res.body.category, 3317)
      assert.strictEqual(res.body.page, 1)
      assert.strictEqual(res.body.total, 0)
    })
  })

  describe('home_singer', () => {
    it('请求 Music.SingerListServer/get_singer_list 并归一化条目', async () => {
      stubRoute('Music.SingerListServer', 'get_singer_list', {
        total: 80,
        singerlist: [
          {
            singer_id: 4558,
            singer_mid: '0025NhlN2yWrP4',
            singer_name: '<em>周杰伦</em>',
            singer_pic: 'https://img.example/singer.jpg',
          },
          { singer_id: 1, singer_mid: '', singer_name: '缺少主键' },
        ],
      })

      const homeSinger = require('../platforms/qqmusic/modules/home_singer')
      const res = await homeSinger({ limit: 5 })

      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(calls, [
        {
          module: 'Music.SingerListServer',
          method: 'get_singer_list',
          param: {
            area: -100,
            sex: -100,
            genre: -100,
            index: -100,
            sin: 0,
            num: 80,
          },
        },
      ])
      assert.deepStrictEqual(res.body, {
        code: 200,
        total: 80,
        list: [
          {
            id: '4558',
            mid: '0025NhlN2yWrP4',
            name: '周杰伦',
            cover: 'https://img.example/singer.jpg',
          },
        ],
      })
    })
  })

  describe('home_album', () => {
    it('请求 newalbum.NewAlbumServer/get_new_album_info 并回查曲目数', async () => {
      stubRoute('newalbum.NewAlbumServer', 'get_new_album_info', {
        total: 3,
        albums: [
          {
            id: 1001,
            mid: '002albumA',
            name: '<em>新碟</em>甲',
            singers: [{ name: '歌手A' }, { name: '<em>歌手B</em>' }],
            release_time: '2026-12-01',
          },
          {
            id: 1002,
            mid: '002albumB',
            name: '新碟乙',
            singers: [],
            release_time: '2026-12-02',
          },
          { id: 1003, mid: '', name: '缺少主键' },
        ],
      })
      stubRoute(
        'music.musichallAlbum.AlbumSongList',
        'GetAlbumSongList',
        (param) => ({ totalNum: param.albumMid === '002albumA' ? 8 : 0 }),
      )

      const homeAlbum = require('../platforms/qqmusic/modules/home_album')
      const res = await homeAlbum({ limit: 2, area: 2 })

      assert.strictEqual(res.status, 200)
      assert.deepStrictEqual(calls[0], {
        module: 'newalbum.NewAlbumServer',
        method: 'get_new_album_info',
        param: { area: 2, sin: 0, num: 2 },
      })
      const countCalls = calls.slice(1)
      assert.strictEqual(countCalls.length, 2)
      countCalls.forEach((call) => {
        assert.strictEqual(call.module, 'music.musichallAlbum.AlbumSongList')
        assert.strictEqual(call.method, 'GetAlbumSongList')
        assert.deepStrictEqual(Object.keys(call.param).sort(), [
          'albumID',
          'albumMid',
          'begin',
          'num',
          'order',
        ])
        assert.strictEqual(call.param.albumID, 0)
        assert.strictEqual(call.param.begin, 0)
        assert.strictEqual(call.param.num, 1)
        assert.strictEqual(call.param.order, 2)
      })
      assert.deepStrictEqual(
        countCalls.map((call) => call.param.albumMid).sort(),
        ['002albumA', '002albumB'],
      )
      assert.deepStrictEqual(res.body, {
        code: 200,
        total: 3,
        list: [
          {
            id: '1001',
            mid: '002albumA',
            name: '新碟甲',
            artist: '歌手A / 歌手B',
            releaseTime: '2026-12-01',
            trackCount: 8,
          },
          {
            id: '1002',
            mid: '002albumB',
            name: '新碟乙',
            artist: '',
            releaseTime: '2026-12-02',
            trackCount: 0,
          },
        ],
      })
    })

    it('曲目数回查失败时按 0 返回且不影响列表', async () => {
      stubRoute('newalbum.NewAlbumServer', 'get_new_album_info', {
        albums: [
          {
            id: 2001,
            mid: '002albumC',
            name: '新碟丙',
            singers: [{ name: '歌手C' }],
            release_time: '2026-12-03',
          },
        ],
      })
      stubFailure('music.musichallAlbum.AlbumSongList', 'GetAlbumSongList')

      const homeAlbum = require('../platforms/qqmusic/modules/home_album')
      const res = await homeAlbum({})

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.total, 1)
      assert.strictEqual(res.body.list.length, 1)
      assert.strictEqual(res.body.list[0].trackCount, 0)
    })
  })
})
