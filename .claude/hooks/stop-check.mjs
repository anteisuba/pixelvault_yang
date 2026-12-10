#!/usr/bin/env node
// Claude Code Stop hook：结束前跑定向检查，不过就挡住结束，把报错交回给 agent。
//
// - 范围与 .husky/pre-push 一致：相对 origin/main 的改动（含未提交、未跟踪）里有代码才跑，
//   依次 tsc → 改动文件 eslint → 相关 vitest（node + dom；int 只在 CI 跑，本机 PGlite 起不来）。
// - 指纹缓存：代码改动和上次通过时一样就直接放行，纯问答的回合不花时间。
// - 防死循环：同一份改动已挡过一次且 agent 没再改，就放行并提示用户，不反复挡。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'

const CODE_RE =
  /^(src\/|prisma\/|e2e\/.*\.ts$|[^/]*\.config\.(ts|mjs)$|tsconfig\.json$|package(-lock)?\.json$)/
const FULL_TEST_RE =
  /^(package(-lock)?\.json|vitest\.config\.ts|tsconfig\.json)$/
const LINT_RE = /^src\/.*\.(ts|tsx)$/
const MAX_REASON = 8000

let input = {}
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}')
} catch {
  // 读不到输入也照常检查
}

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: '0', CI: '1' },
  })
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}
const git = (args, cwd) => {
  const r = run('git', args, cwd)
  return r.ok ? r.out.trim() : ''
}
const lines = (s) => s.split(/\r?\n/).filter(Boolean)

const root = git(['rev-parse', '--show-toplevel'], input.cwd || process.cwd())
if (!root) process.exit(0)

const base = git(['merge-base', 'HEAD', 'origin/main'], root)
const tracked = base
  ? lines(git(['diff', '--name-only', '--diff-filter=ACMR', base], root))
  : lines(git(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD'], root))
const untracked = lines(
  git(['ls-files', '--others', '--exclude-standard'], root),
)
const changed = [...new Set([...tracked, ...untracked])].filter((f) =>
  existsSync(join(root, f)),
)
const code = changed.filter((f) => CODE_RE.test(f))
if (code.length === 0) process.exit(0)

// 指纹：HEAD + 代码区 diff + 未跟踪代码文件的大小与修改时间
const hash = createHash('sha1')
hash.update(git(['rev-parse', 'HEAD'], root))
// 用目录 pathspec，不逐个列文件，免得改动多时撞 Windows 命令行长度上限
const CODE_PATHSPEC = [
  'src',
  'prisma',
  'e2e',
  ':(glob)*.config.ts',
  ':(glob)*.config.mjs',
  'tsconfig.json',
  'package.json',
  'package-lock.json',
]
hash.update(git(['diff', base || 'HEAD', '--', ...CODE_PATHSPEC], root))
for (const f of code.filter((f) => !tracked.includes(f))) {
  const s = statSync(join(root, f))
  hash.update(`${f}:${s.size}:${s.mtimeMs}`)
}
const fingerprint = hash.digest('hex')

const cachePathRaw = git(
  ['rev-parse', '--git-path', 'claude-stop-check.json'],
  root,
)
const cachePath = isAbsolute(cachePathRaw)
  ? cachePathRaw
  : join(root, cachePathRaw)
let cache = {}
try {
  cache = JSON.parse(readFileSync(cachePath, 'utf8'))
} catch {
  // 首次运行
}
const save = (next) => {
  try {
    writeFileSync(cachePath, JSON.stringify(next))
  } catch {
    // 缓存写不进去不影响判定
  }
}

if (cache.passed === fingerprint) process.exit(0)
if (cache.failed === fingerprint && input.stop_hook_active) {
  process.stdout.write(
    JSON.stringify({
      systemMessage:
        '⚠ Stop 检查仍未通过，且上次挡下后代码没再变；已放行结束，报错见上一条，需要人看。',
    }),
  )
  process.exit(0)
}

// 按 Node 解析规则向上找依赖：.claude/worktrees/* 里的 worktree 会用到主 checkout 的 node_modules
const require = createRequire(join(root, 'package.json'))
// eslint / vitest 的 exports 不暴露 bin 子路径，所以先定位 package.json 再拼路径
const bin = (rel) => {
  const [pkg, ...rest] = rel.split('/')
  return join(dirname(require.resolve(`${pkg}/package.json`)), ...rest)
}
try {
  bin('typescript/bin/tsc')
} catch {
  process.exit(0) // 找不到依赖（没装 node_modules）就不挡
}

const steps = [
  {
    name: 'tsc --noEmit',
    exec: () =>
      run(process.execPath, [bin('typescript/bin/tsc'), '--noEmit'], root),
  },
  {
    name: 'eslint（改动文件）',
    exec: () => {
      const files = code.filter((f) => LINT_RE.test(f))
      for (let i = 0; i < files.length; i += 100) {
        const r = run(
          process.execPath,
          [bin('eslint/bin/eslint.js'), ...files.slice(i, i + 100)],
          root,
        )
        if (!r.ok) return r
      }
      return { ok: true, out: '' }
    },
  },
  {
    name: 'vitest（相关测试，node + dom）',
    exec: () => {
      const args = [
        bin('vitest/vitest.mjs'),
        'run',
        '--project',
        'node',
        '--project',
        'dom',
        '--maxWorkers=2',
      ]
      if (!changed.some((f) => FULL_TEST_RE.test(f))) {
        args.push('--changed', ...(base ? [base] : []), '--passWithNoTests')
      }
      return run(process.execPath, args, root)
    },
  },
]

for (const step of steps) {
  const r = step.exec()
  if (!r.ok) {
    save({ ...cache, failed: fingerprint })
    const out =
      r.out.length > MAX_REASON
        ? `…（前略）\n${r.out.slice(-MAX_REASON)}`
        : r.out
    process.stdout.write(
      JSON.stringify({
        decision: 'block',
        reason: `Stop 检查未通过：${step.name}。修好再结束（修不了就向 owner 说明原因）。\n\n${out}`,
      }),
    )
    process.exit(0)
  }
}

save({ passed: fingerprint })
