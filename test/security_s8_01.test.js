const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const tmpToken = path.resolve(os.tmpdir(), 'anonymous_token')
if (!fs.existsSync(tmpToken)) {
  fs.writeFileSync(tmpToken, '', 'utf-8')
}

const axiosPath = require.resolve('axios')
require(axiosPath)
const requestPath = require.resolve('../util/request')
const helperPaths = [
  '../module/register_checktoken_v2',
  '../module/register_checktoken_v3',
  '../module/register_neapikey',
]
helperPaths.forEach((modulePath) => require(modulePath))

const { APP_CONF } = require('../util/config.json')
const createOption = require('../util/option')
const { sanitizeRequestHeaders } = require('../util/security')
const apiModule = require('../module/api')
const cloudsearch = require('../module/cloudsearch')
const album = require('../module/album')
const playlistSubscribe = require('../module/playlist_subscribe')
const { getModulesDefinitions, serveNcmApi } = require('../server')

const withFakeRequest = async (handler) => {
  const savedAxios = require.cache[axiosPath]
  const savedRequest = require.cache[requestPath]
  const captured = []
  const fakeAxios = (settings) => {
    captured.push(settings)
    return Promise.resolve({
      status: 200,
      headers: {},
      data: { code: 200, msg: 'ok' },
    })
  }
  require.cache[axiosPath] = {
    id: axiosPath,
    filename: axiosPath,
    loaded: true,
    exports: { __esModule: true, default: fakeAxios },
  }
  delete require.cache[requestPath]
  try {
    const freshRequest = require('../util/request')
    await handler(freshRequest, captured)
  } finally {
    if (savedAxios) require.cache[axiosPath] = savedAxios
    else delete require.cache[axiosPath]
    if (savedRequest) require.cache[requestPath] = savedRequest
    else delete require.cache[requestPath]
  }
}

const localRequest = (options) =>
  new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        raw += chunk
      })
      res.on('end', () => {
        resolve({ status: res.statusCode, body: raw })
      })
    })
    req.on('error', reject)
    req.end()
  })

