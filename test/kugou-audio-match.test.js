/**
 * 酷狗听歌识曲模块离线测试
 *
 * 用全局 fetch 桩校验 PID 校验、二进制 PCM 请求形态、二进制签名、
 * 结果归一化、空结果重试与错误分支。
 */

const assert = require('assert')
const { createHash } = require('node:crypto')
const { getSignSalt } = require('../platforms/kugou/core/config')

/** 原始 fetch，每个用例结束后恢复 */
let originalFetch

/** 当前用例捕获到的请求列表 */
let requests

/** 当前用例的响应处理器 */
let handler

/** 8 秒 8kHz/16bit/单声道 PCM 样本 */
const buildPcm = (seconds = 8) => {
  const buffer = Buffer.alloc(8000 * 2 * seconds)
  for (let i = 0; i < buffer.length; i += 2) {
    buffer.writeInt16LE(((i / 2) % 1000) - 500, i)
  }
  return buffer
}

/** 网关命中条目样本 */
const sampleHit = {
  songname: 'Booty Shake',
  singername: 'Max Vangeli、Timmy Trumpet',
  songid: '27394260',
  ori_mixsongid: 927102394,
  hash_128: '88CA62298896FCD9DCF0BC8D0CABF73C',
  hash_320: 'F24998094502C71D6B8D1BAA6DE48134',
  hash_flac: '714E2DF949FC6B8B54FF3C337A25E28E',
  filesize_128: 2497576,
  filesize_320: 6243645,
  filesize_flac: 18262825,
  album_id: '198364454',
  album: [
    {
      albumname: 'Booty Shake',
      albumid: '198364454',
      img: '20260706153652681971.jpg',
    },
  ],
  union_cover:
    'http://imge.kugou.com/stdmusic/{size}/20260706/20260706153652681971.jpg',
  timelength_128: 156000,
  timelength_320: 156000,
  timelength_flac: 156000,
  FpHit: 58,
  PeakHit: 223,
  hit: 281,
  similary: '0.000',
}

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

