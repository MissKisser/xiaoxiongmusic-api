// 红心与取消红心歌曲- v1

const createOption = require('../util/option.js')
module.exports = (query, request) => {
  const { parseLikeOption, invalidLikeOption } = require('../util/like-option')
  const like = parseLikeOption(query.like)
  if (like === null) return invalidLikeOption()
  const data = {
    trackId: query.id,
    like,
  }
  return request(`/api/song/like`, data, createOption(query, 'eapi', 'v3'))
}
