const assert = require('assert')

for (const route of ['like', 'song_like']) {
  describe(`网易云 ${route} 的收藏参数`, () => {
    const likeSong = require(`../module/${route}`)

    for (const value of [false, 'false', true, 'true', undefined]) {
      it(`按原意传递 ${String(value)}`, async () => {
        const query = { id: '123', uid: '456', like: value }
        const response = { status: 200, body: { code: 200 }, cookie: [] }
        const result = await likeSong(query, (url, data, option) => {
          assert.strictEqual(url, '/api/song/like')
          assert.strictEqual(option.crypto, 'eapi')
          assert.strictEqual(option.checkToken, 'v3')
          assert.strictEqual(data.like, value !== false && value !== 'false')
          assert.strictEqual(data.trackId, '123')
          return response
        })
        assert.strictEqual(result, response)
        assert.strictEqual(query.like, value)
      })
    }

    it('拒绝无法识别的操作值，避免误收藏', async () => {
      const result = await likeSong({ id: '123', like: 'invalid' }, () => {
        assert.fail('不能调用上游')
      })
      assert.strictEqual(result.status, 400)
    })

    it('原样保留上游拒绝，不重复提交流程', async () => {
      const rejection = { status: 200, body: { code: -460 } }
      let count = 0
      await assert.rejects(
        async () =>
          likeSong({ id: '123', like: false }, async () => {
            count++
            throw rejection
          }),
        (error) => error === rejection,
      )
      assert.strictEqual(count, 1)
    })
  })
}
