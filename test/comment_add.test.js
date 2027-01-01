const assert = require('assert')
const commentAdd = require('../module/comment_add.js')

/**
 * 构造一个记录调用参数的假 request。
 *
 * @param {any} resolveValue request 成功时返回的值
 * @param {any} rejectValue request 失败时抛出的值
 * @returns {any} 带调用记录的可执行函数
 */
const createRequest = (resolveValue, rejectValue) => {
  const calls = []

  const request = async (uri, data, options) => {
    calls.push({ uri, data, options })
    if (rejectValue) {
      throw rejectValue
    }
    return resolveValue
  }

  request.calls = calls
  return request
}

/**
 * 构造已登录的查询参数。
 *
 * @param {Record<string, any>} overrides 覆盖字段
 * @returns {Record<string, any>} 查询参数
 */
const createQuery = (overrides = {}) => ({
  type: '0',
  id: '186016',
  content: '测试评论',
  cookie: { MUSIC_U: 'login-token' },
  ...overrides,
})

describe('网易云发表评论', () => {
  it('按资源类型拼出 threadId 并走 xeapi 加密通道', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 999 },
      cookie: [],
    })

    await commentAdd(createQuery(), request)

    assert.strictEqual(request.calls.length, 1)
    const [call] = request.calls
    assert.strictEqual(call.uri, '/api/resource/comments/add')
    assert.strictEqual(call.data.threadId, 'R_SO_4_186016')
    assert.strictEqual(call.data.content, '测试评论')
    assert.strictEqual(call.data.resourceType, '0')
    assert.strictEqual(call.data.expressionPicId, '-1')
    assert.strictEqual(call.data.bubbleId, '-1')
    assert.strictEqual(call.options.crypto, 'xeapi')
    assert.strictEqual(call.options.checkToken, 'v3')
  })

  it('把登录凭据透传给请求层', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    await commentAdd(createQuery(), request)

    assert.deepStrictEqual(request.calls[0].options.cookie, {
      MUSIC_U: 'login-token',
    })
  })

  it('支持字符串形态的 cookie 并解析出登录态', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    await commentAdd(
      createQuery({ cookie: 'MUSIC_U=login-token; __csrf=csrf-value' }),
      request,
    )

    assert.strictEqual(request.calls.length, 1)
    // createOption 原样透传 cookie 字符串，转换由请求层负责
    assert.strictEqual(
      request.calls[0].options.cookie,
      'MUSIC_U=login-token; __csrf=csrf-value',
    )
  })

  it('覆盖歌曲以外的资源类型映射', async () => {
    const cases = [
      ['1', 'R_MV_5_5436712'],
      ['2', 'A_PL_0_123456'],
      ['3', 'R_AL_3_123456'],
      ['4', 'A_DJ_1_123456'],
      ['5', 'R_VI_62_123456'],
      ['7', 'A_DR_14_123456'],
    ]

    for (const [type, expected] of cases) {
      const request = createRequest({
        status: 200,
        body: { code: 200, id: 1 },
        cookie: [],
      })

      await commentAdd(
        createQuery({ type, id: type === '1' ? '5436712' : '123456' }),
        request,
      )

      assert.strictEqual(request.calls[0].data.threadId, expected)
    }
  })

  it('动态评论使用调用方传入的 threadId', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    await commentAdd(
      createQuery({ type: '6', id: '888', threadId: 'A_EV_2_888' }),
      request,
    )

    assert.strictEqual(request.calls[0].data.threadId, 'A_EV_2_888')
  })

  it('缺少登录态时返回 401 且不发起请求', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    const result = await commentAdd(createQuery({ cookie: {} }), request)

    assert.strictEqual(request.calls.length, 0)
    assert.strictEqual(result.status, 401)
    assert.strictEqual(result.body.code, 401)
    assert.ok(result.body.msg.includes('需要登录'))
  })

  it('缺少 type 时返回 400 且不发起请求', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    const result = await commentAdd(createQuery({ type: '' }), request)

    assert.strictEqual(request.calls.length, 0)
    assert.strictEqual(result.status, 400)
    assert.strictEqual(result.body.code, 400)
  })

  it('缺少 id 时返回 400 且不发起请求', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    const result = await commentAdd(createQuery({ id: '' }), request)

    assert.strictEqual(request.calls.length, 0)
    assert.strictEqual(result.status, 400)
  })

  it('空评论内容返回 400 且不发起请求', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    const result = await commentAdd(createQuery({ content: '   ' }), request)

    assert.strictEqual(request.calls.length, 0)
    assert.strictEqual(result.status, 400)
  })

  it('动态评论缺少 threadId 时返回 400', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 1 },
      cookie: [],
    })

    const result = await commentAdd(createQuery({ type: '6' }), request)

    assert.strictEqual(request.calls.length, 0)
    assert.strictEqual(result.status, 400)
  })

  it('成功时归一化返回评论 id 与 threadId', async () => {
    const request = createRequest({
      status: 200,
      body: { code: 200, id: 424242 },
      cookie: ['MUSIC_U=new-token'],
    })

    const result = await commentAdd(createQuery(), request)

    assert.strictEqual(result.status, 200)
    assert.strictEqual(result.body.code, 200)
    assert.strictEqual(result.body.data.commentId, 424242)
    assert.strictEqual(result.body.data.threadId, 'R_SO_4_186016')
    assert.deepStrictEqual(result.cookie, ['MUSIC_U=new-token'])
  })

  it('上游返回非 200 时映射为可读错误', async () => {
    const request = createRequest({
      status: 400,
      body: { code: 400, msg: '评论内容包含敏感词' },
      cookie: [],
    })

    const result = await commentAdd(createQuery(), request)

    assert.strictEqual(result.status, 400)
    assert.strictEqual(result.body.code, 400)
    assert.strictEqual(result.body.msg, '评论内容包含敏感词')
  })

  it('上游抛出的 301 归一化为 401', async () => {
    const request = createRequest(null, {
      status: 301,
      body: { code: 301, msg: '需要登录' },
      cookie: [],
    })

    const result = await commentAdd(createQuery(), request)

    assert.strictEqual(result.status, 401)
    assert.strictEqual(result.body.code, 301)
    assert.strictEqual(result.body.msg, '需要登录')
  })

  it('上游风控错误归一化为 460', async () => {
    const request = createRequest(null, {
      status: 460,
      body: { code: 460 },
      cookie: [],
    })

    const result = await commentAdd(createQuery(), request)

    assert.strictEqual(result.status, 460)
    assert.strictEqual(result.body.code, 460)
    assert.ok(result.body.msg.includes('风控'))
  })

  it('网络异常归一化为 502', async () => {
    const request = createRequest(null, new Error('socket hang up'))

    const result = await commentAdd(createQuery(), request)

    assert.strictEqual(result.status, 502)
    assert.strictEqual(result.body.code, 502)
  })
})
