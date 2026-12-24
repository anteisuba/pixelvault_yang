import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { stubBrowserLayout } from '@/test/browser-stubs'

import { LoraLibraryFilterCombobox } from './LoraLibraryFilterCombobox'

beforeEach(() => {
  stubBrowserLayout()
  Element.prototype.scrollIntoView ??= vi.fn()
})

describe('LoraLibraryFilterCombobox · 底模', () => {
  it('打开时高亮停在当前那一项，不是第一行', () => {
    render(
      <LoraLibraryFilterCombobox
        label="底模"
        ariaLabel="底模"
        value="pony"
        options={[
          { value: 'all', label: '全部' },
          { value: 'illustrious', label: 'Illustrious' },
          { value: 'pony', label: 'Pony' },
        ]}
        onChange={() => {}}
        searchable
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '底模：Pony' }))
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent(
      'Pony',
    )
  })
})
