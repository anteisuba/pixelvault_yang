import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { message, renderWithApp } from '@/test/app-harness'

const mocks = vi.hoisted(() => ({ load: vi.fn() }))

vi.mock('@/lib/api-client/assistant-conversation', () => ({
  getSharedAssistantConversationAPI: mocks.load,
}))

import { AssistantShareView } from './AssistantShareView'

const labels = {
  title: 'Shared conversation',
  user: 'Them',
  assistant: 'Assistant',
  expiredTitle: 'This link no longer works',
  expiredHint: 'Ask for a new one.',
}

describe('分享出去的对话', () => {
  beforeEach(() => {
    mocks.load.mockReset()
  })

  it('助手的话按排版画，给程序看的记号不露出来', async () => {
    mocks.load.mockResolvedValue({
      success: true,
      data: {
        id: 'c1',
        surface: 'IMAGE',
        title: 'Rainy street',
        messages: [
          { id: 'm1', role: 'user', content: 'Use <@image:abc123> here' },
          {
            id: 'm2',
            role: 'assistant',
            content: 'Two **steps** [[node:n1]]',
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    })
    const { container } = renderWithApp(
      <AssistantShareView token="t" labels={labels} />,
      {
        locale: 'en',
      },
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rainy street' }),
    ).toBeInTheDocument()
    expect(container.querySelector('strong')).toHaveTextContent('steps')
    expect(container.textContent).not.toMatch(/<@|\[\[|\*\*/)
  })

  it('链接失效：说清楚，给一条回首页的路', async () => {
    mocks.load.mockResolvedValue({
      success: false,
      error: 'gone',
      errorCode: 'ASSISTANT_SHARE_NOT_FOUND',
    })
    renderWithApp(<AssistantShareView token="t" labels={labels} />, {
      locale: 'en',
    })

    expect(await screen.findByText(labels.expiredTitle)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: message('ErrorBoundary.home', 'en') }),
    ).toHaveAttribute('href', '/')
  })
})
