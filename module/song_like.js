// 喜欢歌曲

const createOption = require('../util/option.js')
const { parseLikeOption, invalidLikeOption } = require('../util/like-option')
module.exports = (query, request) => {
  const like = parseLikeOption(query.like)
  if (like === null) return invalidLikeOption()
  const data = {
    trackId: query.id,
    userid: query.uid,
    like,
  }
  return request(`/api/song/like`, data, createOption(query))
}
