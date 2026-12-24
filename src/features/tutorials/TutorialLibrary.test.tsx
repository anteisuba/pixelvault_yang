import { fireEvent, render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { expect, it, vi } from 'vitest'

import common from '@/messages/common/zh.json'
import models from '@/messages/models/zh.json'
import { stubBrowserObservers } from '@/test/fake-routes'
import { TutorialLibrary } from './TutorialLibrary'
import prompts from './prompts.json'
import { localTutorialMatches } from './hooks'
import {
  readLibraryView,
  setLibraryViewCategory,
} from '@/hooks/use-library-view'

stubBrowserObservers()

vi.mock('next/navigation', () => ({
  useSearchParams: () =>
    new URLSearchParams('model=kling-4-5-preview&lesson=fight'),
}))

it('opens the linked exercise, keeps edits local and separates incompatible modes', () => {
  render(
    <NextIntlClientProvider locale="zh" messages={{ ...common, ...models }}>
      <TutorialLibrary />
    </NextIntlClientProvider>,
  )
  const draft = screen.getByRole('textbox')
  expect(draft).toHaveValue(prompts.fight)
  // 一页一颗黑主键：没连本机库时也只有「复制提示词」是黑的。
  expect(
    screen
      .getAllByRole('button')
      .filter((key) => key.dataset.variant === 'default')
      .map((key) => key.textContent),
  ).toEqual(['复制提示词'])
  fireEvent.change(draft, { target: { value: '雨中比剑' } })
  const pick = (model: string) => {
    fireEvent.keyDown(screen.getByRole('combobox', { name: '选择模型' }), {
      key: 'Enter',
    })
    const option = screen.getByRole('option', { name: model })
    fireEvent.keyDown(option, { key: 'Enter' })
  }
  pick('Kling 4.0')
  expect(draft).toHaveValue(prompts.omni)
  pick(models.Models.kling45Preview.label)
  expect(draft).toHaveValue(prompts.keypose)
  fireEvent.click(screen.getByRole('button', { name: '雨巷过招' }))
  expect(draft).toHaveValue('雨中比剑')
  fireEvent.click(screen.getByRole('button', { name: '还原' }))
  expect(draft).toHaveValue(prompts.fight)
  expect(screen.queryByRole('button', { name: '全能参考' })).toBeNull()
})

it('connects a folder, reads the linked media locally and shares only the original with assistant matching', async () => {
  const row = {
    id: 'a'.repeat(20),
    model: 'kling-4-5-preview',
    title: '雨伞',
    author: 'A',
    prompt: 'A yellow umbrella',
    file: 'media/ab/' + 'ab'.repeat(32) + '.jpg',
    source: 'https://example.org/post',
    action: false,
    kind: 'image',
    evidence: 'prompt',
  }
  const getFileHandle = vi.fn(async (name: string) => ({
    getFile: async () =>
      name === 'cases.json'
        ? {
            text: async () =>
              JSON.stringify({
                version: 1,
                cases: [row],
                styles: { images: { 'dark-sakuga': row.file }, works: [] },
              }),
          }
        : new Blob(['fixture'], { type: 'image/jpeg' }),
  }))
  const directory = { getFileHandle, getDirectoryHandle: async () => directory }
  vi.stubGlobal('showDirectoryPicker', async () => directory)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:fixture'
      }
      static revokeObjectURL() {}
    },
  )
  setLibraryViewCategory('tutorials')
  try {
    render(
      <NextIntlClientProvider locale="zh" messages={{ ...common, ...models }}>
        <TutorialLibrary />
      </NextIntlClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '打开本机案例库' }))
    expect(await screen.findByRole('img', { name: '雨伞' })).toHaveAttribute(
      'src',
      'blob:fixture',
    )
    const draft = screen.getByRole('textbox')
    expect(draft).toHaveValue(row.prompt)
    fireEvent.change(draft, { target: { value: 'personal edit' } })
    const scope = readLibraryView()?.screen?.scope
    expect(scope).toContain(row.id)
    expect(
      localTutorialMatches('改写这个案例', undefined, scope)[0]?.prompt,
    ).toBe(row.prompt)
    fireEvent.click(screen.getByRole('tab', { name: /画风卡/ }))
    fireEvent.click(screen.getByRole('button', { name: /暗黑作画/ }))
    expect(
      await screen.findByRole('img', { name: '暗黑作画' }),
    ).toHaveAttribute('src', 'blob:fixture')
    fireEvent.click(screen.getByText('Seedance'))
    fireEvent.change(screen.getByLabelText('我的版本'), {
      target: { value: 'private style draft' },
    })
    const styleScope = readLibraryView()?.screen?.scope
    expect(styleScope).toContain('Seedance')
    expect(styleScope).toContain('创作教程/references/style-dark-sakuga.md')
    expect(styleScope).not.toContain('private style draft')
    expect(
      localTutorialMatches('可灵 4.5 提示词', undefined, styleScope),
    ).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: '断开本机库' }))
    expect(localTutorialMatches('改写这个案例', undefined, scope)).toEqual([])
  } finally {
    setLibraryViewCategory(null)
    vi.unstubAllGlobals()
  }
})
