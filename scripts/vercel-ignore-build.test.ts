import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve(__dirname, 'vercel-ignore-build.sh')
const SKIP = 0
const BUILD = 1

// Git hooks export GIT_DIR and friends; inherited, they would point the
// commands below at the real repository instead of the temporary one.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith('GIT_') && !key.startsWith('VERCEL'),
  ),
) as NodeJS.ProcessEnv

let repo: string
let appCommit: string
let docsCommit: string

function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    env: cleanEnv,
    encoding: 'utf8',
  }).trim()
}

function commit(file: string, content: string): string {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  writeFileSync(path.join(repo, file), content)
  git('add', file)
  git(
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    file,
  )
  return git('rev-parse', 'HEAD')
}

function run(head: string, env: Record<string, string>): number | null {
  git('checkout', '-q', '--detach', head)
  return spawnSync('bash', [SCRIPT], {
    cwd: repo,
    env: { ...cleanEnv, VERCEL_ENV: 'production', ...env },
  }).status
}

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'vercel-ignore-build-'))
  git('init', '-q')
  appCommit = commit('src/app.ts', 'one')
  docsCommit = commit('docs/note.md', 'one')
})

afterAll(() => {
  rmSync(repo, { recursive: true, force: true })
})

describe('vercel-ignore-build.sh', () => {
  it('builds when the deployed commit is redeployed', () => {
    expect(run(appCommit, { VERCEL_GIT_PREVIOUS_SHA: appCommit })).toBe(BUILD)
  })

  it('skips a new commit that touches nothing the app is built from', () => {
    expect(run(docsCommit, { VERCEL_GIT_PREVIOUS_SHA: appCommit })).toBe(SKIP)
  })

  it('builds a new commit that changes the app', () => {
    const next = commit('src/app.ts', 'two')
    expect(run(next, { VERCEL_GIT_PREVIOUS_SHA: docsCommit })).toBe(BUILD)
  })

  it('never builds a preview, even as a redeploy', () => {
    expect(
      run(appCommit, {
        VERCEL_ENV: 'preview',
        VERCEL_GIT_PREVIOUS_SHA: appCommit,
      }),
    ).toBe(SKIP)
  })
})
