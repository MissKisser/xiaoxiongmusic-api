/**
 * 酷狗备份模块对等性离线测试
 *
 * 用全局 fetch 桩校验新增的酷狗模块（热搜、新碟上架、场景电台）与
 * 对齐生产端的账号资料接口：上游 URL、HTTP 方法、关键参数与归一化结构。
 */

const assert = require('assert')

/** 原始 fetch，每个用例结束后恢复 */
let originalFetch

/** 当前用例捕获到的请求列表 */
let requests

/** 当前用例的响应处理器 */
let handler

/**
 * 构造桩响应
 * @param {Record<string, any>} body 响应体
 * @param {number} [status] HTTP 状态码
 * @returns {{ ok: boolean, status: number, text: () => Promise<string> }} 桩响应
 */
const buildStubResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
})

/**
 * 解析请求地址
 * @param {string} url 请求地址
 * @returns {URL} 解析后的 URL 对象
 */
const parseUrl = (url) => new URL(url)

describe('酷狗备份模块对等性', () => {
  // 钩子写在本层 describe 内：根级钩子会作用于整个测试进程，
  // 同进程里其他测试文件也在替换全局 fetch，先装的桩会被覆盖。
  beforeEach(() => {
    originalFetch = globalThis.fetch
    requests = []
    handler = () => buildStubResponse({})
    globalThis.fetch = async (url, init = {}) => {
      const record = {
        url: String(url),
        method: init.method || 'GET',
        headers: init.headers || {},
        body: init.body,
      }
      requests.push(record)
      return handler(record)
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe('hot_search 热搜榜', () => {
    it('主通道使用 GET 请求网关热搜榜并归一化关键词', async () => {
      handler = () =>
        buildStubResponse({
          data: {
            list: [
              {
                name: '热搜榜',
                keywords: [
                  { keyword: ' 周杰伦 ', reason: '周杰伦' },
                  { keyword: '   ' },
                  { keyword: '林俊杰' },
                ],
              },
              {
                name: '飙升榜',
                keywords: [{ keyword: '晴天' }],
              },
            ],
          },
        })

      const hotSearch = require('../platforms/kugou/modules/hot_search')
      const res = await hotSearch({ limit: 10 })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.code, 200)
      assert.strictEqual(res.body.total, 2)
      assert.deepStrictEqual(res.body.list, [
        { rank: 1, keyword: '周杰伦', description: '' },
        { rank: 2, keyword: '林俊杰', description: '' },
      ])

      assert.strictEqual(requests.length, 1)
      const url = parseUrl(requests[0].url)
      assert.strictEqual(
        `${url.origin}${url.pathname}`,
        'https://gateway.kugou.com/api/v3/search/hot_tab',
      )
      assert.strictEqual(requests[0].method, 'GET')
      assert.strictEqual(requests[0].body, undefined)
      assert.strictEqual(url.searchParams.get('navid'), '1')
      assert.strictEqual(url.searchParams.get('plat'), '2')
      assert.strictEqual(requests[0].headers['x-router'], 'msearch.kugou.com')
    })

    it('可按 tab 名取指定榜单并截断到 limit', async () => {
      handler = () =>
        buildStubResponse({
          data: {
            list: [
              { name: '热搜榜', keywords: [{ keyword: 'A' }] },
              {
                name: '飙升榜',
                keywords: [{ keyword: 'B' }, { keyword: 'C' }],
              },
            ],
          },
        })

      const hotSearch = require('../platforms/kugou/modules/hot_search')
      const res = await hotSearch({ tab: '飙升榜', limit: 1 })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.total, 1)
      assert.deepStrictEqual(res.body.list, [
        { rank: 1, keyword: 'B', description: '' },
      ])
    })

    it('主通道失败时降级到兜底热搜列表', async () => {
      handler = (req) => {
        if (req.url.includes('gateway.kugou.com')) {
          return buildStubResponse({ error_code: 500 }, 500)
        }
        return buildStubResponse({
          data: { info: [{ keyword: '稻香' }, { keyword: '夜曲' }] },
        })
      }

      const hotSearch = require('../platforms/kugou/modules/hot_search')
      const res = await hotSearch({ limit: 20 })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.code, 200)
      assert.strictEqual(res.body.total, 2)
      assert.deepStrictEqual(res.body.list, [
        { rank: 1, keyword: '稻香', description: '' },
        { rank: 2, keyword: '夜曲', description: '' },
      ])

      assert.strictEqual(requests.length, 2)
      const fallback = requests[1]
      assert.strictEqual(
        fallback.url,
        'https://mobileservice.kugou.com/api/v5/search/hot/list',
      )
      assert.strictEqual(fallback.method, 'GET')
      assert.strictEqual(fallback.body, undefined)
    })
  })

  describe('home_album 新碟上架', () => {
    it('按页请求新碟列表并回查曲目数', async () => {
      handler = (req) => {
        if (
          req.url.startsWith('http://mobilecdn.kugou.com/api/v3/album/list')
        ) {
          return buildStubResponse({
            data: {
              total: 1500,
              info: [
                {
                  albumid: 111,
                  albumname: '专辑&amp;一',
                  singername: '歌手A',
                  publishtime: '2026-12-01',
                  imgurl: 'http://imge.kugou.com/stdmusic/{size}/cover.jpg',
                },
                {
                  albumid: '',
                  albumname: '无号专辑',
                  singername: '歌手B',
                },
              ],
            },
          })
        }
        if (
          req.url.startsWith('http://mobilecdn.kugou.com/api/v3/album/song')
        ) {
          return buildStubResponse({ data: { total: 12 } })
        }
        return buildStubResponse({}, 404)
      }

      const homeAlbum = require('../platforms/kugou/modules/home_album')
      const res = await homeAlbum({ page: 2, limit: 5 })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.code, 200)
      assert.strictEqual(res.body.total, 1500)
      assert.strictEqual(res.body.page, 2)
      assert.deepStrictEqual(res.body.list, [
        {
          id: '111',
          name: '专辑&一',
          artist: '歌手A',
          publishTime: '2026-12-01',
          cover: 'https://imge.kugou.com/stdmusic/300/cover.jpg',
          trackCount: 12,
        },
      ])

      assert.strictEqual(requests.length, 2)
      const listReq = requests[0]
      assert.strictEqual(
        listReq.url,
        'http://mobilecdn.kugou.com/api/v3/album/list?page=2&pagesize=5&format=json',
      )
      assert.strictEqual(listReq.method, 'GET')

      const songReq = requests[1]
      assert.strictEqual(
        songReq.url,
        'http://mobilecdn.kugou.com/api/v3/album/song?albumid=111&page=1&pagesize=1&format=json',
      )
      assert.strictEqual(songReq.method, 'GET')
    })

    it('曲目数回查失败时记为 0 且不影响列表返回', async () => {
      handler = (req) => {
        if (req.url.includes('/album/list')) {
          return buildStubResponse({
            data: {
              total: 1,
              info: [
                {
                  albumid: 222,
                  albumname: '专辑二',
                  singername: '歌手C',
                  publishtime: 1700000000,
                  imgurl: 'http://imge.kugou.com/{size}.jpg',
                },
              ],
            },
          })
        }
        return buildStubResponse({}, 500)
      }

      const homeAlbum = require('../platforms/kugou/modules/home_album')
      const res = await homeAlbum({})

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.page, 1)
      assert.strictEqual(res.body.list[0].trackCount, 0)
      assert.strictEqual(res.body.list[0].publishTime, '1700000000')
      assert.strictEqual(
        res.body.list[0].cover,
        'https://imge.kugou.com/300.jpg',
      )
    })
  })

  describe('home_theme 场景电台主题卡', () => {
    it('使用 POST 请求主题推荐并输出去重后的主题卡列表', async () => {
      handler = () =>
        buildStubResponse({
          data: {
            all_theme_detail_list: [
              {
                id: 1002,
                title: '主题&amp;A',
                tag: '标签A',
                sub_title: '副标题A',
                pic: 'http://imge.kugou.com/{size}/a.jpg',
              },
              {
                theme_detail: {
                  id: 1003,
                  title: '主题B',
                  tag: '标签B',
                  sub_title: '副标题B',
                  card_pic: 'http://imge.kugou.com/{size}/b.jpg',
                },
              },
            ],
            theme_list: [
              {
                theme_detail: { id: 1002, title: '重复主题' },
                song_list: [{ hash: 'x' }],
              },
              {
                theme_detail: {
                  id: 1997,
                  title: '主题C',
                  tag: '',
                  sub_title: '',
                  pic: 'https://imge.kugou.com/{size}/c.jpg',
                },
              },
            ],
          },
        })

      const homeTheme = require('../platforms/kugou/modules/home_theme')
      const res = await homeTheme({ limit: 2 })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.code, 200)
      assert.strictEqual(res.body.total, 3)
      assert.deepStrictEqual(res.body.list, [
        {
          id: '1002',
          title: '主题&A',
          tag: '标签A',
          subTitle: '副标题A',
          cover: 'https://imge.kugou.com/300/a.jpg',
        },
        {
          id: '1003',
          title: '主题B',
          tag: '标签B',
          subTitle: '副标题B',
          cover: 'https://imge.kugou.com/300/b.jpg',
        },
      ])

      assert.strictEqual(requests.length, 1)
      const url = parseUrl(requests[0].url)
      assert.strictEqual(
        `${url.origin}${url.pathname}`,
        'http://gateway.kugou.com/everydayrec.service/v1/mul_theme_category_recommend',
      )
      assert.strictEqual(requests[0].method, 'POST')
      assert.deepStrictEqual(JSON.parse(requests[0].body), {
        show_theme_category_ids: '',
      })
    })
  })

  describe('user_detail 概念版会员探测', () => {
    it('/v1/get_union_vip 应使用 GET 方法', async () => {
      handler = (req) => {
        if (req.url.includes('/v3/get_my_info')) {
          return buildStubResponse({
            status: 1,
            data: { nickname: '酷狗用户', vip_type: 0 },
          })
        }
        if (req.url.includes('/v1/get_union_vip')) {
          return buildStubResponse({
            status: 1,
            data: { busi_vip: [{ is_vip: 1 }] },
          })
        }
        return buildStubResponse({}, 404)
      }

      const userDetail = require('../platforms/kugou/modules/user_detail')
      const res = await userDetail({
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.profile.isVip, true)

      const unionReq = requests.find((item) =>
        item.url.includes('/v1/get_union_vip'),
      )
      assert.ok(unionReq, '应调用 /v1/get_union_vip')
      const url = parseUrl(unionReq.url)
      assert.strictEqual(url.origin, 'https://kugouvip.kugou.com')
      assert.strictEqual(url.pathname, '/v1/get_union_vip')
      assert.strictEqual(url.searchParams.get('busi_type'), 'concept')
      assert.strictEqual(unionReq.method, 'GET')
      assert.strictEqual(unionReq.body, undefined)
    })
  })

  describe('user_profile 轻量账号资料', () => {
    it('/v3/get_my_info 的 p 应为 RSA 加密票据且与 visit_time 共用时间戳', async () => {
      handler = () =>
        buildStubResponse({
          status: 1,
          data: {
            nickname: '轻量用户',
            pic: 'http://imge.kugou.com/avatar.jpg',
            vip_type: 3,
          },
        })

      const userProfile = require('../platforms/kugou/modules/user_profile')
      const before = Math.floor(Date.now() / 1000)
      const res = await userProfile({
        cookie: 'kg_token=test_token; kg_userid=12345',
      })
      const after = Math.floor(Date.now() / 1000)

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.code, 200)
      assert.strictEqual(res.body.userId, '12345')
      assert.strictEqual(res.body.nickname, '轻量用户')
      assert.strictEqual(res.body.avatar, 'http://imge.kugou.com/avatar.jpg')
      assert.strictEqual(res.body.vipType, 3)

      assert.strictEqual(requests.length, 1)
      const req = requests[0]
      const url = parseUrl(req.url)
      assert.strictEqual(
        `${url.origin}${url.pathname}`,
        'https://gateway.kugou.com/v3/get_my_info',
      )
      assert.strictEqual(req.method, 'POST')
      assert.strictEqual(url.searchParams.get('plat'), '1')
      assert.strictEqual(req.headers['x-router'], 'usercenter.kugou.com')

      const payload = JSON.parse(req.body)
      assert.strictEqual(payload.usertype, 1)
      assert.strictEqual(payload.userid, 12345)
      assert.strictEqual(typeof payload.visit_time, 'number')
      assert.ok(payload.visit_time >= before && payload.visit_time <= after)
      assert.strictEqual(typeof payload.p, 'string')
      assert.notStrictEqual(payload.p, '')
      assert.match(payload.p, /^[0-9A-F]{256}$/)
    })
  })
})
