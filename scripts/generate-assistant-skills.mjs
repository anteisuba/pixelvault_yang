#!/usr/bin/env node
/**
 * 把内置技能（src/features/assistant/skills/builtin/<name>/ 下的 SKILL.md 与 references/）打成一份
 * TS 模块，服务端直接 import（⛔ 运行时读盘：Vercel 打包不一定带上这些文件）。
 * 改了任何一份技能文件就跑：npm run skills:generate。`builtin.generated.test.ts` 守着两边一致。
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stylePrompts } from '../src/features/tutorials/style-prompts.mjs'

// 从仓库根目录跑（npm run / vitest 都是）；⛔ import.meta.url：jsdom 测试环境里它不是 file:。
const ROOT = process.cwd()
export const BUILTIN_DIR = join(ROOT, 'src/features/assistant/skills/builtin')
export const GENERATED_FILE = join(
  ROOT,
  'src/features/assistant/skills/builtin.generated.ts',
)

function filesOf(dir) {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const path = join(dir, entry)
      return statSync(path).isDirectory() ? filesOf(path) : [path]
    })
}

export function readBuiltinSkills(dir = BUILTIN_DIR) {
  return readdirSync(dir)
    .filter((entry) => statSync(join(dir, entry)).isDirectory())
    .sort()
    .map((entry) => {
      const files = Object.fromEntries(
        filesOf(join(dir, entry)).map((path) => [
          relative(join(dir, entry), path).split('\\').join('/'),
          readFileSync(path, 'utf8').replace(/\r\n/g, '\n'),
        ]),
      )
      // Only approved editorial copy. Never bundle private posts, prompts or files.
      if (entry === 'creative-tutorials') {
        const readJson = (file) =>
          JSON.parse(readFileSync(join(ROOT, file), 'utf8'))
        const prompts = readJson('src/features/tutorials/prompts.json')
        const styles = readJson('src/features/tutorials/anime-styles.json')
        const source = 'https://higgsfield.ai/zh/anime-studio'
        files['references/styles.md'] = [
          '按画风或视觉特征选一张卡，读取对应文件再给提示。示意图来自 ' +
            source,
          ...styles.map((s) => {
            const name = [s.zh, s.en, s.ja].join(' / ')
            const file = 'references/style-' + s.id + '.md'
            const { nai, gpt, kling, seedance } = stylePrompts(s)
            files[file] = [
              '## ' + name,
              '画风参考 ' +
                source +
                ' · 练习 /zh/library/tutorials?style=' +
                s.id,
              '以下是 ANTEI 原创适配练习，未实跑。示意图不是这些提示词的产物。保留画法，按需求替换信使、纸飞机和场景。只给用户所需型号。',
              'NAI 5 / 4.5 · 分栏填写',
              '整体 ' + nai[0],
              '角色 ' + nai[1],
              '负向 ' + nai[2],
              'GPT Image · 单幅插画',
              gpt[0],
              '可灵 4.5 Preview · 单镜头，可用自备首帧',
              kling[0],
              'Seedance 2.0 / 2.5 · 按实际版本和时长调整节拍，有参考图时另按界面指明角色和画风来源',
              seedance[0],
            ].join('\n')
            return [name, s.art, file].join(' · ')
          }),
        ].join('\n')
        const { lessons } = readJson('src/messages/common/zh.json').Tutorials
        files['references/exercises.md'] = Object.entries(prompts)
          .map(([key, prompt]) => {
            const { title, input, step, fix } = lessons[key]
            return [`## ${key} · ${title}`, input, step, prompt, fix]
              .filter(Boolean)
              .join('\n')
          })
          .join('\n\n')
      }
      return { dir: entry, files }
    })
}

export function renderBuiltinSkills(dir = BUILTIN_DIR) {
  const skills = readBuiltinSkills(dir)
  return `// ⚠ 生成的文件，⛔ 手改：改 skills/builtin/ 下的文件，再跑 npm run skills:generate。
export const BUILTIN_SKILL_FILES: readonly {
  readonly dir: string
  readonly files: Readonly<Record<string, string>>
}[] = ${JSON.stringify(skills, null, 2)}
`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(GENERATED_FILE, renderBuiltinSkills())
  console.log(`wrote ${relative(ROOT, GENERATED_FILE)}`)
}
