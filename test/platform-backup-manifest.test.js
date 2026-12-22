/**
 * 平台模块备份契约离线测试
 *
 * 校验 spec/platform-modules.json 中的每个模块在本仓都有对应的备份实现，
 * 且 platforms/index.js 的 allPlatformModuleDefs() 能生成契约声明的路由。
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const manifest = require('../spec/platform-modules.json')
const {
  allPlatformModuleDefs,
  PLATFORM_SPECS,
} = require('../platforms/index.js')

/** 本仓根目录 */
const REPO_ROOT = path.resolve(__dirname, '..')

/**
 * 由平台前缀与模块名推导路由
 * @param {string} prefix 平台路由前缀
 * @param {string} module 模块名
 * @returns {string} 完整路由
 */
const routeOf = (prefix, module) => `${prefix}/${module.replace(/_/g, '/')}`

/**
 * 读取平台描述
 * @param {string} platformId 平台标识
 * @returns {{ id: string, prefix: string, label: string } | undefined} 平台描述
 */
const findPlatformSpec = (platformId) =>
  PLATFORM_SPECS.find((spec) => spec.id === platformId)

describe('平台模块备份契约', () => {
  it('契约声明了 qqmusic 与 kugou 两个平台', () => {
    const platformIds = Object.keys(manifest.platforms).sort()
    assert.deepStrictEqual(platformIds, ['kugou', 'qqmusic'])
    for (const platformId of platformIds) {
      const platform = manifest.platforms[platformId]
      const spec = findPlatformSpec(platformId)
      assert.ok(spec, `platforms/index.js 缺少平台 ${platformId}`)
      assert.strictEqual(platform.prefix, spec.prefix)
      assert.ok(
        Array.isArray(platform.modules) && platform.modules.length > 0,
        `${platformId} 模块清单不能为空`,
      )
    }
  })

  for (const [platformId, platform] of Object.entries(manifest.platforms)) {
    describe(`${platformId} 平台`, () => {
      it('条目字段自洽且无重复项', () => {
        const keys = new Set()
        const modules = new Set()
        const routes = new Set()
        for (const item of platform.modules) {
          assert.strictEqual(typeof item.key, 'string')
          assert.strictEqual(typeof item.module, 'string')
          assert.strictEqual(typeof item.route, 'string')
          assert.strictEqual(item.key.replace(/\//g, '_'), item.module)
          assert.strictEqual(item.route, routeOf(platform.prefix, item.module))
          assert.ok(!keys.has(item.key), `重复 key：${item.key}`)
          assert.ok(!modules.has(item.module), `重复 module：${item.module}`)
          assert.ok(!routes.has(item.route), `重复 route：${item.route}`)
          keys.add(item.key)
          modules.add(item.module)
          routes.add(item.route)
        }
      })

      it('每个模块文件存在且导出函数', () => {
        for (const item of platform.modules) {
          const modulePath = path.join(
            REPO_ROOT,
            'platforms',
            platformId,
            'modules',
            `${item.module}.js`,
          )
          assert.ok(
            fs.existsSync(modulePath),
            `缺少备份模块文件：${modulePath}`,
          )
          const exported = require(modulePath)
          assert.strictEqual(
            typeof exported,
            'function',
            `${item.module} 必须导出函数`,
          )
        }
      })

      it('allPlatformModuleDefs() 包含契约声明的全部路由', () => {
        const defs = allPlatformModuleDefs()
        const defsByRoute = new Map(defs.map((def) => [def.route, def]))
        for (const item of platform.modules) {
          const def = defsByRoute.get(item.route)
          assert.ok(def, `allPlatformModuleDefs() 缺少路由：${item.route}`)
          assert.strictEqual(def.identifier, item.module)
          assert.strictEqual(typeof def.module, 'function')
        }
      })
    })
  }
})
