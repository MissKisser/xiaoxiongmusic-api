/**
 * 酷狗评论发布离线测试
 *
 * 用全局 fetch 桩校验读评论兼容、发表与回复评论的请求构造、
 * 登录态校验、错误码映射与成功归一化。全程不触网。
 */

const assert = require('assert')
const { createHash } = require('node:crypto')
const {
  getKgAppid,
  getKgClientver,
  getSignSalt,
} = require('../platforms/kugou/core/config')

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

/**
 * 按路径筛出请求
 * @param {string} pathname 请求路径
 * @returns {any} 命中的请求
 */
const findRequest = (pathname) =>
  requests.find((item) => parseUrl(item.url).pathname === pathname)

/**
 * 按酷狗参数密钥算法独立计算 key
 *
 * 公式：md5(appid + 盐值 + clientver + clienttime + mid + 请求体)
 * @param {string} clienttime 秒级时间戳
 * @param {string} mid 设备 MID
 * @param {string} body 请求体文本
 * @returns {string} key 值
 */
const expectedKey = (clienttime, mid, body) =>
  createHash('md5')
    .update(
      `${getKgAppid()}${getSignSalt()}${getKgClientver()}${clienttime}${mid}${body}`,
    )
    .digest('hex')

describe('酷狗评论发布', () => {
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

  describe('读评论兼容', () => {
    it('不传 action 时仍走读评论接口且不带 x-router 头', async () => {
      handler = () =>
        buildStubResponse({
          list: [
            {
              id: '1001',
              content: '好听',
              addtime: '2026-12-01 10:00:00',
              user_id: '55',
              user_name: '路人',
              like: { count: 3 },
            },
          ],
          count: 1,
          maxPage: 1,
        })

      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({ mixsongid: '32100650' })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.total, 1)
      assert.strictEqual(res.body.comments[0].content, '好听')

      assert.strictEqual(requests.length, 1)
      const url = parseUrl(requests[0].url)
      assert.strictEqual(
        `${url.origin}${url.pathname}`,
        'https://gateway.kugou.com/mcomment/v1/cmtlist',
      )
      assert.strictEqual(requests[0].headers['x-router'], undefined)
      assert.strictEqual(url.searchParams.get('mixsongid'), '32100650')
      assert.strictEqual(
        url.searchParams.get('code'),
        'fc4be23b4e972707f36b8a828a93ba8a',
      )
    })
  })

  describe('登录态校验', () => {
    it('未登录时拒绝发表且不发请求', async () => {
      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '写点什么',
      })

      assert.strictEqual(res.status, 301)
      assert.strictEqual(res.body.code, 301)
      assert.strictEqual(requests.length, 0)
    })

    it('正文为空或超长时返回 400 且不发请求', async () => {
      const comment = require('../platforms/kugou/modules/comment')
      const cookie = 'kg_token=test_token; kg_userid=12345'

      const empty = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '   ',
        cookie,
      })
      assert.strictEqual(empty.status, 400)
      assert.strictEqual(empty.body.code, 400)

      const tooLong = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '字'.repeat(201),
        cookie,
      })
      assert.strictEqual(tooLong.status, 400)
      assert.ok(tooLong.body.message.includes('200'))

      assert.strictEqual(requests.length, 0)
    })
  })

  describe('发表主评论', () => {
    it('按评论服务协议构造请求并归一化新增评论', async () => {
      handler = (req) => {
        if (parseUrl(req.url).pathname === '/mcomment/v1/cmtlist') {
          return buildStubResponse({
            childrenid: 'C-32100650',
            list: [{ special_child_name: '晴天' }],
          })
        }
        return buildStubResponse({ status: 1, data: { id: '9001' } })
      }

      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '这首歌真好听',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.code, 200)
      assert.strictEqual(res.body.action, 'add')
      assert.strictEqual(res.body.commentId, '9001')
      assert.strictEqual(res.body.comment.content, '这首歌真好听')
      assert.strictEqual(res.body.comment.user.id, '12345')
      assert.strictEqual(res.body.childrenid, 'C-32100650')

      // 读评论回查 + 发表，共两次请求
      assert.strictEqual(requests.length, 2)

      const lookup = findRequest('/mcomment/v1/cmtlist')
      assert.ok(lookup, '应先回查评论池标识')
      assert.strictEqual(lookup.headers['x-router'], undefined)

      const publish = findRequest('/index.php')
      assert.ok(publish, '应调用评论服务发布接口')
      assert.strictEqual(publish.method, 'POST')
      assert.strictEqual(
        publish.headers['x-router'],
        'm.comment.service.kugou.com',
      )

      const url = parseUrl(publish.url)
      assert.strictEqual(url.origin, 'https://gateway.kugou.com')
      assert.strictEqual(url.searchParams.get('r'), 'commentsv3/add')
      assert.strictEqual(
        url.searchParams.get('code'),
        'fc4be23b4e972707f36b8a828a93ba8a',
      )
      assert.strictEqual(url.searchParams.get('childrenid'), 'C-32100650')
      assert.strictEqual(url.searchParams.get('childrenname'), '晴天')
      assert.strictEqual(url.searchParams.get('kugouid'), '12345')
      assert.strictEqual(url.searchParams.get('clienttoken'), 'test_token')
      assert.strictEqual(url.searchParams.get('ver'), '6')
      assert.strictEqual(url.searchParams.get('appid'), String(getKgAppid()))
      assert.strictEqual(
        url.searchParams.get('clientver'),
        String(getKgClientver()),
      )

      const body = JSON.parse(publish.body)
      assert.deepStrictEqual(body, {
        data: {
          content: '这首歌真好听',
          album_audio_id: '32100650',
          images: [],
        },
      })

      // key 必须由「实际发出的请求体 + 实际发出的 clienttime/mid」算出
      const clienttime = url.searchParams.get('clienttime')
      const mid = url.searchParams.get('mid')
      assert.strictEqual(
        url.searchParams.get('key'),
        expectedKey(clienttime, mid, publish.body),
      )
      assert.strictEqual(publish.headers.clienttime, clienttime)
      assert.strictEqual(publish.headers.mid, mid)
    })

    it('显式传入 childrenid 时不再回查评论列表', async () => {
      handler = () => buildStubResponse({ status: 1, data: { id: '9002' } })

      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '直接发表',
        childrenid: 'C-EXPLICIT',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(requests.length, 1)
      const url = parseUrl(requests[0].url)
      assert.strictEqual(url.searchParams.get('childrenid'), 'C-EXPLICIT')
    })

    it('评论池标识解析不到时返回 502 且不发表', async () => {
      handler = () => buildStubResponse({ list: [] })

      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '发表不了',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(res.status, 502)
      assert.ok(res.body.message.includes('childrenid'))
      assert.strictEqual(requests.length, 1)
    })
  })

  describe('回复楼层', () => {
    it('按 commentsv2/reply 构造回复请求', async () => {
      handler = () => buildStubResponse({ status: 1, data: { id: '9101' } })

      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({
        action: 'reply',
        mixsongid: '32100650',
        content: '同感',
        tid: '1001',
        pid: '0',
        childrenid: 'C-32100650',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.action, 'reply')

      const url = parseUrl(requests[0].url)
      assert.strictEqual(url.searchParams.get('r'), 'commentsv2/reply')
      assert.strictEqual(url.searchParams.get('content'), '同感')
      assert.strictEqual(url.searchParams.get('tid'), '1001')
      assert.strictEqual(url.searchParams.get('pid'), '0')
      assert.strictEqual(url.searchParams.get('is_t'), '1')
      assert.strictEqual(
        requests[0].headers['x-router'],
        'm.comment.service.kugou.com',
      )
    })

    it('缺少目标评论 id 时返回 400 且不发请求', async () => {
      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({
        action: 'reply',
        mixsongid: '32100650',
        content: '缺少 tid',
        childrenid: 'C-32100650',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(res.status, 400)
      assert.strictEqual(requests.length, 0)
    })
  })

  describe('业务错误映射', () => {
    it('登录过期与安全验证给出可读提示', async () => {
      handler = () => buildStubResponse({ status: 1, err_code: 20018 })

      const comment = require('../platforms/kugou/modules/comment')
      const expired = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '登录过期',
        childrenid: 'C-32100650',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(expired.status, 502)
      assert.strictEqual(expired.body.code, 502)
      assert.ok(expired.body.message.includes('登录状态已过期'))

      handler = () =>
        buildStubResponse({ status: 1, err_code: 20028, msg: '需要验证' })

      const verify = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '触发验证',
        childrenid: 'C-32100650',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(verify.status, 502)
      assert.ok(verify.body.message.includes('安全验证'))
    })

    it('其他 err_code 与非 JSON 响应都返回 502', async () => {
      handler = () =>
        buildStubResponse({ status: 1, err_code: 10002, msg: '参数错误' })

      const comment = require('../platforms/kugou/modules/comment')
      const res = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '参数不对',
        childrenid: 'C-32100650',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(res.status, 502)
      assert.ok(res.body.message.includes('10002'))

      handler = () => buildStubResponse({}, 200)
      globalThis.fetch = async (url, init = {}) => {
        requests.push({
          url: String(url),
          method: init.method || 'GET',
          headers: init.headers || {},
          body: init.body,
        })
        return {
          ok: true,
          status: 200,
          text: async () => 'Access Deny !!!',
        }
      }

      const denied = await comment({
        action: 'add',
        mixsongid: '32100650',
        content: '非 JSON',
        childrenid: 'C-32100650',
        cookie: 'kg_token=test_token; kg_userid=12345',
      })

      assert.strictEqual(denied.status, 502)
      assert.strictEqual(denied.body.raw, 'Access Deny !!!')
    })
  })
})
