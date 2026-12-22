#!/usr/bin/env node
/**
 * 平台模块备份覆盖检查
 *
 * 对比生产端（PC 与移动端）平台模块注册表与本仓 platforms/<platform>/modules
 * 下的备份模块，输出两端归一化键集合、api 仓模块集合、缺失项与 api 独有项。
 * 客户端键按 "/" → "_" 归一化为模块名；模块名按 "_" → "/" 拼接平台前缀，
 * 与 platforms/index.js 的路由规则一致，仅用于输出展示。
 *
 * 用法：
 *   node scripts/check-platform-backup-coverage.js [--clients-root <dir>]
 */

const fs = require('fs')
const path = require('path')

/** 本仓根目录 */
const REPO_ROOT = path.resolve(__dirname, '..')

/** 默认客户端根目录（本仓上一级） */
const DEFAULT_CLIENTS_ROOT = path.resolve(REPO_ROOT, '..')

/**
 * 平台检查配置
 *
 * prefix 与 platforms/index.js 的 PLATFORM_SPECS 保持一致；
 * registries 中的 file 为相对客户端根目录的注册表路径。
 */
const PLATFORMS = [
  {
    id: 'qqmusic',
    label: 'QQ 音乐',
    prefix: '/qqmusic',
    registries: {
      electron: {
        label: 'PC (electron)',
        file: 'xiaoxiongmusic-electron/electron/main/apis/qqmusic/index.ts',
      },
      capacitor: {
        label: '移动端 (capacitor)',
        file: 'xiaoxiongmusic-capacitor/src/utils/platform/qqmusic/index.ts',
      },
    },
  },
  {
    id: 'kugou',
    label: '酷狗音乐',
    prefix: '/kugou',
    registries: {
      electron: {
        label: 'PC (electron)',
        file: 'xiaoxiongmusic-electron/electron/main/apis/kugou/modules/index.ts',
      },
      capacitor: {
        label: '移动端 (capacitor)',
        file: 'xiaoxiongmusic-capacitor/src/utils/platform/kugou/modules/index.ts',
      },
    },
  },
]

/**
 * 将客户端注册表键归一化为 api 仓模块名
 * @param {string} key 客户端注册表键
 * @returns {string} 归一化模块名
 */
const normalizeClientKey = (key) => key.replace(/\//g, '_')

/**
 * 由平台前缀与模块名推导展示路由
 * @param {string} prefix 平台路由前缀
 * @param {string} module 模块名
 * @returns {string} 完整路由
 */
const routeOf = (prefix, module) => `${prefix}/${module.replace(/_/g, '/')}`

/**
 * 去除源码中的行注释与块注释，保留字符串字面量内容
 * @param {string} source 源码文本
 * @returns {string} 去除注释后的文本
 */
const stripComments = (source) => {
  let result = ''
  let index = 0
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      index += 2
      while (index < source.length && source[index] !== '\n') index++
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (
        index < source.length &&
        !(source[index] === '*' && source[index + 1] === '/')
      ) {
        index++
      }
      index += 2
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      const quote = char
      result += char
      index++
      while (index < source.length) {
        const current = source[index]
        result += current
        index++
        if (current === '\\') {
          if (index < source.length) {
            result += source[index]
            index++
          }
          continue
        }
        if (current === quote) break
      }
      continue
    }
    result += char
    index++
  }
  return result
}

/**
 * 提取 const modules 对象字面量的主体内容
 * @param {string} source 去除注释后的源码
 * @param {string} filePath 注册表路径，用于错误提示
 * @returns {string} 对象体文本（不含最外层花括号）
 */
const extractModulesObjectBody = (source, filePath) => {
  const declaration = /\bconst\s+modules\b/.exec(source)
  if (!declaration) {
    throw new Error(`未在注册表中找到 const modules 声明：${filePath}`)
  }
  let index = declaration.index + declaration[0].length
  while (
    index < source.length &&
    !(source[index] === '=' && source[index + 1] !== '>')
  ) {
    index++
  }
  if (index >= source.length) {
    throw new Error(`未找到 const modules 的赋值语句：${filePath}`)
  }
  index++
  while (index < source.length && source[index] !== '{') index++
  if (index >= source.length) {
    throw new Error(`未找到 const modules 的对象字面量：${filePath}`)
  }
  const start = index + 1
  let depth = 1
  index = start
  while (index < source.length) {
    const char = source[index]
    if (char === '"' || char === "'" || char === '`') {
      const quote = char
      index++
      while (index < source.length) {
        if (source[index] === '\\') {
          index += 2
          continue
        }
        if (source[index] === quote) {
          index++
          break
        }
        index++
      }
      continue
    }
    if (char === '{') depth++
    if (char === '}') {
      depth--
      if (depth === 0) {
        return source.slice(start, index)
      }
    }
    index++
  }
  throw new Error(`const modules 的对象字面量未闭合：${filePath}`)
}

/**
 * 按顶层逗号切分对象体条目
 * @param {string} body 对象体文本
 * @returns {string[]} 条目文本列表
 */
