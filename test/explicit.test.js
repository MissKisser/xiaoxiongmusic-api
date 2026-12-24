/**
 * 脏标（Explicit）解析与歌名剥离纯函数测试
 */

const assert = require('assert')
const {
  isExplicitLabel,
  stripExplicitLabel,
  resolveExplicitTitle,
} = require('../platforms/shared/explicit')

describe('shared/explicit', () => {
  describe('isExplicitLabel', () => {
    it('应识别四种成对括号内的 Explicit 与 Explicit Version', () => {
      assert.strictEqual(isExplicitLabel('(Explicit)'), true)
      assert.strictEqual(isExplicitLabel(' (Explicit)  '), true)
      assert.strictEqual(isExplicitLabel('[Explicit]'), true)
      assert.strictEqual(isExplicitLabel('（Explicit）'), true)
      assert.strictEqual(isExplicitLabel('【Explicit】'), true)
      assert.strictEqual(isExplicitLabel('(explicit version)'), true)
      assert.strictEqual(isExplicitLabel('Song [EXPLICIT   VERSION]'), true)
    })

    it('应识别 | 组合标签中的 Explicit 分段', () => {
      assert.strictEqual(isExplicitLabel('Peaches (Remix|Explicit)'), true)
      assert.strictEqual(isExplicitLabel('Track [Explicit | Live]'), true)
      assert.strictEqual(isExplicitLabel('Track (Clean | Remix)'), false)
    })

    it('不应误判非 Explicit、无括号、非末尾或畸形括号', () => {
      assert.strictEqual(isExplicitLabel(''), false)
      assert.strictEqual(isExplicitLabel(null), false)
      assert.strictEqual(isExplicitLabel(undefined), false)
      assert.strictEqual(isExplicitLabel('Explicit'), false)
      assert.strictEqual(isExplicitLabel('(Clean)'), false)
      assert.strictEqual(isExplicitLabel('(Explicit Remix)'), false)
      assert.strictEqual(isExplicitLabel('海阔天空 (DJ版)'), false)
      assert.strictEqual(isExplicitLabel('Song (Explicit) [Live]'), false)
      assert.strictEqual(isExplicitLabel('Song [Explicit)'), false)
      assert.strictEqual(isExplicitLabel('Song [Explicit (Remix]'), false)
      assert.strictEqual(isExplicitLabel('Song (Explicit))'), false)
    })
  })

  describe('stripExplicitLabel', () => {
    it('应剥离末尾独立的 Explicit 标记并去除多余空白', () => {
      assert.strictEqual(
        stripExplicitLabel('Lose Yourself (Explicit)'),
        'Lose Yourself',
      )
      assert.strictEqual(
        stripExplicitLabel('Lose Yourself (Explicit Version)'),
        'Lose Yourself',
      )
      assert.strictEqual(stripExplicitLabel(' 歌名 （Explicit） '), '歌名')
      assert.strictEqual(stripExplicitLabel('歌名【Explicit】'), '歌名')
    })

    it('应保留同一括号内的其他 | 标签并清理空分段', () => {
      assert.strictEqual(
        stripExplicitLabel('Peaches (Remix|Explicit)'),
        'Peaches (Remix)',
      )
      assert.strictEqual(
        stripExplicitLabel('Track (Explicit | Live)'),
        'Track (Live)',
      )
      assert.strictEqual(stripExplicitLabel('Track (Explicit | )'), 'Track')
    })

    it('未命中或空值时应原样返回', () => {
      assert.strictEqual(
        stripExplicitLabel('海阔天空 (DJ版)'),
        '海阔天空 (DJ版)',
      )
      assert.strictEqual(stripExplicitLabel('歌名'), '歌名')
      assert.strictEqual(
        stripExplicitLabel('Song (Explicit) [Live]'),
        'Song (Explicit) [Live]',
      )
      assert.strictEqual(stripExplicitLabel(null), '')
      assert.strictEqual(stripExplicitLabel(undefined), '')
    })
  })

  describe('resolveExplicitTitle', () => {
    it('任一候选命中时应标记 explicit 并剥离原始歌名', () => {
      assert.deepStrictEqual(
        resolveExplicitTitle('Lose Yourself', [
          undefined,
          'Lose Yourself (Explicit)',
        ]),
        { name: 'Lose Yourself', explicit: true },
      )
      assert.deepStrictEqual(
        resolveExplicitTitle('The Monster (Explicit)', ['(Explicit)']),
        { name: 'The Monster', explicit: true },
      )
      assert.deepStrictEqual(
        resolveExplicitTitle('The Monster', ['(Explicit)']),
        { name: 'The Monster', explicit: true },
      )
    })

    it('全部未命中时应返回 explicit: false 且保留原名', () => {
      assert.deepStrictEqual(
        resolveExplicitTitle('海阔天空 (DJ版)', ['(DJ版)']),
        { name: '海阔天空 (DJ版)', explicit: false },
      )
      assert.deepStrictEqual(resolveExplicitTitle(undefined, [null]), {
        name: '',
        explicit: false,
      })
    })
  })
})
