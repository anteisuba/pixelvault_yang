import { useRef, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useStagePanelEscape, useStagePanelHeading } from './use-stage-panel'

function Panel({ onClose }: { onClose: () => void }) {
  const panelRef = useRef<HTMLElement>(null)
  const headingRef = useStagePanelHeading()
  useStagePanelEscape(onClose, { panelRef })
  return (
    <section ref={panelRef}>
      <h2 ref={headingRef} tabIndex={-1}>
        面板
      </h2>
      <input aria-label="面板里的搜索" />
      <div role="listbox" aria-label="面板里的列表" />
    </section>
  )
}

function Bench({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开
      </button>
      <textarea aria-label="提示词" />
      {open ? (
        <Panel
          onClose={() => {
            onClose()
            setOpen(false)
          }}
        />
      ) : null}
    </>
  )
}

const panel = () => screen.queryByRole('heading', { name: '面板' })
function openPanel(onClose?: () => void) {
  render(<Bench onClose={onClose} />)
  const trigger = screen.getByRole('button', { name: '打开' })
  act(() => trigger.focus())
  fireEvent.click(trigger)
  return trigger
}

describe('舞台面板的 Esc 与焦点', () => {
  it('打开时焦点落到标题；收起时还给打开它的那颗键', () => {
    const trigger = openPanel()
    expect(panel()).toHaveFocus()
    fireEvent.keyDown(panel()!, { key: 'Escape' })
    expect(panel()).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('焦点不在面板里（还在那颗键上、或掉到 body）也收得掉', () => {
    const trigger = openPanel()
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(panel()).toBeNull()

    fireEvent.click(trigger)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(panel()).toBeNull()
  })

  it('面板自己的搜索框里按也收；面板外的输入框里按不收', () => {
    const onClose = vi.fn()
    openPanel(onClose)
    fireEvent.keyDown(screen.getByRole('textbox', { name: '提示词' }), {
      key: 'Escape',
    })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('textbox', { name: '面板里的搜索' }), {
      key: 'Escape',
    })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('面板外面还开着弹层时让给它', () => {
    openPanel()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(panel()).not.toBeNull()
    dialog.remove()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(panel()).toBeNull()
  })
})
