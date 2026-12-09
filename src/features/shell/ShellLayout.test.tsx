import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  testAnnotationsSectionModel,
  testCellsSectionModel,
  testDatasetInfoModel,
  testDatasetLibraryModel,
  testEmbeddingModel,
  testImageSectionModel,
  testPlotsModel,
  testCellQueryModel,
  testTopBarModel,
  testTranscriptsSectionModel,
  testViewSettingsModel,
} from '../../test/sectionModels'
import { plotTestInput } from '../../test/plotFixtures'
import type { CardStackModel } from '../cards/cardModels'
import { heatmapModel } from '../plots/heatmap'
import type { PlotsModel } from '../plots/usePlotsModel'
import type { CellQueryModel } from '../query/useCellQueryModel'
import { DEFAULT_SHELL_PANELS, type ShellPanelState } from './shellLinkModel'
import { ShellLayout } from './ShellLayout'
import { setSingleKeyShortcuts, setSingleKeyShortcutsStorage } from './singleKeyShortcuts'
import { NARROW_SCREEN_QUERY } from './useNarrowScreen'
import { memoryStorage } from '../../test/memoryStorage'

function stubScreenWidth(narrow: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: narrow && query === NARROW_SCREEN_QUERY,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
}

// The width crosses 860 px when the test calls the returned function.
function stubScreenWidthChange(narrow: boolean): (narrow: boolean) => void {
  let current = narrow
  const listeners = new Set<() => void>()
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return current && query === NARROW_SCREEN_QUERY
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener)
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener)
      },
    })),
  )
  return (next) => {
    act(() => {
      current = next
      for (const listener of listeners) listener()
    })
  }
}

// ResizeObserver calls back as each element is observed, and again on
// resize(); boxes come from the first listed class an element has.
function stubLayout(boxes: Readonly<Record<string, Partial<DOMRect>>>) {
  const observed: Element[] = []
  const callbacks = new Set<() => void>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {
        callbacks.add(callback)
      }
      observe(element: Element) {
        observed.push(element)
        this.callback()
      }
      unobserve() {}
      disconnect() {
        callbacks.delete(this.callback)
      }
    },
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const name = Object.keys(boxes).find((candidate) =>
      this.classList.contains(candidate),
    )
    return { ...(name === undefined ? {} : boxes[name]) } as DOMRect
  })
  return {
    observed,
    resize: () => {
      for (const callback of callbacks) callback()
    },
  }
}

const NO_CARDS: CardStackModel = {
  selection: null,
  cell: null,
  transcript: null,
  magicLens: null,
}

const LENS_CARD: CardStackModel = {
  ...NO_CARDS,
  magicLens: {
    status: 'Move cursor',
    loading: false,
    scope: 'cursor',
    state: { status: 'idle' },
    onClose: vi.fn(),
  },
}

function renderShell(children: ReactNode = <div>canvas</div>) {
  return render(shell(children))
}

function shell(children: ReactNode, cards: CardStackModel = NO_CARDS) {
  return (
    <ShellLayout
      topBar={testTopBarModel()}
      info={testDatasetInfoModel()}
      library={testDatasetLibraryModel()}
      settings={testViewSettingsModel()}
      layerPanel={{
        sections: [
          {
            id: 'cells',
            title: 'Cells',
            visible: true,
            onVisibleChange: vi.fn(),
            visibilityDisabled: false,
            summary: 'graphclust',
            loading: false,
          },
        ],
      }}
      image={testImageSectionModel()}
      cells={testCellsSectionModel()}
      transcripts={testTranscriptsSectionModel()}
      annotations={testAnnotationsSectionModel()}
      cards={cards}
      embedding={testEmbeddingModel()}
      panels={DEFAULT_SHELL_PANELS}
      onPanelsChange={vi.fn()}
    >
      {children}
    </ShellLayout>
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setSingleKeyShortcutsStorage()
})

