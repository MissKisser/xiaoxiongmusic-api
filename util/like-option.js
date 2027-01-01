/**
 * 读取收藏操作参数，缺省为收藏。
 * @param {unknown} value 请求中的收藏参数
 * @returns {boolean | null} 目标状态，无效值返回 null
 */
const parseLikeOption = (value) => {
  if (value === undefined || value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return null
}

/** @returns 收藏操作参数错误响应 */
const invalidLikeOption = () => ({
  status: 400,
  body: { code: 400, message: 'like 必须为 true 或 false' },
  cookie: [],
})

module.exports = { parseLikeOption, invalidLikeOption }
