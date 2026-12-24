/**
 * QQ 音乐各返曲模块脏标（Explicit）归一化离线测试
 */

const assert = require('assert')

let originalFetch
let stubRoutes

const buildStubResponse = (data) => ({
  ok: true,
  status: 200,
  json: async () => ({ code: 0, request: { code: 0, data } }),
  text: async () => JSON.stringify(data),
})

const stubRoute = (module, method, data) => {
  stubRoutes[`${module}/${method}`] = data
}

describe('QQ 音乐脏标归一化', () => {
  beforeEach(() => {
    originalFetch = globalThis.fetch
    stubRoutes = {}
    globalThis.fetch = async (url, init) => {
      const urlStr = String(url)
      if (urlStr.includes('fcg_ucc_getcdinfo_byids_cp.fcg')) {
        const data = stubRoutes['web/song_list'] || {}
        return {
          ok: true,
          status: 200,
          text: async () => `jsonCallback(${JSON.stringify(data)})`,
        }
      }
      if (urlStr.includes('/youtu/humming/search')) {
        const data = stubRoutes['humming/search'] || {}
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(data),
          json: async () => data,
        }
      }
      const request = init && init.body ? JSON.parse(init.body).request : {}
      const key = `${(request && request.module) || ''}/${(request && request.method) || ''}`
      return buildStubResponse(stubRoutes[key] || {})
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('search 应识别高亮括号内的 Explicit、title_extra 并省略未命中键', async () => {
    stubRoute('music.search.SearchCgiService', 'DoSearchForQQMusicMobile', {
      meta: { sum: 3 },
      body: {
        item_song: [
          {
            id: 1,
            mid: 'm1',
            name: 'Lose Yourself',
            title: 'Lose Yourself (<em>Explicit</em>)',
            singer: [{ id: 1, mid: 's1', name: 'Eminem' }],
            album: { id: 10, mid: 'a1', name: '8 Mile' },
            interval: 320,
          },
          {
            id: 2,
            mid: 'm2',
            name: 'Track Two',
            title: 'Track Two',
            title_extra: '(Explicit)',
            singer: [{ id: 1, mid: 's1', name: 'Eminem' }],
            album: { id: 10, mid: 'a1', name: '8 Mile' },
            interval: 200,
          },
          {
            id: 3,
            mid: 'm3',
            name: 'Clean Song',
            title: 'Clean Song (Clean)',
            singer: [{ id: 1, mid: 's1', name: 'Eminem' }],
            album: { id: 10, mid: 'a1', name: '8 Mile' },
            interval: 180,
          },
        ],
      },
    })
    const search = require('../platforms/qqmusic/modules/search')
    const res = await search({
      keywords: 'Eminem',
      type: 0,
      page: 1,
      limit: 10,
    })
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.songs[0].name, 'Lose Yourself')
    assert.strictEqual(res.body.songs[0].explicit, true)
    assert.strictEqual(res.body.songs[1].name, 'Track Two')
    assert.strictEqual(res.body.songs[1].explicit, true)
    assert.strictEqual(res.body.songs[2].name, 'Clean Song (Clean)')
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(res.body.songs[2], 'explicit'),
      false,
    )
  })

  it('song_detail 与 song_info 在 name 无后缀而 title 带后缀时应判定脏标', async () => {
    stubRoute('music.pf_song_detail_svr', 'get_song_detail_yqq', {
      track_info: {
        id: 254688207,
        mid: '0028ffYY0yoeRH',
        name: 'Lose Yourself',
        title: 'Lose Yourself (Explicit)',
        singer: [{ id: 4880, mid: '000yDAjj2TE9j8', name: 'Eminem' }],
        album: { name: '8 Mile [Explicit]', mid: '000Gd97J4dV2Wa' },
        interval: 320,
      },
    })
    const songDetail = require('../platforms/qqmusic/modules/song_detail')
    const dRes = await songDetail({ mid: '0028ffYY0yoeRH' })
    assert.strictEqual(dRes.status, 200)
    assert.strictEqual(dRes.body.name, 'Lose Yourself')
    assert.strictEqual(dRes.body.explicit, true)

    const songInfo = require('../platforms/qqmusic/modules/song_info')
    const iRes = await songInfo({ mid: '0028ffYY0yoeRH' })
    assert.strictEqual(iRes.status, 200)
    assert.strictEqual(iRes.body.song.name, 'Lose Yourself')
    assert.strictEqual(iRes.body.song.explicit, true)
  })

  it('playlist_detail 与 user_liked_songs 在 name 无后缀而 title 带后缀时应判定脏标', async () => {
    const row = {
      id: 9,
      mid: 'm9',
      name: 'WAP',
      title: 'WAP (Explicit)',
      singer: [{ id: 2, mid: 's2', name: 'Cardi B' }],
      album: 'WAP',
      interval: 187,
    }
    stubRoute('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
      total_song_num: 1,
      hasmore: 0,
      cdlist: [{ dissname: '测试' }],
      songlist: [row],
    })
    stubRoute('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', {
      dirinfo: { title: '测试' },
    })
    stubRoute('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', {
      v_playlist: [{ tid: 777, dirId: 201 }],
    })
    const playlistDetail = require('../platforms/qqmusic/modules/playlist_detail')
    const pRes = await playlistDetail({ id: '123456' })
    assert.strictEqual(pRes.body.songs[0].name, 'WAP')
    assert.strictEqual(pRes.body.songs[0].explicit, true)

    const liked = require('../platforms/qqmusic/modules/user_liked_songs')
    const lRes = await liked({ cookie: 'qm_keyst=k; qm_str_musicid=12345' })
    assert.strictEqual(lRes.body.songs[0].name, 'WAP')
    assert.strictEqual(lRes.body.songs[0].explicit, true)
  })

  it('album、artist、song_list 应识别脏标并剥离后缀', async () => {
    stubRoute('music.musichallAlbum.AlbumSongList', 'GetAlbumSongList', {
      albumMid: 'alb1',
      totalNum: 1,
      songList: [
        {
          songInfo: {
            id: 11,
            mid: 'm11',
            title: 'Stan (Explicit)',
            singer: [{ id: 1, mid: 's1', name: 'Eminem' }],
            album: { name: 'MMLP', mid: 'alb1' },
            interval: 404,
          },
        },
      ],
    })
    const album = require('../platforms/qqmusic/modules/album')
    const aRes = await album({ mid: 'alb1' })
    assert.strictEqual(aRes.body.songs[0].name, 'Stan')
    assert.strictEqual(aRes.body.songs[0].explicit, true)

    stubRoute('musichall.song_list_server', 'GetSingerSongList', {
      singerMid: 's1',
      totalNum: 1,
      songList: [
        {
          songInfo: {
            id: 12,
            mid: 'm12',
            title: 'Without Me (Explicit)',
            singer: [{ id: 1, mid: 's1', name: 'Eminem' }],
            album: { name: 'TES', mid: 'alb2' },
            interval: 290,
          },
        },
      ],
    })
    stubRoute('music.web_singer_info_svr', 'get_singer_album', {
      list: [],
      total: 0,
    })
    const artist = require('../platforms/qqmusic/modules/artist')
    const arRes = await artist({ mid: 's1', section: 'songs' })
    assert.strictEqual(arRes.body.songs[0].name, 'Without Me')
    assert.strictEqual(arRes.body.songs[0].explicit, true)

    stubRoutes['web/song_list'] = {
      cdlist: [
        {
          dissid: '99',
          dissname: '测试',
          songlist: [
            {
              songid: 13,
              songmid: 'm13',
              songname: 'Rockstar (Explicit)',
              singer: [{ id: 3, mid: 's3', name: 'Post Malone' }],
              albumname: 'b&b',
              albummid: 'alb3',
              interval: 218,
            },
          ],
        },
      ],
    }
    const songList = require('../platforms/qqmusic/modules/song_list')
    const slRes = await songList({ id: '99' })
    assert.strictEqual(slRes.body.list[0].name, 'Rockstar')
    assert.strictEqual(slRes.body.list[0].explicit, true)
  })

  it('daily_recommend 与 songfm 应识别脏标并由卡片透传至曲目', async () => {
    stubRoute('music.ai_track_daily_svr', 'get_daily_track', {
      date: '20261224',
      title: '日推',
      tracks: [
        {
          id: 41,
          mid: 'm41',
          title: 'Humble (Explicit)',
          singer: [{ id: 1, mid: 's1', name: 'Kendrick' }],
          album: { name: 'DAMN', mid: 'a41' },
          interval: 177,
        },
      ],
    })
    const daily = require('../platforms/qqmusic/modules/daily_recommend')
    const drRes = await daily({ cookie: 'qm_keyst=k; qm_str_musicid=12345' })
    assert.strictEqual(drRes.body.songs[0].name, 'Humble')
    assert.strictEqual(drRes.body.songs[0].explicit, true)

    stubRoute('music.recommend.RecommendFeed', 'get_recommend_feed', {
      v_shelf: [
        {
          id: 1,
          title_content: '推荐',
          v_niche: [
            {
              v_card: [
                {
                  id: 51,
                  type: 200,
                  title: 'DNA (Explicit)',
                  subtitle: 'Kendrick',
                },
              ],
            },
          ],
        },
      ],
    })
    stubRoute('music.pf_song_detail_svr', 'get_song_detail_yqq', {
      track_info: {
        id: 51,
        mid: 'm51',
        name: 'DNA',
        singer: [{ id: 1, mid: 's1', name: 'Kendrick' }],
        album: { name: 'DAMN', mid: 'a41' },
        interval: 185,
      },
    })
    const songfm = require('../platforms/qqmusic/modules/songfm')
    const fmRes = await songfm({
      cookie: 'qm_keyst=k; qm_str_musicid=12345',
      limit: 1,
    })
    assert.strictEqual(fmRes.body.songs[0].name, 'DNA')
    assert.strictEqual(fmRes.body.songs[0].explicit, true)
  })

  it('leaderboard 与 leaderboard_detail 应同步处理 songs 与 ranks', async () => {
    const payload = {
      data: {
        title: '热歌榜',
        song: [
          { rank: 1, songId: 21, title: 'Hits (Explicit)', singerName: 'A' },
        ],
      },
      songInfoList: [
        {
          songInfo: {
            id: 21,
            mid: 'm21',
            title: 'Hits (Explicit)',
            singer: [{ id: 1, mid: 's1', name: 'A' }],
            album: { name: 'AL', mid: 'al' },
            interval: 200,
          },
        },
      ],
    }
    stubRoute('musicToplist.ToplistInfoServer', 'GetDetail', payload)
    const lb = require('../platforms/qqmusic/modules/leaderboard')
    const lbDetail = require('../platforms/qqmusic/modules/leaderboard_detail')
    for (const mod of [lb, lbDetail]) {
      const res = await mod({ topid: 26 })
      assert.strictEqual(res.body.songs[0].name, 'Hits')
      assert.strictEqual(res.body.songs[0].explicit, true)
      assert.strictEqual(res.body.ranks[0].title, 'Hits')
      assert.strictEqual(res.body.ranks[0].explicit, true)
    }
  })

  it('audio_match 应剥离 (Explicit) 并保留 (DJ版)', async () => {
    const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')
    stubRoutes['humming/search'] = {
      ret: 0,
      songlist: [
        {
          songid: 61,
          songmid: 'm61',
          songname: b64('Track (Explicit)'),
          singername: b64('Singer'),
          albumname: b64('Album'),
          playtime: 180,
          score: '0.9',
        },
        {
          songid: 62,
          songmid: 'm62',
          songname: b64('海阔天空 (DJ版)'),
          singername: b64('Beyond'),
          albumname: b64('Album'),
          playtime: 200,
          score: '0.8',
        },
      ],
    }
    const audioMatch = require('../platforms/qqmusic/modules/audio_match')
    const res = await audioMatch({ pcm: Buffer.alloc(8000 * 2 * 4), fpType: 5 })
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.results[0].name, 'Track')
    assert.strictEqual(res.body.results[0].explicit, true)
    assert.strictEqual(res.body.results[1].name, '海阔天空 (DJ版)')
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(res.body.results[1], 'explicit'),
      false,
    )
  })
})