describe('S8-01 出站参数隔离', () => {
  it('createOption 忽略 query 的 domain/proxy/realIP/headers/timeout/crypto/checkToken', () => {
    const option = createOption(
      {
        cookie: 'MUSIC_U=dummy',
        domain: 'http://127.0.0.1:9',
        proxy: 'http://127.0.0.1:9',
        realIP: '127.0.0.1',
        headers: { 'X-Test': 'injected' },
        timeout: 60000,
        crypto: 'api',
        checkToken: 'v3',
      },
      'weapi',
    )
    assert.strictEqual(option.crypto, 'weapi')
    assert.strictEqual(option.cookie, 'MUSIC_U=dummy')
    assert.strictEqual(option.checkToken, false)
    for (const key of ['domain', 'proxy', 'realIP', 'headers', 'timeout']) {
      assert.strictEqual(key in option, false)
    }

    const forced = createOption({ checkToken: 'v3' }, 'eapi', 'v2')
    assert.strictEqual(forced.crypto, 'eapi')
    assert.strictEqual(forced.checkToken, 'v2')

    assert.throws(() => createOption({}, 'evil'), /Unsupported crypto/)
  })

  it('请求头仅保留显式白名单', () => {
    const sanitized = sanitizeRequestHeaders({
      'x-nos-token': 'allowed',
      'X-Test': 'blocked',
      Cookie: 'MUSIC_U=dummy',
      Host: '127.0.0.1',
    })
    assert.deepStrictEqual(sanitized, { 'x-nos-token': 'allowed' })
  })

  it('request 固定出站域名并忽略代理、IP、请求头与超时', async () => {
    await withFakeRequest(async (request, captured) => {
      const option = createOption(
        {
          cookie: 'MUSIC_U=dummy',
          domain: 'http://127.0.0.1:9',
          proxy: 'http://127.0.0.1:9',
          realIP: '127.0.0.1',
          headers: {
            'X-Test': 'injected',
            'X-Forwarded-For': '127.0.0.1',
            'x-nos-token': 'allowed',
          },
          timeout: 60000,
          crypto: 'weapi',
        },
        'api',
      )
      const result = await request('/api/test/path', {}, option)
      assert.strictEqual(result.status, 200)
      assert.strictEqual(captured.length, 1)

      const settings = captured[0]
      assert.strictEqual(settings.url, APP_CONF.apiDomain + '/api/test/path')
      assert.strictEqual(settings.proxy, false)
      assert.strictEqual(settings.maxRedirects, 0)
      assert.strictEqual(settings.timeout, undefined)
      assert.strictEqual(settings.url.includes('127.0.0.1'), false)

      const headerNames = Object.keys(settings.headers).map((name) =>
        name.toLowerCase(),
      )
      assert.strictEqual(headerNames.includes('x-test'), false)
      assert.strictEqual(headerNames.includes('x-forwarded-for'), false)
      assert.strictEqual(headerNames.includes('x-real-ip'), false)
      assert.strictEqual(headerNames.includes('x-nos-token'), false)
      assert.ok(String(settings.headers.Cookie).includes('MUSIC_U=dummy'))

      await request(
        '/api/test/voice',
        {},
        {
          ...option,
          headers: {
            'x-nos-token': 'allowed',
            'X-Test': 'injected',
            Host: '127.0.0.1',
          },
        },
      )
      assert.strictEqual(captured.length, 2)
      const moduleHeaders = captured[1].headers
      assert.strictEqual(moduleHeaders['x-nos-token'], 'allowed')
      assert.strictEqual(moduleHeaders['X-Test'], undefined)
      assert.strictEqual(moduleHeaders.Host, undefined)
    })
  })

  it('request 拒绝非白名单域名、非法 crypto 与非法 uri', async () => {
    await withFakeRequest(async (request, captured) => {
      const base = createOption({ cookie: 'MUSIC_U=dummy' }, 'api')

      await assert.rejects(
        () =>
          request(
            '/api/test/path',
            {},
            {
              ...base,
              domain: 'http://127.0.0.1:9',
            },
          ),
        /Invalid request domain/,
      )
      await assert.rejects(
        () =>
          request(
            '/api/test/path',
            {},
            {
              ...base,
              domain: 'https://attacker.example',
            },
          ),
        /Invalid request domain/,
      )
      await assert.rejects(
        () =>
          request(
            '/api/test/path',
            {},
            {
              ...base,
              domain: 'https://interface.music.163.com/extra',
            },
          ),
        /Invalid request domain/,
      )
      await assert.rejects(
        () => request('http://127.0.0.1/', {}, { crypto: 'api' }),
        /Invalid request uri/,
      )
      await assert.rejects(
        () => request('/api/../../latest/meta-data/', {}, { crypto: 'api' }),
        /Invalid request uri/,
      )
      await assert.rejects(
        () => request('/api/%2e%2e/secret', {}, { crypto: 'api' }),
        /Blocked request target/,
      )
      await assert.rejects(
        () => request('/api/test/path', {}, { crypto: 'evil' }),
        /Unsupported crypto/,
      )
      assert.strictEqual(captured.length, 0)

      const scrobbleOption = {
        ...createOption({}, 'eapi'),
        domain: APP_CONF.clDomian,
      }
      await request('/api/feedback/weblog', {}, scrobbleOption)
      assert.strictEqual(captured.length, 1)
      assert.ok(captured[0].url.startsWith(APP_CONF.clDomian + '/eapi/'))
    })
  })

  it('module/api 拒绝任意 uri 且固定 api 加密', async () => {
    const calls = []
    const stubRequest = (uri, data, options) => {
      calls.push({ uri, data, options })
      return Promise.resolve({ status: 200, body: { code: 200 } })
    }

    for (const uri of [
      'http://127.0.0.1:9/api/x',
      '/api/../secret',
      '/api//evil',
      '/weapi/foo',
      undefined,
    ]) {
      const res = await apiModule({ uri, data: {} }, stubRequest)
      assert.strictEqual(res.status, 400)
    }
    assert.strictEqual(calls.length, 0)

    const res = await apiModule(
      {
        uri: '/api/v1/test',
        data: { a: 1 },
        cookie: 'MUSIC_U=dummy',
        crypto: 'weapi',
        domain: 'http://127.0.0.1:9',
        proxy: 'http://127.0.0.1:9',
        realIP: '127.0.0.1',
        headers: { 'X-Test': 'injected' },
        timeout: 60000,
      },
      stubRequest,
    )
    assert.strictEqual(res.status, 200)
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(calls[0].uri, '/api/v1/test')
    assert.strictEqual(calls[0].options.crypto, 'api')
    for (const key of ['domain', 'proxy', 'realIP', 'headers', 'timeout']) {
      assert.strictEqual(key in calls[0].options, false)
    }
  })

  it('正常模块参数与模块指定的加密方式仍可用', async () => {
    const calls = []
    const stubRequest = (uri, data, options) => {
      calls.push({ uri, data, options })
      return Promise.resolve({ status: 200, body: { code: 200 } })
    }
    const hostileQuery = {
      cookie: 'MUSIC_U=dummy',
      domain: 'http://127.0.0.1:9',
      proxy: 'http://127.0.0.1:9',
      realIP: '127.0.0.1',
      headers: { 'X-Test': 'injected' },
      timeout: 60000,
      crypto: 'api',
    }

    const searchRes = await cloudsearch(
      {
        ...hostileQuery,
        keywords: '周杰伦',
        limit: 5,
        offset: 2,
      },
      stubRequest,
    )
    assert.strictEqual(searchRes.status, 200)
    assert.strictEqual(calls[0].uri, '/api/cloudsearch/pc')
    assert.strictEqual(calls[0].data.s, '周杰伦')
    assert.strictEqual(calls[0].data.limit, 5)
    assert.strictEqual(calls[0].data.offset, 2)
    assert.strictEqual(calls[0].options.crypto, '')
    assert.strictEqual(calls[0].options.cookie, 'MUSIC_U=dummy')
    for (const key of ['domain', 'proxy', 'realIP', 'headers', 'timeout']) {
      assert.strictEqual(key in calls[0].options, false)
    }

    const albumRes = await album({ ...hostileQuery, id: 123 }, stubRequest)
    assert.strictEqual(albumRes.status, 200)
    assert.strictEqual(calls[1].uri, '/api/v1/album/123')
    assert.strictEqual(calls[1].options.crypto, 'weapi')

    const subscribeRes = await playlistSubscribe(
      { ...hostileQuery, id: 1, t: 1 },
      stubRequest,
    )
    assert.strictEqual(subscribeRes.status, 200)
    assert.strictEqual(calls[2].uri, '/api/playlist/subscribe')
    assert.strictEqual(calls[2].options.crypto, 'eapi')
    assert.strictEqual(calls[2].options.checkToken, 'v2')
  })

  it('server 路由不暴露 api 模块且正常路由响应结构不变', async () => {
    const special = {
      'daily_signin.js': '/daily_signin',
      'fm_trash.js': '/fm_trash',
      'personal_fm.js': '/personal_fm',
    }
    const defs = await getModulesDefinitions(
      path.join(__dirname, '..', 'module'),
      special,
      false,
    )
    assert.strictEqual(
      defs.some((def) => def.identifier === 'api' || def.route === '/api'),
      false,
    )
    assert.ok(defs.some((def) => def.identifier === 'cloudsearch'))

    let apiCalled = 0
    let receivedQuery = null
    const moduleDefs = [
      {
        identifier: 'api',
        route: '/api',
        module: () => {
          apiCalled++
          return { status: 200, body: { code: 200, hacked: true } }
        },
      },
      {
        identifier: 'safe_echo',
        route: '/safe/echo',
        module: (query) => {
          receivedQuery = query
          return {
            status: 200,
            body: { code: 200, echo: query.id },
          }
        },
      },
    ]
    const app = await serveNcmApi({
      port: '0',
      host: '127.0.0.1',
      moduleDefs,
    })
    try {
      if (!app.server.listening) {
        await new Promise((resolve) => app.server.once('listening', resolve))
      }
      const port = app.server.address().port
      const blocked = await localRequest({
        host: '127.0.0.1',
        port,
        path: '/api?uri=/api/test&crypto=api&domain=http://127.0.0.1:9',
        method: 'GET',
      })
      assert.strictEqual(blocked.status, 404)
      assert.strictEqual(apiCalled, 0)

      const normal = await localRequest({
        host: '127.0.0.1',
        port,
        path:
          '/safe/echo?id=42&domain=http://127.0.0.1:9&proxy=http://127.0.0.1:9' +
          '&realIP=127.0.0.1&timeout=1&headers=%7B%22X-Test%22%3A%221%22%7D',
        method: 'GET',
      })
      assert.strictEqual(normal.status, 200)
      assert.deepStrictEqual(JSON.parse(normal.body), {
        code: 200,
        echo: '42',
      })
      assert.strictEqual(receivedQuery.id, '42')
      for (const key of ['domain', 'proxy', 'realIP', 'timeout', 'headers']) {
        assert.strictEqual(key in receivedQuery, false)
      }
    } finally {
      await new Promise((resolve, reject) => {
        app.server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })
})