describe('ShellLayout', () => {
  it('docks the layer panel and shows the tool row on wide screens', () => {
    stubScreenWidth(false)
    renderShell()

    expect(screen.getByRole('complementary', { name: 'Layers' })).toBeInTheDocument()
    expect(screen.getByRole('toolbar', { name: 'Tools' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Share/ })).toHaveTextContent('Share')
  })

  it('turns the panel into a bottom sheet and folds the tools under 860 px (15.2-I)', () => {
    stubScreenWidth(true)
    renderShell()

    expect(screen.queryByRole('toolbar', { name: 'Tools' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Share' })).toHaveTextContent('')

    const sheet = screen.getByRole('complementary', { name: 'Layers' })
    expect(within(sheet).queryByRole('button', { name: 'Layers panel' })).toBeNull()
    const handle = within(sheet).getByRole('button', { name: /^Layers/ })
    expect(handle).toHaveTextContent('Cells: graphclust')
    expect(handle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.keyDown(document.body, { key: '\\' })
    expect(handle).toHaveAttribute('aria-expanded', 'true')
    expect(within(sheet).getByRole('button', { name: /^Cells/ })).toBeVisible()
  })

  it('ignores \\ while Settings has single-key shortcuts off', () => {
    stubScreenWidth(true)
    setSingleKeyShortcutsStorage(memoryStorage())
    renderShell()
    const handle = within(
      screen.getByRole('complementary', { name: 'Layers' }),
    ).getByRole('button', { name: /^Layers/ })

    act(() => {
      setSingleKeyShortcuts(false)
    })
    fireEvent.keyDown(document.body, { key: '\\' })
    expect(handle).toHaveAttribute('aria-expanded', 'false')

    act(() => {
      setSingleKeyShortcuts(true)
    })
    fireEvent.keyDown(document.body, { key: '\\' })
    expect(handle).toHaveAttribute('aria-expanded', 'true')
  })

  it('names \\ in the layer toggle only while single-key shortcuts are on', () => {
    stubScreenWidth(false)
    setSingleKeyShortcutsStorage(memoryStorage())
    renderShell()

    // Its tooltip, which says more than its name, describes it (ISS-029).
    const toggle = screen.getByRole('button', { name: 'Layers panel' })
    expect(toggle).toHaveAccessibleDescription('Hide layers (\\)')
    act(() => {
      setSingleKeyShortcuts(false)
    })
    expect(toggle).toHaveAccessibleDescription('Hide layers')
  })

  it('keeps a gene search when the window crosses 860 px (15.5-B)', () => {
    const setNarrow = stubScreenWidthChange(false)
    renderShell()

    fireEvent.change(screen.getByLabelText('Gene selection'), {
      target: { value: 'SNAP' },
    })
    setNarrow(true)

    expect(screen.getByRole('button', { name: /^Layers/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(screen.getByLabelText('Gene selection')).toHaveValue('SNAP')
  })

  it('measures the bottom corners for the cards and toasts (15.5-E)', () => {
    const { observed } = stubLayout({
      'viewport-notification-stack': { left: 112, right: 532, height: 312.4 },
      // The stack is a fixed-width column; the legend is what covers.
      'viewer-legend': { left: 112, right: 372.2, height: 300 },
      'viewer-minimap': { left: 968, right: 1088, height: 168 },
      'shell-canvas': { left: 100, right: 1100, height: 800 },
    })
    stubScreenWidth(false)
    const { container } = renderShell(
      <>
        <div className="viewport-notification-stack">
          <div className="viewer-legend" />
        </div>
        <div className="viewer-minimap" />
      </>,
    )
    const canvas = container.querySelector<HTMLElement>('.shell-canvas')

    expect(observed).toHaveLength(3)
    expect(canvas?.style.getPropertyValue('--canvas-bottom-left-height')).toBe('313px')
    expect(canvas?.style.getPropertyValue('--canvas-bottom-left-width')).toBe('273px')
    expect(canvas?.style.getPropertyValue('--canvas-bottom-right-width')).toBe('132px')
  })

  // A legend dragged into the view leaves the corner to the loading list.
  it('leaves a legend moved out of the stack out of the bottom corner', () => {
    stubLayout({
      'viewport-notification-stack': { left: 112, right: 532, height: 40 },
      'viewport-loading': { left: 112, right: 412, height: 40 },
      'viewer-legend': { left: 700, right: 960, height: 300 },
      'shell-canvas': { left: 100, right: 1100, height: 800 },
    })
    stubScreenWidth(false)
    const { container } = renderShell(
      <div className="viewport-notification-stack">
        <div className="viewer-legend is-moved" />
        <div className="viewport-loading" />
      </div>,
    )
    const canvas = container.querySelector<HTMLElement>('.shell-canvas')

    expect(canvas?.style.getPropertyValue('--canvas-bottom-left-height')).toBe('40px')
    expect(canvas?.style.getPropertyValue('--canvas-bottom-left-width')).toBe('312px')
  })

  it('lifts the overlays above a card docked under 860 px until it closes', async () => {
    stubLayout({
      'shell-canvas': {
        top: 48,
        bottom: 748,
        left: 0,
        right: 375,
        width: 375,
        height: 700,
      },
      'shell-card-stack': { top: 448.4, bottom: 748, left: 0, right: 375, height: 299.6 },
    })
    stubScreenWidth(true)
    const { container, rerender } = render(shell(<div>canvas</div>, LENS_CARD))
    const canvas = container.querySelector<HTMLElement>('.shell-canvas')

    expect(canvas?.style.getPropertyValue('--canvas-bottom-sheet-height')).toBe('300px')

    rerender(shell(<div>canvas</div>))
    await waitFor(() => {
      expect(canvas?.style.getPropertyValue('--canvas-bottom-sheet-height')).toBe('0px')
    })
  })

  it('leaves the overlays down once the cards stop docking over 860 px', () => {
    stubLayout({
      'shell-canvas': {
        top: 48,
        bottom: 748,
        left: 0,
        right: 900,
        width: 900,
        height: 700,
      },
      'shell-card-stack': { top: 448, bottom: 748, left: 0, right: 900, height: 300 },
    })
    const setNarrow = stubScreenWidthChange(true)
    const { container } = render(shell(<div>canvas</div>, LENS_CARD))
    const canvas = container.querySelector<HTMLElement>('.shell-canvas')
    expect(canvas?.style.getPropertyValue('--canvas-bottom-sheet-height')).toBe('300px')

    setNarrow(false)

    expect(canvas?.style.getPropertyValue('--canvas-bottom-sheet-height')).toBe('0px')
  })

  it('raises toasts above both corners when the gap is too narrow (15.5-E)', () => {
    // 1024 px: a 664 px canvas, the loading list under the legend at the
    // bottom left and the minimap 100 px up at the bottom right.
    const boxes: Record<string, Partial<DOMRect>> = {
      'shell-canvas': {
        top: 48,
        bottom: 768,
        left: 0,
        right: 664,
        width: 664,
        height: 720,
      },
      'viewport-notification-stack': { top: 400, left: 12, right: 432, height: 356 },
      'viewer-legend': { left: 12, right: 272 },
      'loading-indicator': { left: 12, right: 432 },
      'viewer-minimap': { top: 500, left: 480, right: 652, height: 168 },
      'viewer-toasts': { height: 60 },
    }
    const { resize } = stubLayout(boxes)
    stubScreenWidth(false)
    const { container } = renderShell(
      <>
        <div className="viewport-notification-stack">
          <div className="viewer-legend" />
          <div className="loading-indicator" />
        </div>
        <div className="viewer-minimap" />
        <div className="viewer-toasts" />
      </>,
    )
    const canvas = container.querySelector<HTMLElement>('.shell-canvas')

    // 48 px between the stack and the minimap; the stack's top is higher.
    expect(canvas).toHaveAttribute('data-toast-raised')
    expect(canvas?.style.getPropertyValue('--toast-bottom')).toBe('380px')

    // Never off the top of the canvas: 720 - 400 - 12.
    boxes['viewer-toasts'] = { height: 400 }
    resize()
    expect(canvas?.style.getPropertyValue('--toast-bottom')).toBe('308px')
  })

  it('stops the card stack above toasts raised over the canvas', () => {
    // As above, with a card open: 1024 px, a 664 px canvas, a 60 px toast.
    const boxes: Record<string, Partial<DOMRect>> = {
      'shell-canvas': {
        top: 48,
        bottom: 768,
        left: 0,
        right: 664,
        width: 664,
        height: 720,
      },
      'viewport-notification-stack': { top: 400, left: 12, right: 432, height: 356 },
      'viewer-legend': { left: 12, right: 272 },
      'loading-indicator': { left: 12, right: 432 },
      'viewer-minimap': { top: 500, left: 480, right: 652, height: 168 },
      'viewer-toasts': { height: 60 },
      'shell-card-stack': { top: 60, bottom: 388, left: 12, right: 372, height: 328 },
    }
    const { resize } = stubLayout(boxes)
    stubScreenWidth(false)
    const { container, rerender } = render(
      shell(
        <>
          <div className="viewport-notification-stack">
            <div className="viewer-legend" />
            <div className="loading-indicator" />
          </div>
          <div className="viewer-minimap" />
          <div className="viewer-toasts" />
        </>,
        LENS_CARD,
      ),
    )
    const canvas = container.querySelector<HTMLElement>('.shell-canvas')
    const cards = container.querySelector<HTMLElement>('.shell-card-stack')

    // The toast is raised to 380 px above the canvas's bottom and is 60 px
    // tall: the cards end 12 px under its top, 720 - 12 - 440 - 12 = 256 px.
    expect(canvas?.style.getPropertyValue('--toast-bottom')).toBe('380px')
    expect(cards?.style.maxHeight).toBe('256px')

    // Never shorter than the cards' least height, which scrolls.
    boxes['viewer-toasts'] = { height: 200 }
    resize()
    expect(cards?.style.maxHeight).toBe('240px')

    // Without toasts nothing limits the cards but the stylesheet.
    boxes['viewer-toasts'] = { height: 0 }
    resize()
    expect(cards?.style.maxHeight).toBe('')

    // Nor where the gap holds a toast between the corners.
    boxes['viewer-toasts'] = { height: 60 }
    boxes['viewer-minimap'] = { top: 500, left: 560, right: 652, height: 168 }
    boxes['viewport-notification-stack'] = { top: 400, left: 12, right: 232, height: 356 }
    boxes['viewer-legend'] = { left: 12, right: 232 }
    boxes['loading-indicator'] = { left: 12, right: 232 }
    resize()
    expect(canvas).not.toHaveAttribute('data-toast-raised')
    expect(cards?.style.maxHeight).toBe('')
    rerender(shell(<div>canvas</div>))
  })

  it('keeps toasts between the corners when the gap holds them (15.5-E)', () => {
    stubLayout({
      'shell-canvas': {
        top: 48,
        bottom: 948,
        left: 0,
        right: 1100,
        width: 1100,
        height: 900,
      },
      'viewport-notification-stack': { top: 600, left: 12, right: 432, height: 336 },
      'viewer-legend': { left: 12, right: 272 },
      'viewer-minimap': { top: 600, left: 920, right: 1088, height: 168 },
    })
    stubScreenWidth(false)
    const { container } = renderShell(
      <>
        <div className="viewport-notification-stack">
          <div className="viewer-legend" />
        </div>
        <div className="viewer-minimap" />
        <div className="viewer-toasts" />
      </>,
    )
    const canvas = container.querySelector<HTMLElement>('.shell-canvas')

    // 1100 - 272 - 180 = 648 px between them.
    expect(canvas).not.toHaveAttribute('data-toast-raised')
    expect(canvas?.style.getPropertyValue('--toast-bottom')).toBe('')
  })

  it('picks a tool from the menu, which then closes', () => {
    stubScreenWidth(true)
    const topBar = testTopBarModel()
    render(
      <ShellLayout
        topBar={topBar}
        info={testDatasetInfoModel()}
        library={testDatasetLibraryModel()}
        settings={testViewSettingsModel()}
        layerPanel={{ sections: [] }}
        image={testImageSectionModel()}
        cells={testCellsSectionModel()}
        transcripts={testTranscriptsSectionModel()}
        annotations={testAnnotationsSectionModel()}
        cards={{ selection: null, cell: null, transcript: null, magicLens: null }}
        embedding={null}
        panels={DEFAULT_SHELL_PANELS}
        onPanelsChange={vi.fn()}
      >
        <div>canvas</div>
      </ShellLayout>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Tools: Pan' }))
    const menu = screen.getByRole('dialog', { name: 'Tools' })
    expect(
      within(menu)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['PanP', 'Box selectionR', 'Lasso selectionL', 'MeasureM', 'Magic LensO'])

    fireEvent.click(within(menu).getByRole('button', { name: /Lasso selection/ }))
    expect(topBar.tools.onSelect).toHaveBeenCalledWith('lasso')
    expect(screen.queryByRole('dialog', { name: 'Tools' })).not.toBeInTheDocument()
  })

  describe('the Plots window (plan 22-D8)', () => {
    function PanelsHarness({
      initial,
      plots = testPlotsModel(),
      cards = NO_CARDS,
      children = <div>canvas</div>,
    }: {
      readonly initial: ShellPanelState
      readonly plots?: PlotsModel
      readonly cards?: CardStackModel
      readonly children?: ReactNode
    }) {
      const [panels, setPanels] = useState(initial)
      return (
        <ShellLayout
          topBar={testTopBarModel()}
          info={testDatasetInfoModel()}
          library={testDatasetLibraryModel()}
          settings={testViewSettingsModel()}
          layerPanel={{
            sections: [
              {
                id: 'cells',
                title: 'Cells',
                visible: true,
                onVisibleChange: vi.fn(),
                visibilityDisabled: false,
                summary: 'graphclust',
                loading: false,
              },
            ],
          }}
          image={testImageSectionModel()}
          cells={testCellsSectionModel()}
          transcripts={testTranscriptsSectionModel()}
          annotations={testAnnotationsSectionModel()}
          cards={cards}
          embedding={testEmbeddingModel()}
          plots={plots}
          panels={panels}
          onPanelsChange={setPanels}
        >
          {children}
        </ShellLayout>
      )
    }

    function plotsWindow(): HTMLElement {
      return screen.getByRole('region', { name: 'Plots' })
    }

    it('opens from the top bar beside an open Embedding window', () => {
      stubScreenWidth(false)
      render(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], embeddingOpen: true }}
        />,
      )
      const toggles = screen.getByRole('group', { name: 'Panels' })
      expect(within(toggles).getByRole('button', { name: 'Embedding' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      fireEvent.click(within(toggles).getByRole('button', { name: 'Plots' }))

      expect(plotsWindow()).toBeVisible()
      expect(screen.getByRole('region', { name: 'Embedding' })).toBeVisible()
      // To the left of the 360 px Embedding window, with a gap.
      expect(plotsWindow().style.getPropertyValue('--floating-right')).toBe('380px')
      expect(plotsWindow().style.width).toBe('480px')
      expect(within(toggles).getByRole('button', { name: 'Plots' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    })

    it('keeps a moved window in place and brings the one pressed to the front', () => {
      stubScreenWidth(false)
      render(
        <PanelsHarness
          initial={{
            ...DEFAULT_SHELL_PANELS,
            expanded: ['cells'],
            embeddingOpen: true,
            plotsOpen: true,
          }}
        />,
      )
      const embeddingWindow = screen.getByRole('region', { name: 'Embedding' })

      const moveGrip = screen.getByRole('button', { name: 'Move the plots window' })
      moveGrip.focus()
      fireEvent.keyDown(moveGrip, { key: 'ArrowDown' })
      expect(plotsWindow()).toHaveClass('is-front')
      expect(plotsWindow().style.getPropertyValue('--floating-right')).toBe('380px')
      expect(plotsWindow().style.getPropertyValue('--floating-top')).toBe('32px')

      // Moved, it no longer follows the Embedding window's width.
      const resizeGrip = screen.getByRole('button', {
        name: 'Resize the embedding window',
      })
      resizeGrip.focus()
      fireEvent.keyDown(resizeGrip, { key: 'ArrowLeft' })
      expect(embeddingWindow.style.width).toBe('380px')
      expect(plotsWindow().style.getPropertyValue('--floating-right')).toBe('380px')
      expect(embeddingWindow).toHaveClass('is-front')
      expect(plotsWindow()).not.toHaveClass('is-front')

      fireEvent.pointerDown(within(plotsWindow()).getByRole('heading', { name: 'Plots' }))
      expect(plotsWindow()).toHaveClass('is-front')
      expect(embeddingWindow).not.toHaveClass('is-front')
    })

    // The drawers, cards, windows and sheet overlap where the canvas is
    // small; the one last opened, pressed or focused is in front (EXP-299,
    // EXP-300), so focus never lands on a covered control.
    it('brings the drawer, card or window last opened or used to the front', () => {
      stubScreenWidth(false)
      const { container, rerender } = render(
        <PanelsHarness initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'] }} />,
      )
      const body = container.querySelector('.shell-body')
      expect(body).not.toHaveAttribute('data-front')

      // A card that appears.
      rerender(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'] }}
          cards={LENS_CARD}
        />,
      )
      expect(body).toHaveAttribute('data-front', 'cards')

      // A window that opens after it.
      const toggles = screen.getByRole('group', { name: 'Panels' })
      fireEvent.click(within(toggles).getByRole('button', { name: 'Plots' }))
      expect(body).toHaveAttribute('data-front', 'window')
      expect(plotsWindow()).toHaveClass('is-front')

      // Tabbing into the card, or pressing it, brings it back.
      act(() => {
        within(screen.getByRole('region', { name: 'Magic Lens' }))
          .getAllByRole('button')[0]
          ?.focus()
      })
      expect(body).toHaveAttribute('data-front', 'cards')
      fireEvent.pointerDown(within(plotsWindow()).getByRole('heading', { name: 'Plots' }))
      expect(body).toHaveAttribute('data-front', 'window')

      // The info drawer, opened last.
      fireEvent.click(screen.getByRole('button', { name: /^Dataset info/ }))
      expect(body).toHaveAttribute('data-front', 'info')

      // A press on the canvas changes nothing.
      fireEvent.pointerDown(screen.getByText('canvas'))
      expect(body).toHaveAttribute('data-front', 'info')
    })

    it('keeps the window that holds focus in front of a card it opens', () => {
      stubScreenWidth(false)
      const { container, rerender } = render(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], plotsOpen: true }}
        />,
      )
      act(() => {
        screen.getByRole('button', { name: 'Close plots' }).focus()
      })
      expect(container.querySelector('.shell-body')).toHaveAttribute(
        'data-front',
        'window',
      )

      // As a row of Cell Query opens its cell's card.
      rerender(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], plotsOpen: true }}
          cards={LENS_CARD}
        />,
      )
      expect(container.querySelector('.shell-body')).toHaveAttribute(
        'data-front',
        'window',
      )
    })

    it('folds the layer sheet and closes the info drawer for a window under 860 px', () => {
      stubScreenWidth(true)
      const { container } = render(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], infoOpen: true }}
        />,
      )
      const handle = screen.getByRole('button', { name: /^Layers/ })
      fireEvent.click(handle)
      expect(container.querySelector('.shell-body')).toHaveAttribute(
        'data-front',
        'sheet',
      )
      expect(handle).toHaveAttribute('aria-expanded', 'true')

      fireEvent.click(screen.getByRole('button', { name: 'Panels' }))
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Panels' })).getByRole('button', {
          name: 'Plots',
        }),
      )

      expect(plotsWindow()).toBeVisible()
      expect(handle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('dialog', { name: 'Dataset info' })).toBeNull()
      expect(container.querySelector('.shell-body')).toHaveAttribute(
        'data-front',
        'window',
      )
    })

    it('folds the layer sheet for a card that opens under 860 px', () => {
      stubScreenWidth(true)
      const { rerender } = render(
        <PanelsHarness initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'] }} />,
      )
      const handle = screen.getByRole('button', { name: /^Layers/ })
      fireEvent.click(handle)
      expect(handle).toHaveAttribute('aria-expanded', 'true')

      rerender(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'] }}
          cards={LENS_CARD}
        />,
      )
      expect(handle).toHaveAttribute('aria-expanded', 'false')
    })

    it('shows one window at a time under 860 px', () => {
      stubScreenWidth(true)
      render(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], embeddingOpen: true }}
        />,
      )
      expect(screen.getByRole('region', { name: 'Embedding' })).toBeVisible()

      // The toggles are in a menu, which closes when one is picked.
      expect(screen.queryByRole('group', { name: 'Panels' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Panels' }))
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Panels' })).getByRole('button', {
          name: 'Plots',
        }),
      )

      expect(screen.queryByRole('dialog', { name: 'Panels' })).toBeNull()
      expect(plotsWindow()).toBeVisible()
      expect(plotsWindow().style.right).toBe('')
      expect(screen.queryByRole('region', { name: 'Embedding' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Close plots' }))
      expect(screen.queryByRole('region', { name: 'Plots' })).toBeNull()
    })

    it('shows the heatmap’s numbers on hover without drawing the viewer again (22-G)', async () => {
      stubScreenWidth(false)
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
      vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
      } as DOMRect)
      let viewerRenders = 0
      function Viewer() {
        viewerRenders += 1
        return <div>canvas</div>
      }
      render(
        <PanelsHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], plotsOpen: true }}
          plots={testPlotsModel({
            message: null,
            plotKind: 'heatmap',
            plot: { kind: 'heatmap', model: heatmapModel(plotTestInput) },
          })}
        >
          <Viewer />
        </PanelsHarness>,
      )
      // The panel loads on first use (O21).
      const heatmap = await within(plotsWindow()).findByRole('img', {
        name: /^Heatmap of Actb/,
      })
      const rendersBefore = viewerRenders

      const canvas = heatmap.querySelector('canvas') as HTMLCanvasElement
      fireEvent.pointerMove(canvas, { clientX: 5, clientY: 5 })

      expect(within(plotsWindow()).getByText(/^ROI 1, Actb: 4 cells/)).toBeInTheDocument()
      expect(viewerRenders).toBe(rendersBefore)
    })

    it('leaves Plots out where cells have no annotation sets', () => {
      stubScreenWidth(false)
      render(
        <ShellLayout
          topBar={testTopBarModel()}
          info={testDatasetInfoModel()}
          library={testDatasetLibraryModel()}
          settings={testViewSettingsModel()}
          layerPanel={{
            sections: [
              {
                id: 'cells',
                title: 'Bins',
                visible: true,
                onVisibleChange: vi.fn(),
                visibilityDisabled: false,
                summary: 'bins',
                loading: false,
              },
            ],
          }}
          image={testImageSectionModel()}
          cells={testCellsSectionModel()}
          transcripts={testTranscriptsSectionModel()}
          annotations={testAnnotationsSectionModel()}
          cards={NO_CARDS}
          embedding={testEmbeddingModel()}
          plots={null}
          panels={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'] }}
          onPanelsChange={vi.fn()}
        >
          <div>canvas</div>
        </ShellLayout>,
      )

      const toggles = screen.getByRole('group', { name: 'Panels' })
      expect(within(toggles).getByRole('button', { name: 'Embedding' })).toBeVisible()
      expect(within(toggles).queryByRole('button', { name: 'Plots' })).toBeNull()
    })
  })

  describe('the embedding docked beside the view', () => {
    it('narrows the view by its width, and floats again from its title bar', () => {
      stubScreenWidth(false)
      const onPanelsChange = vi.fn()
      const props = {
        topBar: testTopBarModel(),
        info: testDatasetInfoModel(),
        library: testDatasetLibraryModel(),
        settings: testViewSettingsModel(),
        layerPanel: { sections: [] },
        image: testImageSectionModel(),
        cells: testCellsSectionModel(),
        transcripts: testTranscriptsSectionModel(),
        annotations: testAnnotationsSectionModel(),
        cards: NO_CARDS,
        embedding: testEmbeddingModel(),
        onPanelsChange,
      }
      const { rerender } = render(
        <ShellLayout {...props} panels={{ ...DEFAULT_SHELL_PANELS, embeddingOpen: true }}>
          <section className="viewer-region">view</section>
        </ShellLayout>,
      )
      const embeddingWindow = screen.getByRole('region', { name: 'Embedding' })
      const canvas = document.querySelector('.shell-canvas') as HTMLElement
      const dock = screen.getByRole('button', {
        name: 'Dock the embedding beside the view',
      })

      expect(dock).toHaveAttribute('aria-pressed', 'false')
      expect(canvas).not.toHaveClass('has-docked-embedding')
      fireEvent.click(dock)
      expect(onPanelsChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ embeddingOpen: true, embeddingDocked: true }),
      )

      rerender(
        <ShellLayout
          {...props}
          panels={{ ...DEFAULT_SHELL_PANELS, embeddingOpen: true, embeddingDocked: true }}
        >
          <section className="viewer-region">view</section>
        </ShellLayout>,
      )
      expect(embeddingWindow).toHaveClass('is-docked')
      expect(canvas).toHaveClass('has-docked-embedding')
      expect(canvas.style.getPropertyValue('--docked-embedding-width')).toBe('360px')
      // It does not move, and its grip sets only its width.
      expect(
        screen.queryByRole('button', { name: 'Move the embedding window' }),
      ).not.toBeInTheDocument()
      const grip = screen.getByRole('button', { name: 'Resize the embedding window' })
      fireEvent.keyDown(grip, { key: 'ArrowDown' })
      fireEvent.keyDown(grip, { key: 'ArrowLeft' })
      expect(embeddingWindow.style.width).toBe('380px')
      expect(embeddingWindow.style.height).toBe('')
      expect(canvas.style.getPropertyValue('--docked-embedding-width')).toBe('380px')

      fireEvent.click(
        screen.getByRole('button', { name: 'Dock the embedding beside the view' }),
      )
      expect(onPanelsChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ embeddingDocked: false }),
      )
    })

    it('spans the canvas under 860 px, docked or not', () => {
      stubScreenWidth(true)
      render(
        <ShellLayout
          topBar={testTopBarModel()}
          info={testDatasetInfoModel()}
          library={testDatasetLibraryModel()}
          settings={testViewSettingsModel()}
          layerPanel={{ sections: [] }}
          image={testImageSectionModel()}
          cells={testCellsSectionModel()}
          transcripts={testTranscriptsSectionModel()}
          annotations={testAnnotationsSectionModel()}
          cards={NO_CARDS}
          embedding={testEmbeddingModel()}
          panels={{ ...DEFAULT_SHELL_PANELS, embeddingOpen: true, embeddingDocked: true }}
          onPanelsChange={vi.fn()}
        >
          <div>canvas</div>
        </ShellLayout>,
      )

      expect(document.querySelector('.shell-canvas')).not.toHaveClass(
        'has-docked-embedding',
      )
      expect(
        screen.queryByRole('button', { name: 'Dock the embedding beside the view' }),
      ).not.toBeInTheDocument()
    })
  })

  describe('the Cell Query window (plan 23-D9)', () => {
    function QueryHarness({
      initial,
      query = testCellQueryModel(),
      children = <div>canvas</div>,
    }: {
      readonly initial: ShellPanelState
      readonly query?: CellQueryModel | null
      readonly children?: ReactNode
    }) {
      const [panels, setPanels] = useState(initial)
      return (
        <ShellLayout
          topBar={testTopBarModel()}
          info={testDatasetInfoModel()}
          library={testDatasetLibraryModel()}
          settings={testViewSettingsModel()}
          layerPanel={{
            sections: [
              {
                id: 'cells',
                title: 'Cells',
                visible: true,
                onVisibleChange: vi.fn(),
                visibilityDisabled: false,
                summary: 'graphclust',
                loading: false,
              },
            ],
          }}
          image={testImageSectionModel()}
          cells={testCellsSectionModel()}
          transcripts={testTranscriptsSectionModel()}
          annotations={testAnnotationsSectionModel()}
          cards={NO_CARDS}
          embedding={testEmbeddingModel()}
          plots={testPlotsModel()}
          query={query}
          panels={panels}
          onPanelsChange={setPanels}
        >
          {children}
        </ShellLayout>
      )
    }

    function queryWindow(): HTMLElement {
      return screen.getByRole('region', { name: 'Cell Query' })
    }

    it('opens from the top bar to the left of the Embedding and Plots windows', () => {
      stubScreenWidth(false)
      render(
        <QueryHarness
          initial={{
            ...DEFAULT_SHELL_PANELS,
            expanded: ['cells'],
            embeddingOpen: true,
            plotsOpen: true,
          }}
        />,
      )

      const toggles = screen.getByRole('group', { name: 'Panels' })
      fireEvent.click(within(toggles).getByRole('button', { name: 'Query' }))

      expect(queryWindow()).toBeVisible()
      // Past the 360 px Embedding and 480 px Plots windows, with gaps.
      expect(queryWindow().style.getPropertyValue('--floating-right')).toBe('868px')
      expect(queryWindow().style.width).toBe('520px')
      expect(within(toggles).getByRole('button', { name: 'Query' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    })

    it('closes the Dataset info drawer when it would cover the window (EXP-029)', () => {
      // 1024 px wide: a 664 px canvas beside the layer panel, so the 520 px
      // window would start at x = 132, under the 380 px drawer.
      stubLayout({
        'shell-canvas': { left: 0, right: 664, width: 664, height: 700 },
        'shell-info-drawer': { left: 0, right: 380, width: 380, height: 700 },
      })
      stubScreenWidth(false)
      render(
        <QueryHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], infoOpen: true }}
        />,
      )
      expect(screen.getByRole('dialog', { name: 'Dataset info' })).toBeVisible()

      const toggles = screen.getByRole('group', { name: 'Panels' })
      fireEvent.click(within(toggles).getByRole('button', { name: 'Query' }))

      expect(queryWindow()).toBeVisible()
      expect(screen.queryByRole('dialog', { name: 'Dataset info' })).toBeNull()
    })

    it('keeps the Dataset info drawer open beside a window clear of it', () => {
      stubLayout({
        'shell-canvas': { left: 0, right: 1400, width: 1400, height: 700 },
        'shell-info-drawer': { left: 0, right: 380, width: 380, height: 700 },
      })
      stubScreenWidth(false)
      render(
        <QueryHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], infoOpen: true }}
        />,
      )

      const toggles = screen.getByRole('group', { name: 'Panels' })
      fireEvent.click(within(toggles).getByRole('button', { name: 'Query' }))

      expect(queryWindow()).toBeVisible()
      expect(screen.getByRole('dialog', { name: 'Dataset info' })).toBeVisible()
    })

    it('shows one window at a time under 860 px', () => {
      stubScreenWidth(true)
      render(
        <QueryHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], plotsOpen: true }}
        />,
      )
      expect(screen.getByRole('region', { name: 'Plots' })).toBeVisible()

      fireEvent.click(screen.getByRole('button', { name: 'Panels' }))
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Panels' })).getByRole('button', {
          name: 'Query',
        }),
      )

      expect(queryWindow()).toBeVisible()
      expect(queryWindow().style.right).toBe('')
      expect(screen.queryByRole('region', { name: 'Plots' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Close cell query' }))
      expect(screen.queryByRole('region', { name: 'Cell Query' })).toBeNull()
    })

    it('shows one window when a link names three under 860 px, all three when wide', () => {
      const setNarrow = stubScreenWidthChange(true)
      render(
        <QueryHarness
          initial={{
            ...DEFAULT_SHELL_PANELS,
            expanded: ['cells'],
            embeddingOpen: true,
            plotsOpen: true,
            queryOpen: true,
          }}
        />,
      )
      const shown = () =>
        ['Embedding', 'Plots', 'Cell Query'].filter(
          (name) => screen.queryByRole('region', { name }) !== null,
        )

      expect(shown()).toEqual(['Embedding'])
      fireEvent.click(screen.getByRole('button', { name: 'Panels' }))
      const menu = screen.getByRole('dialog', { name: 'Panels' })
      expect(
        ['Embedding', 'Plots', 'Query'].map((name) =>
          within(menu).getByRole('button', { name }).getAttribute('aria-pressed'),
        ),
      ).toEqual(['true', 'false', 'false'])

      setNarrow(false)
      expect(shown()).toEqual(['Embedding', 'Plots', 'Cell Query'])
    })

    it('measures a resized Cell Query window when it opens again (EXP-278)', () => {
      // A 1100 px canvas and a 380 px drawer: 520 px is clear of it, the 720
      // px the window was resized to is not.
      stubLayout({
        'shell-canvas': { left: 0, right: 1100, width: 1100, height: 700 },
        'shell-info-drawer': { left: 0, right: 380, width: 380, height: 700 },
      })
      stubScreenWidth(false)
      render(
        <QueryHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], queryOpen: true }}
        />,
      )
      const grip = screen.getByRole('button', { name: 'Resize the cell query window' })
      for (let step = 0; step < 10; step += 1)
        fireEvent.keyDown(grip, { key: 'ArrowLeft' })
      expect(queryWindow().style.width).toBe('720px')
      fireEvent.click(screen.getByRole('button', { name: 'Close cell query' }))
      fireEvent.click(screen.getByRole('button', { name: /^Dataset info/ }))
      expect(screen.getByRole('dialog', { name: 'Dataset info' })).toBeVisible()

      const toggles = screen.getByRole('group', { name: 'Panels' })
      fireEvent.click(within(toggles).getByRole('button', { name: 'Query' }))

      expect(queryWindow()).toBeVisible()
      expect(screen.queryByRole('dialog', { name: 'Dataset info' })).toBeNull()
    })

    it('scrolls and reads the table without drawing the viewer again (23-D5)', async () => {
      stubScreenWidth(false)
      let viewerRenders = 0
      function Viewer() {
        viewerRenders += 1
        return <div>canvas</div>
      }
      render(
        <QueryHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'], queryOpen: true }}
          query={testCellQueryModel({ rowCount: 1000 })}
        >
          <Viewer />
        </QueryHarness>,
      )
      const table = await within(queryWindow()).findByRole('table', {
        name: 'Matching cells',
      })
      await waitFor(() => {
        expect(
          within(table).getByRole('button', { name: 'c1' }).closest('[role="row"]'),
        ).toHaveTextContent('10')
      })
      const rendersBefore = viewerRenders

      table.scrollTop = 20_000
      fireEvent.scroll(table)
      await waitFor(() => {
        expect(
          within(table).getByRole('button', { name: 'c720' }).closest('[role="row"]'),
        ).toHaveTextContent('7200')
      })
      fireEvent.keyDown(within(table).getByRole('button', { name: 'c720' }), {
        key: 'ArrowDown',
      })

      expect(viewerRenders).toBe(rendersBefore)
    })

    it('leaves Query out where the cells cannot be queried', () => {
      stubScreenWidth(false)
      render(
        <QueryHarness
          initial={{ ...DEFAULT_SHELL_PANELS, expanded: ['cells'] }}
          query={null}
        />,
      )

      const toggles = screen.getByRole('group', { name: 'Panels' })
      expect(within(toggles).getByRole('button', { name: 'Plots' })).toBeVisible()
      expect(within(toggles).queryByRole('button', { name: 'Query' })).toBeNull()
    })
  })
})
