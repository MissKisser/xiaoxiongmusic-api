/**
 * QQ 音乐听歌识曲模块离线测试
 *
 * 用全局 fetch 桩校验 PCM 参数校验、协议请求形态、主备域名回退、
 * 原声未命中转哼唱识别与结果归一化。
 */

const assert = require('assert')

/** 原始 fetch，每个用例结束后恢复 */
let originalFetch

/** 当前用例捕获到的请求列表 */
let requests

/** 当前用例的响应处理器 */
let handler

/**
 * 构造 8kHz/16bit/单声道 PCM 样本
 * @param {number} [seconds] 时长（秒）
 * @returns {Buffer} PCM 字节
 */
const buildPcm = (seconds = 8) => {
  const buffer = Buffer.alloc(8000 * 2 * seconds)
  for (let i = 0; i < buffer.length; i += 2) {
    buffer.writeInt16LE(((i / 2) % 1000) - 500, i)
  }
  return buffer
}

/**
 * 把文本编码为 Base64
 * @param {string} text 原始文本
 * @returns {string} Base64 文本
 */
const toBase64 = (text) => Buffer.from(text, 'utf8').toString('base64')

/**
 * 构造桩响应
 * @param {any} body 响应体
 * @param {number} [status] HTTP 状态码
 * @returns {{ ok: boolean, status: number, text: () => Promise<string> }} 桩响应
 */
const buildStubResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
})

/**
 * 构造原声模式命中响应
 * @returns {Record<string, any>} 响应体
 */
const buildOriginalHitBody = () => ({
  req_length: '8',
  results: [
    {
      id: 125876715,
      inlier: 59,
      label: '8',
      lcs: 100,
      offset: '0.000',
      type: 'music',
    },
  ],
  ret: 0,
  session_id: 'session-1',
  status: 1,
  songlist: [
    {
      songid: 125876715,
      songmid: '0042IJpu2EYVXd',
      songname: toBase64('海阔天空 (DJ版)'),
      singerid: 3877041,
      singermid: '0031noC00SztIm',
      singername: toBase64('小洲'),
      albumid: 0,
      albummid: '0039MnYb0qxYhV',
      albumname: toBase64('海阔天空 (DJ版)'),
      playtime: 202,
      offset: '0.000',
      score: '',
      type: 'music',
    },
    {
      songid: 2,
      songmid: '002second',
      songname: toBase64('第二首'),
      singerid: 3,
      singermid: '003second',
      singername: '',
      albumid: 4,
      albummid: '',
      albumname: toBase64('第二张专辑'),
      playtime: 100,
      score: '',
    },
  ],
})

/**
 * 构造哼唱模式命中响应
 * @returns {Record<string, any>} 响应体
 */
const buildHummingHitBody = () => ({
  is_humming: 'yes',
  results: [
    {
      id: '4835784,98.80;4833285,98.80;',
      inlier: 63,
      offset: '72',
      type: 'four_model;',
      label: '',
      score1: -0.78,
      score2: -0.85,
    },
  ],
  ret: 0,
  session_id: 'session-2',
  songlist: [
    {
      songid: 4835784,
      songmid: '001yS0N33yPm1B',
      songname: toBase64('海阔天空'),
      singerid: 2,
      singermid: '002pUZT93gF4Cu',
      singername: toBase64('BEYOND'),
      albumid: 63105,
      albummid: '002qcJuX3lO3EZ',
      albumname: toBase64('乐与怒'),
      playtime: 324,
      offset: '72',
      score: '98.80',
    },
  ],
})

/**
 * 构造原声模式未命中响应
 * @returns {Record<string, any>} 响应体
 */
const buildOriginalMissBody = () => ({
  session_id: 'session-miss',
  fpType: 5,
  ret: 0,
  code: 0,
  subcode: -7,
  pos: '',
  server: 0,
  message: 'not_match',
  visit_path: '',
})

/**
 * 构造哼唱模式未命中响应
 * @returns {Record<string, any>} 响应体
 */
const buildHummingMissBody = () => ({
  is_humming: 'yes',
  results: null,
  ret: 1,
  session_id: 'session-miss',
  songlist: [],
  visit_path: '',
})