describe('酷狗听歌识曲', () => {
  beforeEach(() => {
    originalFetch = globalThis.fetch
    requests = []
    handler = () => buildStubResponse({ error_code: 0, data: [] })
    globalThis.fetch = async (url, init = {}) => {
      requests.push({
        url: String(url),
        method: init.method || 'GET',
        headers: init.headers || {},
        body: init.body,
      })
      return handler(requests[requests.length - 1])
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('缺少 PCM 时返回 400 且不发起请求', async () => {
    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({})

    assert.strictEqual(res.status, 400)
    assert.strictEqual(res.body.code, 400)
    assert.strictEqual(requests.length, 0)
  })

  it('PCM 过短、过长或长度非偶数时返回 400 且不发起请求', async () => {
    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const cases = [
      Buffer.alloc(16000), // 1 秒
      Buffer.alloc(8000 * 2 * 31), // 31 秒
      Buffer.alloc(8000 * 2 * 4 + 1), // 非偶数长度
    ]
    for (const pcm of cases) {
      const res = await audioMatch({ pcm: pcm.toString('base64') })
      assert.strictEqual(res.status, 400)
      assert.strictEqual(res.body.code, 400)
    }
    assert.strictEqual(requests.length, 0)
  })

  it('按二进制 PCM 请求网关并校验签名与归一化结果', async () => {
    const pcm = buildPcm(8)
    const lowerHit = { ...sampleHit, songname: 'Other Song', FpHit: 0 }
    handler = () =>
      buildStubResponse({
        error_code: 0,
        status: 1,
        pcm_second: '8',
        data: [lowerHit, sampleHit],
      })

    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.code, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(res.body.total, 2)
    assert.strictEqual(res.body.results[0].name, 'Booty Shake')
    assert.strictEqual(
      res.body.results[0].artist,
      'Max Vangeli / Timmy Trumpet',
    )
    assert.strictEqual(res.body.results[0].artists.length, 2)
    assert.strictEqual(res.body.results[0].album, 'Booty Shake')
    assert.strictEqual(res.body.results[0].albumId, '198364454')
    assert.strictEqual(
      res.body.results[0].hash,
      '88CA62298896FCD9DCF0BC8D0CABF73C',
    )
    assert.deepStrictEqual(res.body.results[0].qualities, [
      '128k',
      '320k',
      'flac',
    ])
    assert.strictEqual(
      res.body.results[0].cover,
      'https://imge.kugou.com/stdmusic/300/20260706/20260706153652681971.jpg',
    )
    assert.strictEqual(
      res.body.results[0].coverOriginal,
      'https://imge.kugou.com/stdmusic/480/20260706/20260706153652681971.jpg',
    )
    assert.strictEqual(res.body.results[0].interval, 156)
    assert.strictEqual(res.body.results[0].duration, 156000)
    assert.deepStrictEqual(res.body.results[0].confidence, {
      fpHit: 58,
      peakHit: 223,
      hit: 281,
      similarity: 0,
    })
    assert.strictEqual(res.body.results[1].name, 'Other Song')

    assert.strictEqual(requests.length, 1)
    assert.strictEqual(requests[0].method, 'POST')
    assert.strictEqual(
      requests[0].headers['Content-Type'],
      'application/octet-stream',
    )
    assert.strictEqual(
      requests[0].headers['User-Agent'],
      'KuGou/11490 (Android)',
    )
    assert.ok(Buffer.isBuffer(requests[0].body))
    assert.strictEqual(Buffer.compare(requests[0].body, pcm), 0)

    const url = new URL(requests[0].url)
    assert.strictEqual(
      `${url.origin}${url.pathname}`,
      'https://gateway.kugou.com/fingerprint.service/v1/music_trackid_mulit',
    )
    assert.strictEqual(url.searchParams.get('area_code'), '1')
    assert.strictEqual(url.searchParams.get('include_unpublish'), '1')
    assert.strictEqual(url.searchParams.get('useid'), '0')
    assert.strictEqual(url.searchParams.get('multi_result'), '1')
    assert.ok(url.searchParams.get('fpid'))
    assert.ok(url.searchParams.get('clienttime'))
    assert.ok(url.searchParams.get('mid'))
    assert.ok(url.searchParams.get('signature'))

    const params = {}
    for (const [key, value] of url.searchParams.entries()) {
      if (key !== 'signature') params[key] = value
    }
    const paramsString = Object.keys(params)
      .sort()
      .map((key) => `${key}=${params[key]}`)
      .join('')
    const expectedSignature = createHash('md5')
      .update(`${getSignSalt()}${paramsString}`)
      .update(pcm)
      .update(getSignSalt())
      .digest('hex')
    assert.strictEqual(url.searchParams.get('signature'), expectedSignature)
  })

  it('支持 multipart 文件对象作为 PCM 来源', async () => {
    const pcm = buildPcm(4)
    handler = () =>
      buildStubResponse({ error_code: 0, status: 1, data: [sampleHit] })

    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({ audio: { data: pcm, name: 'audio.pcm' } })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(Buffer.compare(requests[0].body, pcm), 0)
  })

  it('空结果时重试一次并返回重试命中', async () => {
    const pcm = buildPcm(8)
    let call = 0
    handler = () => {
      call += 1
      if (call === 1) return buildStubResponse({ error_code: 0, data: {} })
      return buildStubResponse({
        error_code: 0,
        status: 1,
        data: [sampleHit],
      })
    }

    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.matched, true)
    assert.strictEqual(res.body.results[0].name, 'Booty Shake')
    assert.strictEqual(requests.length, 2)
  })

  it('两次均为空结果时返回未匹配且不报错', async () => {
    const pcm = buildPcm(8)
    handler = () => buildStubResponse({ error_code: 0, data: {} })

    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.matched, false)
    assert.strictEqual(res.body.total, 0)
    assert.strictEqual(requests.length, 2)
  })

  it('网关业务错误码返回 502 且不重试', async () => {
    const pcm = buildPcm(8)
    handler = () => buildStubResponse({ error_code: 40000, data: null })

    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64') })

    assert.strictEqual(res.status, 502)
    assert.strictEqual(res.body.code, 502)
    assert.ok(res.body.message.includes('error_code=40000'))
    assert.strictEqual(requests.length, 1)
  })

  it('传入 userid 时透传 useid', async () => {
    const pcm = buildPcm(4)
    handler = () =>
      buildStubResponse({ error_code: 0, status: 1, data: [sampleHit] })

    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({ pcm: pcm.toString('base64'), userid: 12345 })

    assert.strictEqual(res.status, 200)
    const url = new URL(requests[0].url)
    assert.strictEqual(url.searchParams.get('useid'), '12345')
  })
})
