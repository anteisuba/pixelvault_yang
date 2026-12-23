import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import {
  StudioLibraryOverlay,
  StudioLibraryTargetContext,
} from './StudioLibraryOverlay'

function shell(setOpenCategory: (category: string | null) => void) {
  return {
    target: null,
    inPlace: null,
    slotOverlayOpen: false,
    registerSlotOverlay: () => () => {},
    setOpenCategory,
    close: () => {},
    setAssistantOpen: () => {},
  }
}

describe('StudioLibraryOverlay', () => {
  it('keeps the open category when the placeholder leaves after the page has arrived', () => {
    const setOpenCategory = vi.fn()
    const value = shell(setOpenCategory)
    const view = render(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="placeholder" category="gallery">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )
    view.rerender(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="placeholder" category="gallery">
          {null}
        </StudioLibraryOverlay>
        <StudioLibraryOverlay key="page" category="gallery">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )
    view.rerender(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="page" category="gallery">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )

    expect(setOpenCategory).toHaveBeenLastCalledWith('gallery')
    expect(setOpenCategory).not.toHaveBeenCalledWith(null)
  })

  it('keeps the open category when the placeholder registered last and leaves first', () => {
    const setOpenCategory = vi.fn()
    const value = shell(setOpenCategory)
    const view = render(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="page" category="assets">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )
    view.rerender(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="page" category="assets">
          {null}
        </StudioLibraryOverlay>
        <StudioLibraryOverlay key="placeholder" category="assets">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )
    view.rerender(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="page" category="assets">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )

    expect(setOpenCategory).toHaveBeenLastCalledWith('assets')
    expect(setOpenCategory).not.toHaveBeenCalledWith(null)
  })

  it('hands over to the new category when the library switches', () => {
    const setOpenCategory = vi.fn()
    const value = shell(setOpenCategory)
    const view = render(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="lora" category="lora">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )
    view.rerender(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay key="tavern" category="tavern">
          {null}
        </StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )

    expect(setOpenCategory).toHaveBeenLastCalledWith('tavern')
  })

  it('clears the open category when the library closes', () => {
    const setOpenCategory = vi.fn()
    const value = shell(setOpenCategory)
    const view = render(
      <StudioLibraryTargetContext.Provider value={value}>
        <StudioLibraryOverlay category="assets">{null}</StudioLibraryOverlay>
      </StudioLibraryTargetContext.Provider>,
    )
    view.rerender(
      <StudioLibraryTargetContext.Provider value={value}>
        {null}
      </StudioLibraryTargetContext.Provider>,
    )

    expect(setOpenCategory).toHaveBeenLastCalledWith(null)
  })
})
