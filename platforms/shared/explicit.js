/**
 * 脏标（Explicit）解析与歌名后缀剥离
 *
 * 纯函数模块：不依赖网络与会话状态，供各平台归一化层共用。
 */

/** 支持匹配的末尾括号对（右括号到左括号映射） */
const BRACKET_PAIRS = {
  ')': '(',
  ']': '[',
  '）': '（',
  '】': '【',
}

/** 单个 Explicit 版本标记匹配规则 */
const EXPLICIT_TOKEN = /^explicit(?:\s+version)?$/i

/**
 * 解析文本末尾成对括号内的分段列表（兼容 `|` 组合标签）
 * @param {string} text 原始文本
 * @returns {{ prefix: string, open: string, close: string, parts: string[] } | null} 末尾括号分组；非法或缺失时返回 null
 */
const parseTrailingGroup = (text) => {
  const trimmed = text.trimEnd()
  const close = trimmed.at(-1)
  const open = close ? BRACKET_PAIRS[close] : undefined
  if (!open || !close) return null
  const openIndex = trimmed.lastIndexOf(open)
  if (openIndex < 0) return null
  const inner = trimmed.slice(openIndex + 1, -1)
  if (inner.includes(close)) return null
  return {
    prefix: trimmed.slice(0, openIndex),
    open,
    close,
    parts: inner.split('|').map((part) => part.trim()),
  }
}

/**
 * 判断文本末尾括号内是否包含独立的 Explicit 脏标标记
 * @param {string | null | undefined} text 版本后缀或完整歌名
 * @returns {boolean} 命中 Explicit 标记时返回 true
 */
const isExplicitLabel = (text) => {
  if (typeof text !== 'string' || !text) return false
  const group = parseTrailingGroup(text)
  return group ? group.parts.some((part) => EXPLICIT_TOKEN.test(part)) : false
}

/**
 * 移除歌名末尾括号内的 Explicit 版本标记，保留同括号内的其他标签
 * @param {string | null | undefined} title 歌名
 * @returns {string} 清理后的歌名；未命中时原样返回
 */
const stripExplicitLabel = (title) => {
  const text = typeof title === 'string' ? title : ''
  const group = parseTrailingGroup(text)
  if (!group || !group.parts.some((part) => EXPLICIT_TOKEN.test(part))) {
    return text
  }
  const kept = group.parts.filter((part) => part && !EXPLICIT_TOKEN.test(part))
  if (kept.length === 0) return group.prefix.trim()
  return `${group.prefix}${group.open}${kept.join('|')}${group.close}`.trim()
}

/**
 * 结合额外候选字段判定脏标并返回清洗后的歌名
 * @param {string | null | undefined} rawName 归一化后的原始歌名
 * @param {Array<string | null | undefined>} [candidates] 额外参与判定的字段值
 * @returns {{ name: string, explicit: boolean }} 清洗后的歌名与是否命中脏标
 */
const resolveExplicitTitle = (rawName, candidates = []) => {
  const text = typeof rawName === 'string' ? rawName : ''
  const explicit =
    candidates.some((item) => isExplicitLabel(item)) || isExplicitLabel(text)
  return {
    name: explicit ? stripExplicitLabel(text) : text,
    explicit,
  }
}

module.exports = {
  isExplicitLabel,
  stripExplicitLabel,
  resolveExplicitTitle,
}
