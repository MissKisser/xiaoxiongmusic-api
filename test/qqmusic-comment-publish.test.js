/**
 * QQ 音乐发布评论离线回归测试
 *
 * 用全局 fetch 桩校验发布评论的上游端点、参数与返回字段归一化，
 * 同时覆盖未登录拒绝、参数校验、读评论兼容与上游错误映射。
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

/**
 * 加载被测模块
 * @returns {(query?: Record<string, any>) => Promise<any>} 评论模块
 */
const loadComment = () => require('../platforms/qqmusic/modules/comment')

describe('QQ 音乐发布评论', () => {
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
      calls.push({
        module,
        method,
        param,
        headers: (init && init.headers) || {},
      })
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

  describe('读评论兼容', () => {
    it('不传 action 时仍走读评论接口', async () => {
      stubRoute('music.globalComment.CommentRead', 'GetHotCommentList', {
        CommentList: {
          Total: 1,
          HasMore: 0,
          Comments: [{ CmId: 'cm-1', Content: '好听', Nick: '听众' }],
        },
      })

      const comment = loadComment()
      const res = await comment({ id: '12345', cookie: TEST_COOKIE })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(calls.length, 1)
      assert.strictEqual(calls[0].module, 'music.globalComment.CommentRead')
      assert.strictEqual(calls[0].method, 'GetHotCommentList')
      assert.strictEqual(calls[0].param.BizType, 1)
      assert.strictEqual(calls[0].param.BizId, '12345')
      assert.strictEqual(res.body.comments[0].id, 'cm-1')
      assert.strictEqual(res.body.comments[0].content, '好听')
    })
  })

  describe('未登录拒绝', () => {
    it('action=add 且无凭据时返回未登录且不发请求', async () => {
      const comment = loadComment()
      const res = await comment({ action: 'add', id: '12345', content: '好听' })

      assert.strictEqual(res.status, 301)
      assert.strictEqual(res.body.code, 301)
      assert.strictEqual(calls.length, 0)
    })

    it('凭据缺少登录密钥时返回未登录且不发请求', async () => {
      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        cookie: 'qm_str_musicid=12345',
      })

      assert.strictEqual(res.status, 301)
      assert.strictEqual(calls.length, 0)
    })
  })

  describe('参数校验', () => {
    it('缺少正文时返回参数错误且不发请求', async () => {
      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 400)
      assert.strictEqual(res.body.code, 400)
      assert.strictEqual(calls.length, 0)
    })

    it('正文超长时返回参数错误且不发请求', async () => {
      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: 'a'.repeat(301),
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 400)
      assert.strictEqual(calls.length, 0)
    })

    it('type 传读接口排序口径时按歌曲评论处理', async () => {
      stubRoute('music.globalComment.CommentWriteServer', 'AddComment', {
        SubCode: 0,
        AddedCmId: 'cm-type',
      })

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        type: 'new',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.commentId, 'cm-type')
    })

    it('type 传不支持的资源类型时返回参数错误', async () => {
      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        type: 'album',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 400)
      assert.strictEqual(calls.length, 0)
    })

    it('缺少歌曲标识时返回参数错误', async () => {
      const comment = loadComment()
      const res = await comment({
        action: 'add',
        content: '好听',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 400)
      assert.strictEqual(calls.length, 0)
    })
  })

  describe('参数构造', () => {
    it('请求 CommentWriteServer.AddComment 并带上正文与歌曲 ID', async () => {
      stubRoute('music.globalComment.CommentWriteServer', 'AddComment', {
        SubCode: 0,
        Msg: 'ok',
        AddedCmId: 'cm-new',
        ParentCmId: '',
        Floor: { Num: 1 },
      })

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(calls.length, 1)
      assert.strictEqual(
        calls[0].module,
        'music.globalComment.CommentWriteServer',
      )
      assert.strictEqual(calls[0].method, 'AddComment')
      assert.deepStrictEqual(calls[0].param, {
        BizType: 1,
        BizId: '12345',
        Content: '好听',
      })
      // 写接口必须带尾斜杠的 Referer，否则会被判非法来源
      assert.strictEqual(calls[0].headers.Referer, 'https://y.qq.com/')
      assert.ok(String(calls[0].headers.Cookie).includes('qm_keyst=test_key'))
    })

    it('回复评论时带上 RepliedCmId', async () => {
      stubRoute('music.globalComment.CommentWriteServer', 'AddComment', {
        SubCode: 0,
        AddedCmId: 'cm-reply',
      })

      const comment = loadComment()
      await comment({
        action: 'add',
        id: '12345',
        content: '同意',
        replyId: 'cm-root',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(calls[0].param.RepliedCmId, 'cm-root')
    })

    it('传入 mid 时先换算数字歌曲 ID 再发布', async () => {
      stubRoute('music.pf_song_detail_svr', 'get_song_detail_yqq', {
        track_info: { id: 67890, mid: '0039MnYb0qxYhV' },
      })
      stubRoute('music.globalComment.CommentWriteServer', 'AddComment', {
        SubCode: 0,
        AddedCmId: 'cm-mid',
      })

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        mid: '0039MnYb0qxYhV',
        content: '好听',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(calls.length, 2)
      assert.strictEqual(calls[0].module, 'music.pf_song_detail_svr')
      assert.strictEqual(calls[0].param.song_mid, '0039MnYb0qxYhV')
      assert.strictEqual(
        calls[1].module,
        'music.globalComment.CommentWriteServer',
      )
      assert.strictEqual(calls[1].param.BizId, '67890')
      assert.strictEqual(res.body.id, '67890')
    })
  })

  describe('返回归一化', () => {
    it('归一化评论 ID、父评论与楼层号', async () => {
      stubRoute('music.globalComment.CommentWriteServer', 'AddComment', {
        SubCode: 0,
        Msg: 'ok',
        AddedCmId: 'cm-9',
        ParentCmId: 'cm-3',
        Floor: { Num: 12 },
        VerifyUrl: '',
      })

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        replyId: 'cm-3',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 200)
      assert.strictEqual(res.body.commentId, 'cm-9')
      assert.strictEqual(res.body.parentId, 'cm-3')
      assert.strictEqual(res.body.floor, 12)
      assert.strictEqual(res.body.content, '好听')
      assert.strictEqual(res.body.replyId, 'cm-3')
      assert.strictEqual(res.body.subCode, 0)
    })
  })

  describe('上游错误映射', () => {
    it('上游子码非零时返回 502 并带上子码', async () => {
      stubRoute('music.globalComment.CommentWriteServer', 'AddComment', {
        SubCode: 1001,
        Msg: '内容违规',
      })

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '违规内容',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 502)
      assert.strictEqual(res.body.code, 502)
      assert.strictEqual(res.body.subCode, 1001)
      assert.strictEqual(res.body.msg, '内容违规')
    })

    it('内层业务码 1000 时按授权失败返回 502', async () => {
      stubFailure('music.globalComment.CommentWriteServer', 'AddComment', 1000)

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 502)
      assert.strictEqual(res.body.code, 502)
      assert.ok(res.body.message.includes('授权失败'))
    })

    it('内层业务码 104400 时返回未登录', async () => {
      stubFailure(
        'music.globalComment.CommentWriteServer',
        'AddComment',
        104400,
      )

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 301)
      assert.strictEqual(res.body.code, 301)
    })

    it('其他内层业务码时返回 502 上游错误', async () => {
      stubFailure('music.globalComment.CommentWriteServer', 'AddComment', 500)

      const comment = loadComment()
      const res = await comment({
        action: 'add',
        id: '12345',
        content: '好听',
        cookie: TEST_COOKIE,
      })

      assert.strictEqual(res.status, 502)
      assert.strictEqual(res.body.code, 502)
      assert.ok(res.body.message.includes('发布歌曲评论失败'))
    })
  })
})
