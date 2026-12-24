import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  STUDIO_COMPOSER_CARD_CLASS,
  STUDIO_COMPOSER_CARD_RESPONSIVE_CLASS,
  STUDIO_MOBILE_COMPOSER_CARD_CLASS,
} from './studio-composer-card'

describe('输入卡 · 暗房', () => {
  it('卡和 fill 同色，所以卡里的浅灰药丸升一档：三份外框都带 `float-surface`', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8')
    const [, selectors, rules] =
      css.match(/\.dark\s+:where\(([^{]*)\)\s*\{([^}]*)\}/) ?? []
    expect(selectors).toContain('.float-surface')
    expect(rules).toContain('--muted: var(--secondary)')
    for (const card of [
      STUDIO_COMPOSER_CARD_CLASS,
      STUDIO_MOBILE_COMPOSER_CARD_CLASS,
      STUDIO_COMPOSER_CARD_RESPONSIVE_CLASS,
    ])
      expect(card.split(' ')).toContain('float-surface')
  })

  it('浮层里点开的药丸和没点开的分得开，至少和素档一样明显', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8')
    const dark = css.match(/\n\.dark \{([\s\S]*?)\n\}/)?.[1] ?? ''
    const light = css.match(/\n:root \{([\s\S]*?)\n\}/)?.[1] ?? ''
    const rules = css.match(/\.dark\s+:where\([^{]*\)\s*\{([^}]*)\}/)?.[1] ?? ''
    const hex = (block: string, token: string) =>
      block.match(new RegExp(`${token}: (#[0-9a-f]{6});`))?.[1] ?? ''
    /** 浮层那一段把这个 token 指到哪，就去暗房那一段取它的值。 */
    const raised = (token: string) =>
      hex(dark, rules.match(new RegExp(`${token}: var\\((--[\\w-]+)\\)`))![1])
    const contrast = (a: string, b: string) => {
      const [x, y] = [a, b].map((color) => {
        const [r, g, blue] = [1, 3, 5]
          .map((at) => parseInt(color.slice(at, at + 2), 16) / 255)
          .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r + 0.7152 * g + 0.0722 * blue
      })
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
    }
    expect(
      contrast(raised('--fill-strong'), raised('--muted')),
    ).toBeGreaterThanOrEqual(
      contrast(hex(light, '--fill-strong'), hex(light, '--muted')),
    )
  })
})
