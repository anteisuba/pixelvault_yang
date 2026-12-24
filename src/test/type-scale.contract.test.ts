import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 字号四档的机器门（ui-spec.md §4「字」）：20 / 15 / 13 / 11 = `text-xl` / `text-md` /
 * `text-2sm` / `text-2xs`，字重只有 400 / 600。
 *
 * 名单外的文件一处都不许有；名单是还没改到的存量，只减不增。
 */
const ROOT = join(process.cwd(), 'src')
const OFF_SCALE =
  /(?<![\w-])(?:[a-z0-9-[\]=/&:_.>*]+:)?(?:text-(?:3xs|xs|sm|base|lg|2xl|3xl|4xl)|font-(?:medium|bold))(?![\w-])/

/** 规范自己写明的例外：首页营销域用自己的展示字号。其余例外（手机上 16px 的输入框等）留在名单里。 */
const EXEMPT_DIRS = ['src/components/business/home-v6', 'src/lib/generated']
/** ui-spec §4 `display`（30）：创作首页那一句大字，应用里只这一处。 */
const HOME_LINE =
  'src/features/assistant/components/operator/StudioOperatorHomeLine.tsx'

const BASELINE: string[] = JSON.parse(
  readFileSync(
    join(process.cwd(), 'scripts/ui-standard/type-scale-baseline.json'),
    'utf8',
  ),
)

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      collect(full, out)
      continue
    }
    if (/\.(tsx|ts|css)$/.test(entry) && !/\.test\./.test(entry)) out.push(full)
  }
  return out
}

function isOffScale(file: string): boolean {
  return OFF_SCALE.test(readFileSync(join(process.cwd(), file), 'utf8'))
}

describe('字号四档 · 名单外不许有档外字号和字重', () => {
  const files = collect(ROOT)
    .map((file) => file.replace(`${process.cwd()}/`, ''))
    .filter(
      (file) =>
        file !== HOME_LINE &&
        !EXEMPT_DIRS.some((dir) => file.startsWith(`${dir}/`)),
    )

  it('名单外的文件没有档外的 text-* / font-*', () => {
    const known = new Set(BASELINE)
    expect(
      files.filter((file) => !known.has(file) && isOffScale(file)),
    ).toEqual([])
  })

  it('名单只减不增：名单里的文件都还在、都还有档外用法', () => {
    // 红了：这些文件已经改好或删掉，把它们从 type-scale-baseline.json 里删掉。
    expect(
      BASELINE.filter(
        (file) => !existsSync(join(process.cwd(), file)) || !isOffScale(file),
      ),
    ).toEqual([])
  })
})