describe('QQ 音乐听歌识曲', () => {
  beforeEach(() => {
    originalFetch = globalThis.fetch
    requests = []
    handler = () => buildStubResponse(buildOriginalMissBody())
    globalThis.fetch = async (url, init = {}) => {
      const record = {
        url: String(url),
        method: init.method || 'GET',
        headers: init.headers || {},
        body: init.body,
        signal: init.signal,
      }
      requests.push(record)
      return handler(record)
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('缺少 PCM 时返回 400 且不发起请求', async () => {
    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({})

    assert.strictEqual(res.status, 400)
    assert.strictEqual(res.body.code, 400)
    assert.strictEqual(requests.length, 0)
  })

  it('PCM 过短、过长、奇数长度或非法 fpType 时返回 400 且不发起请求', async () => {
    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const valid = buildPcm(4).toString('base64')
    const cases = [
      { pcm: Buffer.alloc(8000 * 2 * 2).toString('base64') },
      { pcm: Buffer.alloc(8000 * 2 * 31).toString('base64') },
      { pcm: Buffer.alloc(8000 * 2 * 4 + 1).toString('base64') },
      { pcm: valid, fpType: 6 },
      { pcm: valid, fpType: 'abc' },
    ]
    for (const query of cases) {
      const res = await audioMatch(query)
      assert.strictEqual(res.status, 400)
      assert.strictEqual(res.body.code, 400)
    }
    assert.strictEqual(requests.length, 0)
  })

  it('fpType=5 按协议请求并解码归一化结果', async () => {
    const pcm = buildPcm(8)
    const body = buildOriginalHitBody()
    handler = () => buildStubResponse(body)

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.code, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(res.body.total, 2)
    assert.strictEqual(res.body.matchType, 'original')
    assert.deepStrictEqual(res.body.attempts, [5])
    assert.deepStrictEqual(res.body.raw, body)

    const first = res.body.results[0]
    assert.strictEqual(first.id, '125876715')
    assert.strictEqual(first.songId, '125876715')
    assert.strictEqual(first.songMid, '0042IJpu2EYVXd')
    assert.strictEqual(first.name, '海阔天空 (DJ版)')
    assert.strictEqual(first.artist, '小洲')
    assert.deepStrictEqual(first.artists, [
      { id: '3877041', mid: '0031noC00SztIm', name: '小洲' },
    ])
    assert.strictEqual(first.album, '海阔天空 (DJ版)')
    assert.strictEqual(first.albumId, '0')
    assert.strictEqual(first.albumMid, '0039MnYb0qxYhV')
    assert.strictEqual(
      first.cover,
      'https://y.gtimg.cn/music/photo_new/T002R300x300M0000039MnYb0qxYhV.jpg',
    )
    assert.strictEqual(first.interval, 202)
    assert.strictEqual(first.duration, 202000)
    assert.strictEqual(first.score, null)
    assert.strictEqual(first.matchType, 'original')

    const second = res.body.results[1]
    assert.strictEqual(second.name, '第二首')
    assert.deepStrictEqual(second.artists, [])
    assert.strictEqual(second.cover, '')

    assert.strictEqual(requests.length, 1)
    assert.strictEqual(requests[0].method, 'POST')
    assert.strictEqual(
      requests[0].headers['Content-Type'],
      'text/plain;charset=UTF-8',
    )
    assert.strictEqual(typeof requests[0].body, 'string')
    assert.strictEqual(
      Buffer.compare(Buffer.from(requests[0].body, 'base64'), pcm),
      0,
    )

    const url = new URL(requests[0].url)
    assert.strictEqual(
      `${url.origin}${url.pathname}`,
      'https://c6.y.qq.com/youtu/humming/search',
    )
    assert.ok(/^\d+$/.test(url.searchParams.get('sessionid')))
    assert.strictEqual(url.searchParams.get('recognizetype'), '1')
    assert.strictEqual(url.searchParams.get('fpType'), '5')
  })

  it('fpType=5 未命中时自动以同一 sessionid 回退 fpType=4', async () => {
    const pcm = buildPcm(8)
    const missBody = buildOriginalMissBody()
    const hitBody = buildHummingHitBody()
    handler = (request) =>
      request.url.includes('fpType=5')
        ? buildStubResponse(missBody)
        : buildStubResponse(hitBody)

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.code, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(res.body.total, 1)
    assert.strictEqual(res.body.matchType, 'humming')
    assert.deepStrictEqual(res.body.attempts, [5, 4])
    assert.deepStrictEqual(res.body.raw, hitBody)

    const first = res.body.results[0]
    assert.strictEqual(first.songMid, '001yS0N33yPm1B')
    assert.strictEqual(first.name, '海阔天空')
    assert.strictEqual(first.artist, 'BEYOND')
    assert.strictEqual(first.album, '乐与怒')
    assert.strictEqual(
      first.cover,
      'https://y.gtimg.cn/music/photo_new/T002R300x300M000002qcJuX3lO3EZ.jpg',
    )
    assert.strictEqual(first.interval, 324)
    assert.strictEqual(first.duration, 324000)
    assert.strictEqual(first.score, 98.8)
    assert.strictEqual(first.matchType, 'humming')

    assert.strictEqual(requests.length, 2)
    const firstUrl = new URL(requests[0].url)
    const secondUrl = new URL(requests[1].url)
    assert.strictEqual(firstUrl.searchParams.get('fpType'), '5')
    assert.strictEqual(secondUrl.searchParams.get('fpType'), '4')
    assert.ok(firstUrl.searchParams.get('sessionid'))
    assert.strictEqual(
      secondUrl.searchParams.get('sessionid'),
      firstUrl.searchParams.get('sessionid'),
    )
    assert.strictEqual(requests[1].body, requests[0].body)
  })

  it('fpType=4 时直接请求哼唱模式且只发起一次请求', async () => {
    const pcm = buildPcm(8)
    handler = () => buildStubResponse(buildHummingHitBody())

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64'), fpType: 4 })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(res.body.matchType, 'humming')
    assert.deepStrictEqual(res.body.attempts, [4])
    assert.strictEqual(res.body.results[0].score, 98.8)
    assert.strictEqual(requests.length, 1)
    const url = new URL(requests[0].url)
    assert.strictEqual(url.searchParams.get('fpType'), '4')
  })

  it('fallbackHumming 为 false 时未命中不重试', async () => {
    const pcm = buildPcm(8)
    const missBody = buildOriginalMissBody()
    handler = () => buildStubResponse(missBody)

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({
      pcm: pcm.toString('base64'),
      fallbackHumming: false,
    })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.matched, false)
    assert.strictEqual(res.body.total, 0)
    assert.deepStrictEqual(res.body.results, [])
    assert.strictEqual(res.body.matchType, null)
    assert.deepStrictEqual(res.body.attempts, [5])
    assert.deepStrictEqual(res.body.raw, missBody)
    assert.strictEqual(requests.length, 1)
  })

  it('原声与哼唱两次都未命中时返回 200 且 matched 为 false', async () => {
    const pcm = buildPcm(8)
    const originalMiss = buildOriginalMissBody()
    const hummingMiss = buildHummingMissBody()
    handler = (request) =>
      request.url.includes('fpType=5')
        ? buildStubResponse(originalMiss)
        : buildStubResponse(hummingMiss)

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.code, 200)
    assert.strictEqual(res.body.matched, false)
    assert.strictEqual(res.body.total, 0)
    assert.deepStrictEqual(res.body.results, [])
    assert.strictEqual(res.body.matchType, null)
    assert.deepStrictEqual(res.body.attempts, [5, 4])
    assert.deepStrictEqual(res.body.raw, hummingMiss)
    assert.strictEqual(requests.length, 2)
  })

  it('支持 multipart 文件对象作为 PCM 来源', async () => {
    const pcm = buildPcm(4)
    handler = () => buildStubResponse(buildOriginalHitBody())

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ audio: { data: pcm, name: 'audio.pcm' } })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(requests.length, 1)
    assert.strictEqual(
      Buffer.compare(Buffer.from(requests[0].body, 'base64'), pcm),
      0,
    )
  })

  it('主域名请求异常时回退备用域名并沿用同一 sessionid 与请求体', async () => {
    const pcm = buildPcm(8)
    handler = (request) => {
      if (new URL(request.url).hostname === 'c6.y.qq.com') {
        throw new Error('network down')
      }
      return buildStubResponse(buildOriginalHitBody())
    }

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(requests.length, 2)

    const firstUrl = new URL(requests[0].url)
    const secondUrl = new URL(requests[1].url)
    assert.strictEqual(firstUrl.hostname, 'c6.y.qq.com')
    assert.strictEqual(secondUrl.hostname, 'c.y.qq.com')
    assert.strictEqual(firstUrl.pathname, '/youtu/humming/search')
    assert.strictEqual(secondUrl.pathname, '/youtu/humming/search')
    assert.strictEqual(
      secondUrl.searchParams.get('sessionid'),
      firstUrl.searchParams.get('sessionid'),
    )
    assert.strictEqual(secondUrl.searchParams.get('fpType'), '5')
    assert.strictEqual(requests[1].body, requests[0].body)
  })

  it('主备域名均返回非 2xx 时返回 502 上游错误', async () => {
    const pcm = buildPcm(8)
    handler = () => buildStubResponse({ message: 'error' }, 500)

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 502)
    assert.strictEqual(res.body.code, 502)
    assert.ok(res.body.message.startsWith('QQ 音乐听歌识曲失败'))
    assert.ok(res.body.message.includes('HTTP 500'))
    assert.strictEqual(requests.length, 2)
    assert.strictEqual(new URL(requests[0].url).hostname, 'c6.y.qq.com')
    assert.strictEqual(new URL(requests[1].url).hostname, 'c.y.qq.com')
  })

  it('上游业务错误码返回 502 且不重试', async () => {
    const pcm = buildPcm(8)
    const errorBody = { code: 500, message: 'server_error' }
    handler = () => buildStubResponse(errorBody)

    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 502)
    assert.strictEqual(res.body.code, 502)
    assert.ok(res.body.message.includes('code=500'))
    assert.deepStrictEqual(res.body.raw, errorBody)
    assert.strictEqual(requests.length, 1)
  })
})
