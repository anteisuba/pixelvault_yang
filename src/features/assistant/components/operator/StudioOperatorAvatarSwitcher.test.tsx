import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ASSISTANT_PERSONA_DEFAULTS } from '@/constants/assistant-persona'
import { QUERY_KEYS } from '@/constants/query'
import { queryClient } from '@/lib/query-client'
import { stubBrowserLayout } from '@/test/browser-stubs'

import { StudioOperatorAvatarSwitcher } from './StudioOperatorAvatarSwitcher'

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }))
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const RIN = { id: 'card-rin', name: 'Rin', looks: [] }
const MEI = { id: 'card-mei', name: 'Mei', looks: [] }

function setPersona(character: typeof RIN | null) {
  queryClient.setQueryData(QUERY_KEYS.assistantPersona, {
    ...ASSISTANT_PERSONA_DEFAULTS,
    character,
  })
}

const highlighted = () =>
  document.querySelector('[cmdk-item][data-selected="true"]')

function openMenu() {
  render(
    <StudioOperatorAvatarSwitcher>
      <button type="button">who</button>
    </StudioOperatorAvatarSwitcher>,
  )
  fireEvent.click(screen.getByText('who'))
}

describe('换人菜单打开时停在哪一行', () => {
  beforeEach(() => {
    stubBrowserLayout()
    Element.prototype.scrollIntoView = vi.fn()
    queryClient.clear()
  })

  it('停在现在这一位那一行，角色名单晚一拍到也一样', async () => {
    setPersona(MEI)
    openMenu()
    await screen.findByTestId('operator-avatar-switcher')

    act(() => {
      queryClient.setQueryData(QUERY_KEYS.characterCards, [RIN, MEI])
    })

    await waitFor(() => expect(highlighted()?.textContent).toContain('Mei'))
    expect(highlighted()?.getAttribute('aria-current')).toBe('true')
  })

  it('默认助手时停在第一行', async () => {
    setPersona(null)
    queryClient.setQueryData(QUERY_KEYS.characterCards, [RIN, MEI])
    openMenu()

    await waitFor(() =>
      expect(highlighted()).toBe(
        screen.getByTestId('operator-avatar-switch-assistant'),
      ),
    )
  })
})
