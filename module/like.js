// 红心与取消红心歌曲

const createOption = require('../util/option.js')
const { parseLikeOption, invalidLikeOption } = require('../util/like-option')
module.exports = (query, request) => {
  const like = parseLikeOption(query.like)
  if (like === null) return invalidLikeOption()
  const data = {
    alg: 'itembased',
    trackId: query.id,
    like,
    time: '3',
  }
  return request(`/api/radio/like`, data, createOption(query, 'weapi'))
}