const splitTopLevelEntries = (body) => {
  const entries = []
  let current = ''
  let depth = 0
  let index = 0
  while (index < body.length) {
    const char = body[index]
    if (char === '"' || char === "'" || char === '`') {
      const quote = char
      current += char
      index++
      while (index < body.length) {
        const next = body[index]
        current += next
        index++
        if (next === '\\') {
          if (index < body.length) {
            current += body[index]
            index++
          }
          continue
        }
        if (next === quote) break
      }
      continue
    }
    if (char === '{' || char === '[' || char === '(') depth++
    if (char === '}' || char === ']' || char === ')') depth--
    if (char === ',' && depth === 0) {
      entries.push(current)
      current = ''
      index++
      continue
    }
    current += char
    index++
  }
  if (current.trim() !== '') entries.push(current)
  return entries.map((entry) => entry.trim()).filter((entry) => entry !== '')
}

/**
 * 查找条目中的顶层冒号位置
 * @param {string} entry 条目文本
 * @returns {number} 冒号下标，不存在时返回 -1
 */
const findTopLevelColon = (entry) => {
  let index = 0
  while (index < entry.length) {
    const char = entry[index]
    if (char === '"' || char === "'" || char === '`') {
      const quote = char
      index++
      while (index < entry.length) {
        if (entry[index] === '\\') {
          index += 2
          continue
        }
        if (entry[index] === quote) {
          index++
          break
        }
        index++
      }
      continue
    }
    if (char === ':') return index
    index++
  }
  return -1
}

/**
 * 解析条目键名，支持标识符与带引号字符串
 * @param {string} rawKey 键名原文
 * @param {string} filePath 注册表路径
 * @returns {string} 键名
 */
const parseEntryKey = (rawKey, filePath) => {
  const key = rawKey.trim()
  if (
    key.length >= 2 &&
    (key[0] === '"' || key[0] === "'" || key[0] === '`') &&
    key[key.length - 1] === key[0]
  ) {
    return key.slice(1, -1)
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(key)) {
    throw new Error(`无法解析注册表键名 "${key}"：${filePath}`)
  }
  return key
}

/**
 * 解析客户端注册表中的模块键列表
 * @param {string} source 注册表源码
 * @param {string} filePath 注册表路径，用于错误提示
 * @returns {string[]} 客户端键列表（保持声明顺序）
 */
const parseRegistryKeys = (source, filePath) => {
  const body = extractModulesObjectBody(stripComments(source), filePath)
  const keys = []
  for (const entry of splitTopLevelEntries(body)) {
    if (entry.startsWith('...')) {
      throw new Error(`注册表不支持展开语法 "${entry}"：${filePath}`)
    }
    const colon = findTopLevelColon(entry)
    if (colon === -1) {
      keys.push(parseEntryKey(entry, filePath))
      continue
    }
    const rawKey = entry.slice(0, colon)
    const value = entry.slice(colon + 1).trim()
    if (value === '') {
      throw new Error(`注册表条目 "${entry}" 缺少取值：${filePath}`)
    }
    keys.push(parseEntryKey(rawKey, filePath))
  }
  return keys
}

/**
 * 列出 api 仓某平台的备份模块名
 * @param {string} platformId 平台标识
 * @returns {string[]} 模块名列表（已排序）
 */
const listApiModules = (platformId) => {
  const modulesDir = path.join(REPO_ROOT, 'platforms', platformId, 'modules')
  if (!fs.existsSync(modulesDir)) {
    throw new Error(`api 仓模块目录不存在：${modulesDir}`)
  }
  return fs
    .readdirSync(modulesDir)
    .filter((file) => file.endsWith('.js'))
    .map((file) => file.replace(/\.js$/i, ''))
    .sort()
}

/**
 * 解析命令行参数
 * @param {string[]} argv 命令行参数（不含 node 与脚本路径）
 * @returns {{ clientsRoot: string, help: boolean }} 解析结果
 */
const parseArgs = (argv) => {
  let clientsRoot = DEFAULT_CLIENTS_ROOT
  let help = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--clients-root') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) {
        throw new Error('参数 --clients-root 需要一个目录路径')
      }
      clientsRoot = path.resolve(process.cwd(), value)
      index++
      continue
    }
    if (arg.startsWith('--clients-root=')) {
      const value = arg.slice('--clients-root='.length)
      if (!value) {
        throw new Error('参数 --clients-root 需要一个目录路径')
      }
      clientsRoot = path.resolve(process.cwd(), value)
      continue
    }
    throw new Error(`未知参数：${arg}`)
  }
  return { clientsRoot, help }
}

/**
 * 校验客户端根目录及全部注册表路径存在
 * @param {string} clientsRoot 客户端根目录
 * @returns {void}
 */
