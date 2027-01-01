/**
 * 酷狗各返曲模块与删歌兜底脏标（Explicit）离线测试
 */

const assert = require('assert')

let originalFetch
let handler

const buildJsonResponse = (body) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(body),
  json: async () => body,
})

describe('酷狗脏标归一化', () => {
  beforeEach(() => {
    originalFetch = globalThis.fetch
    handler = () => ({})
    globalThis.fetch = async (url, init) => {
      const result = await handler(String(url), init)
      return buildJsonResponse(result)
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('search 应基于 songname_suffix 标脏并剥离，且不展开 group 变体', async () => {
    handler = () => ({
      status: 1,
      errcode: 0,
      data: {
        total: 2,
        info: [
          {
            audio_id: 1,
            hash: 'H1',
            songname: 'The Monster (Explicit)',
            singername: 'Eminem',
            album_name: 'MMLP2',
            album_id: '8502696',
            duration: 250,
            filesize: 4000000,
            trans_param: { songname_suffix: '(Explicit)' },
            group: [
              {
                audio_id: 2,
                hash: 'H2',
                songname: 'The Monster (Clean)',
                singername: 'Eminem',
                duration: 250,
                filesize: 4000000,
              },
            ],
          },
          {
            audio_id: 3,
            hash: 'H3',
            songname: 'The Monster (DJ版)',
            singername: 'Eminem',
            duration: 250,
            filesize: 4000000,
            trans_param: { songname_suffix: '(DJ版)' },
          },
        ],
      },
    })
    const search = require('../platforms/kugou/modules/search')
    const res = await search({
      keywords: 'The Monster',
      type: 0,
      page: 1,
      limit: 10,
    })
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.songs.length, 2)
    assert.strictEqual(res.body.songs[0].name, 'The Monster')
    assert.strictEqual(res.body.songs[0].explicit, true)
    assert.strictEqual(res.body.songs[1].name, 'The Monster (DJ版)')
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(res.body.songs[1], 'explicit'),
      false,
    )
  })

  it('leaderboard_detail 应同步处理 songs 与 ranks', async () => {
    handler = (url) => {
      if (url.includes('/rank/info')) return { data: { rankname: 'TOP500' } }
      return {
        data: {
          total: 1,
          info: [
            {
              audio_id: 10,
              album_audio_id: 100,
              hash: 'HR1',
              songname: 'Hits (Explicit)',
              authors: [{ author_id: 1, author_name: 'A' }],
              duration: 200,
              filesize: 3200000,
              sort: 1,
              trans_param: { songname_suffix: '(Explicit)' },
            },
          ],
        },
      }
    }
    const lb = require('../platforms/kugou/modules/leaderboard_detail')
    const res = await lb({ rankid: 8888 })
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.songs[0].name, 'Hits')
    assert.strictEqual(res.body.songs[0].explicit, true)
    assert.strictEqual(res.body.ranks[0].title, 'Hits')
    assert.strictEqual(res.body.ranks[0].explicit, true)
  })

  it('playlist 与 playlist_detail 应剥离歌名末尾 Explicit', async () => {
    handler = (url) => {
      if (url.includes('/special/info')) {
        return {
          data: { specialid: 99, specialname: '测试歌单', songcount: 2 },
        }
      }
      if (url.includes('/special/song')) {
        return {
          data: {
            total: 2,
            info: [
              {
                audio_id: 11,
                album_audio_id: 111,
                hash: 'HP1',
                filename: 'Eminem - Stan (Explicit)',
                songname: 'Stan (Explicit)',
                duration: 400,
                filesize: 4000000,
                trans_param: { songname_suffix: '(Explicit)' },
              },
              {
                audio_id: 12,
                album_audio_id: 112,
                hash: 'HP2',
                filename: 'Eminem - Mockingbird',
                songname: 'Mockingbird',
                duration: 250,
                filesize: 4000000,
              },
            ],
          },
        }
      }
      if (url.includes('/v4/get_list_all_file')) {
        return {
          error_code: 0,
          data: {
            count: 1,
            info: [
              {
                hash: 'HP3',
                name: 'Eminem - Venom (Explicit).mp3',
                mixsongid: 113,
                fileid: 901,
                singerinfo: [{ id: 7, name: 'Eminem' }],
                trans_param: { songname_suffix: '(Explicit)' },
              },
            ],
          },
        }
      }
      return { error_code: 0, data: [] }
    }
    const playlist = require('../platforms/kugou/modules/playlist')
    const res = await playlist({ id: '99' })
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.songs[0].name, 'Stan')
    assert.strictEqual(res.body.songs[0].explicit, true)
    assert.strictEqual(res.body.songs[1].name, 'Mockingbird')
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(res.body.songs[1], 'explicit'),
      false,
    )

    const playlistDetail = require('../platforms/kugou/modules/playlist_detail')
    const dRes = await playlistDetail({
      id: '12345',
      session: { token: 't', userid: '1', dfid: 'd' },
    })
    assert.strictEqual(dRes.status, 200)
    assert.strictEqual(dRes.body.songs[0].name, 'Venom')
    assert.strictEqual(dRes.body.songs[0].explicit, true)
  })

  it('songfm Feed 与主题池应识别 trans_param.songname_suffix', async () => {
    handler = (url) => {
      if (url.includes('/genesisapi/v1/newepoch_song_rec/feed')) {
        return {
          error_code: 0,
          data: {
            list: [
              {
                song_extra: {
                  base_info: {
                    audio_id: 41,
                    album_audio_id: 411,
                    songname: 'Feed Song (Explicit)',
                  },
                  audio_info: { hash: 'HF1', filesize: 3000000 },
                  copyright: {
                    trans_param: { songname_suffix: '(Explicit)' },
                  },
                },
              },
            ],
          },
        }
      }
      if (
        url.includes('/everydayrec.service/v1/mul_theme_category_recommend')
      ) {
        return {
          error_code: 0,
          data: {
            all_theme_detail_list: [{ id: 1 }],
            theme_list: [
              {
                theme_detail: { id: 1 },
                song_list: [
                  {
                    songid: 42,
                    album_audio_id: 412,
                    hash_128: 'HP42',
                    filesize_128: 3000000,
                    songname: 'Pool Song (Explicit)',
                    trans_param: { songname_suffix: '(Explicit)' },
                  },
                ],
              },
            ],
          },
        }
      }
      return { error_code: 0, data: {} }
    }
    const songfm = require('../platforms/kugou/modules/songfm')
    const res = await songfm({
      limit: 2,
      session: { token: 't', userid: '1', dfid: 'd' },
    })
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.songs[0].name, 'Feed Song')
    assert.strictEqual(res.body.songs[0].explicit, true)
    assert.strictEqual(res.body.songs[1].name, 'Pool Song')
    assert.strictEqual(res.body.songs[1].explicit, true)
  })

  it('artist 与 album（Gateway）应识别 trans_param.songname_suffix 与 audio_name', async () => {
    handler = (url) => {
      if (url.includes('/kmr/v3/author')) {
        return { error_code: 0, data: { author_id: 7, author_name: 'Eminem' } }
      }
      if (url.includes('/kmr/v1/audio_group/author')) {
        return {
          error_code: 0,
          total: 1,
          data: [
            {
              audio_id: 21,
              album_audio_id: 211,
              hash_128: 'HA1',
              audio_name: 'Stan (Explicit)',
              authors: [{ author_id: 7, author_name: 'Eminem' }],
              trans_param: { songname_suffix: '(Explicit)' },
            },
          ],
        }
      }
      if (url.includes('/kmr/v1/author/albums')) {
        return { error_code: 0, total: 0, data: [] }
      }
      if (url.includes('/kmr/v2/albums')) {
        return {
          error_code: 0,
          data: [
            { album_id: 55, album_name: 'Test Album', author_name: 'Eminem' },
          ],
        }
      }
      if (url.includes('/v1/album_audio/lite')) {
        return {
          error_code: 0,
          total: 1,
          data: [
            {
              base: {
                audio_id: 31,
                album_audio_id: 311,
                audio_name: 'Lose Yourself (Explicit)',
              },
              audio_info: { hash_128: 'HALB1' },
              authors: [{ author_id: 7, author_name: 'Eminem' }],
              trans_param: { songname_suffix: '(Explicit)' },
            },
          ],
        }
      }
      return { error_code: 0, data: {} }
    }
    const artist = require('../platforms/kugou/modules/artist')
    const arRes = await artist({ id: '7' })
    assert.strictEqual(arRes.status, 200)
    assert.strictEqual(arRes.body.songs[0].name, 'Stan')
    assert.strictEqual(arRes.body.songs[0].explicit, true)

    const album = require('../platforms/kugou/modules/album')
    const alRes = await album({ id: '55' })
    assert.strictEqual(alRes.status, 200)
    assert.strictEqual(alRes.body.songs[0].name, 'Lose Yourself')
    assert.strictEqual(alRes.body.songs[0].explicit, true)
  })

  it('audio_match 应识别 trans_param.songname_suffix 并剥离', async () => {
    handler = () => ({
      error_code: 0,
      data: [
        {
          songname: 'Booty Shake (Explicit)',
          singername: 'Max Vangeli',
          songid: '27394260',
          ori_mixsongid: 927102394,
          hash_128: 'H128',
          filesize_128: 2497576,
          timelength_128: 156000,
          trans_param: { songname_suffix: '(Explicit)' },
          FpHit: 58,
          PeakHit: 223,
          hit: 281,
          similary: '0.000',
        },
      ],
    })
    const audioMatch = require('../platforms/kugou/modules/audio_match')
    const res = await audioMatch({ pcm: Buffer.alloc(8000 * 2 * 4) })
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.body.results[0].name, 'Booty Shake')
    assert.strictEqual(res.body.results[0].explicit, true)
  })

  it('按 fileid 删歌后，等待目标条目实际从读回列表消失', async () => {
    let readCount = 0
    handler = (url) => {
      if (url.includes('/v4/delete_songs')) return { error_code: 0, status: 1 }
      if (url.includes('/v4/get_list_all_file')) {
        const info = ++readCount < 3 ? [{ fileid: 777, hash: 'TEST_HASH' }] : []
        return { error_code: 0, data: { count: info.length, info } }
      }
      assert.fail('意外的酷狗请求')
    }
    const playlistTracks = require('../platforms/kugou/modules/playlist_tracks')
    const result = await playlistTracks({
      cookie: 'token=test_token; userid=123',
      id: 123,
      op: 'del',
      songs: [{ hash: 'TEST_HASH', fileid: 777 }],
    })
    assert.strictEqual(result.status, 200)
    assert.strictEqual(result.body.count, 0)
    assert.strictEqual(readCount, 3)
  })

  it('playlist_tracks 删歌兜底应在歌名带或不带 (Explicit) 时均能匹配', async () => {
    let deleted = false
    let deletedFileIds = null
    handler = (url, init) => {
      if (url.includes('/v4/get_list_all_file')) {
        if (!deleted) {
          return {
            error_code: 0,
            data: {
              count: 1,
              info: [
                {
                  hash: 'ORIG_HASH',
                  mixsongid: 999,
                  fileid: 777,
                  name: 'Eminem - Venom (Explicit).mp3',
                  singername: 'Eminem',
                },
              ],
            },
          }
        }
        return { error_code: 0, data: { count: 0, info: [] } }
      }
      if (url.includes('/v4/delete_songs')) {
        const body = init && init.body ? JSON.parse(init.body) : {}
        deletedFileIds = body.data
        deleted = true
        return { error_code: 0, status: 1 }
      }
      return { error_code: 0, status: 1, data: {} }
    }
    const playlistTracks = require('../platforms/kugou/modules/playlist_tracks')
    const res = await playlistTracks({
      op: 'del',
      listid: '123',
      session: { token: 't', userid: '1', dfid: 'd' },
      songs: [
        { hash: 'DIFF_HASH', name: 'Venom', artists: [{ name: 'Eminem' }] },
      ],
    })
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(deletedFileIds, [{ fileid: 777 }])
  })
})