const assertClientPaths = (clientsRoot) => {
  const problems = []
  if (!fs.existsSync(clientsRoot)) {
    problems.push(`客户端根目录不存在：${clientsRoot}`)
  } else {
    for (const platform of PLATFORMS) {
      for (const registry of Object.values(platform.registries)) {
        const filePath = path.join(clientsRoot, registry.file)
        if (!fs.existsSync(filePath)) {
          problems.push(
            `找不到 ${platform.label} 的 ${registry.label} 注册表：${filePath}`,
          )
        }
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(problems.join('\n'))
  }
}

/**
 * 计算单个平台的备份覆盖情况
 * @param {object} platform 平台配置
 * @param {string} clientsRoot 客户端根目录
 * @returns {object} 覆盖结果
 */
const inspectPlatform = (platform, clientsRoot) => {
  const registries = {}
  for (const [clientId, registry] of Object.entries(platform.registries)) {
    const filePath = path.join(clientsRoot, registry.file)
    const source = fs.readFileSync(filePath, 'utf8')
    const keys = parseRegistryKeys(source, filePath)
    registries[clientId] = {
      label: registry.label,
      keys: [...new Set(keys.map(normalizeClientKey))].sort(),
    }
  }

  const electronKeys = new Set(registries.electron.keys)
  const capacitorKeys = new Set(registries.capacitor.keys)
  const productionUnion = [
    ...new Set([...electronKeys, ...capacitorKeys]),
  ].sort()
  const apiModules = listApiModules(platform.id)
  const apiSet = new Set(apiModules)
  const productionSet = new Set(productionUnion)

  return {
    platform,
    registries,
    productionUnion,
    apiModules,
    missing: productionUnion.filter((module) => !apiSet.has(module)),
    apiOnly: apiModules.filter((module) => !productionSet.has(module)),
    electronOnly: registries.electron.keys.filter(
      (module) => !capacitorKeys.has(module),
    ),
    capacitorOnly: registries.capacitor.keys.filter(
      (module) => !electronKeys.has(module),
    ),
  }
}

/**
 * 打印检查报告
 * @param {object[]} results 各平台覆盖结果
 * @returns {number} 退出码：存在缺失时为 1，否则为 0
 */
const printReport = (results) => {
  let totalMissing = 0
  for (const result of results) {
    const { platform } = result
    console.log(`[${platform.id}] ${platform.label}（前缀 ${platform.prefix}）`)
    for (const client of Object.values(result.registries)) {
      console.log(
        `  ${client.label} 注册表归一化键集合（${client.keys.length}）：`,
      )
      console.log(`    ${client.keys.join(', ') || '（空）'}`)
    }
    console.log(
      `  两端差异（仅信息）：PC 独有 ${
        result.electronOnly.join(', ') || '无'
      }；移动端独有 ${result.capacitorOnly.join(', ') || '无'}`,
    )
    console.log(
      `  生产端并集（${result.productionUnion.length}）：${result.productionUnion.join(
        ', ',
      )}`,
    )
    console.log(
      `  api 仓模块集合（${result.apiModules.length}）：${result.apiModules.join(
        ', ',
      )}`,
    )
    if (result.missing.length > 0) {
      console.log(`  缺失项（${result.missing.length}）：`)
      for (const module of result.missing) {
        console.log(`    - ${module} → ${routeOf(platform.prefix, module)}`)
      }
    } else {
      console.log('  缺失项（0）：无')
    }
    if (result.apiOnly.length > 0) {
      console.log(`  api 独有项（${result.apiOnly.length}，仅信息提示）：`)
      for (const module of result.apiOnly) {
        console.log(`    - ${module} → ${routeOf(platform.prefix, module)}`)
      }
    } else {
      console.log('  api 独有项（0）：无')
    }
    const covered = result.productionUnion.length - result.missing.length
    console.log(`  覆盖：${covered}/${result.productionUnion.length}`)
    console.log('')
    totalMissing += result.missing.length
  }
  if (totalMissing > 0) {
    console.log(`结果：存在 ${totalMissing} 个缺失备份模块`)
    return 1
  }
  console.log('结果：生产端模块已全部覆盖')
  return 0
}

/**
 * 执行覆盖检查
 * @param {string} clientsRoot 客户端根目录
 * @returns {number} 退出码：存在缺失时为 1，否则为 0
 */
const run = (clientsRoot) => {
  assertClientPaths(clientsRoot)
  console.log('平台模块备份覆盖检查')
  console.log(`api 仓根目录：${REPO_ROOT}`)
  console.log(`客户端根目录：${clientsRoot}`)
  console.log(
    '规则：客户端键 "/" → "_" 归一化为模块名；模块名 "_" → "/" 并拼接平台前缀得到路由',
  )
  console.log('')
  const results = PLATFORMS.map((platform) =>
    inspectPlatform(platform, clientsRoot),
  )
  return printReport(results)
}

/**
 * 打印命令行用法
 * @returns {void}
 */
const printUsage = () => {
  console.log(
    '用法：node scripts/check-platform-backup-coverage.js [--clients-root <dir>]',
  )
}

if (require.main === module) {
  try {
    const { clientsRoot, help } = parseArgs(process.argv.slice(2))
    if (help) {
      printUsage()
      process.exitCode = 0
    } else {
      process.exitCode = run(clientsRoot)
    }
  } catch (error) {
    console.error(`[错误] ${error.message}`)
    process.exitCode = 2
  }
}

module.exports = {
  PLATFORMS,
  normalizeClientKey,
  routeOf,
  stripComments,
  extractModulesObjectBody,
  parseRegistryKeys,
  parseArgs,
}
