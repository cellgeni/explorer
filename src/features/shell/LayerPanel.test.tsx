import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  testAnnotationsSectionModel,
  testCellsSectionModel,
  testDatasetInfoModel,
  testImageSectionModel,
  testTranscriptsSectionModel,
} from '../../test/sectionModels'
import { LayerPanel } from './LayerPanel'
import type { LayerSectionHeader, LayerSectionId } from './layerPanelModel'

const READY_PANEL = {
  status: 'ready',
  url: 'https://example.test/output',
  genes: ['Actb', 'Gad1'],
} as const

function header(
  id: LayerSectionId,
  title: string,
  overrides: Partial<LayerSectionHeader> = {},
): LayerSectionHeader {
  return {
    id,
    title,
    visible: true,
    onVisibleChange: vi.fn(),
    visibilityDisabled: false,
    summary: `${title} summary`,
    loading: false,
    ...overrides,
  }
}

type LayerPanelProps = Parameters<typeof LayerPanel>[0]

// Holds the open sections, as ShellLayout does.
function StatefulLayerPanel(
  props: Omit<LayerPanelProps, 'expanded' | 'onExpandedChange'> &
    Partial<Pick<LayerPanelProps, 'expanded' | 'onExpandedChange'>>,
) {
  const [expanded, setExpanded] = useState<readonly LayerSectionId[] | null>(
    props.expanded ?? null,
  )

  return (
    <LayerPanel
      {...props}
      expanded={expanded}
      onExpandedChange={(next) => {
        setExpanded(next)
        props.onExpandedChange?.(next)
      }}
    />
  )
}

function panelProps(): LayerPanelProps {
  return {
    panel: {
      sections: [
        header('image', 'Image'),
        header('cells', 'Cells'),
        header('transcripts', 'Transcripts'),
        header('annotations', 'Annotations'),
      ],
    },
    collapsed: false,
    onCollapsedChange: vi.fn(),
    image: testImageSectionModel(),
    cells: testCellsSectionModel({
      genes: { panelState: READY_PANEL, options: ['Actb', 'Gad1'] },
    }),
    transcripts: testTranscriptsSectionModel(),
    annotations: testAnnotationsSectionModel(),
    viewOptions: testDatasetInfoModel().viewOptions,
    expanded: null,
    onExpandedChange: vi.fn(),
  }
}

function renderPanel(props: Partial<LayerPanelProps> = {}): ReturnType<typeof render> {
  return render(<StatefulLayerPanel {...panelProps()} {...props} />)
}

describe('LayerPanel', () => {
  it('lists the sections with their state, Cells open', () => {
    renderPanel()

    const panel = screen.getByRole('complementary', { name: 'Layers' })
    expect(
      within(panel)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      'ImageImage summary',
      'CellsCells summary',
      'TranscriptsTranscripts summary',
      'AnnotationsAnnotations summary',
    ])
    expect(screen.getByRole('button', { name: /^Cells/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('region', { name: /^Cells/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /^Image/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('opens the first section when there are no cells', () => {
    renderPanel({
      panel: {
        sections: [header('image', 'Image'), header('annotations', 'Annotations')],
      },
    })

    expect(screen.getByRole('button', { name: /^Image/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('opens sections and keeps their state while closed', () => {
    renderPanel()

    fireEvent.change(screen.getByLabelText('Gene selection'), {
      target: { value: 'gad' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Cells/ }))
    expect(screen.getByRole('button', { name: /^Cells/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    fireEvent.click(screen.getByRole('button', { name: /^Transcripts/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Cells/ }))

    expect(screen.getByLabelText('Gene selection')).toHaveValue('gad')
    expect(screen.getByRole('region', { name: /^Transcripts/ })).toBeVisible()
  })

  it('hides layers from the header checkbox', () => {
    const cells = header('cells', 'Cells')
    const transcripts = header('transcripts', 'Transcripts', {
      visible: false,
      visibilityDisabled: true,
    })
    renderPanel({ panel: { sections: [cells, transcripts] } })

    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Cells' }))

    expect(cells.onVisibleChange).toHaveBeenCalledWith(false)
    expect(screen.getByRole('checkbox', { name: 'Show Transcripts' })).toBeDisabled()
  })

  it('marks a loading section', () => {
    renderPanel({
      panel: { sections: [header('transcripts', 'Transcripts', { loading: true })] },
    })

    expect(screen.getByRole('img', { name: 'Loading' })).toBeInTheDocument()
  })

  it('collapses to a strip but keeps the sections mounted', () => {
    const onCollapsedChange = vi.fn()
    const { rerender } = renderPanel({ onCollapsedChange })

    fireEvent.change(screen.getByLabelText('Gene selection'), {
      target: { value: 'gad' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Layers panel' }))
    expect(onCollapsedChange).toHaveBeenCalledWith(true)

    rerender(
      <StatefulLayerPanel
        panel={{ sections: [header('cells', 'Cells')] }}
        collapsed
        onCollapsedChange={onCollapsedChange}
        image={testImageSectionModel()}
        cells={testCellsSectionModel({
          genes: { panelState: READY_PANEL, options: ['Actb', 'Gad1'] },
        })}
        transcripts={testTranscriptsSectionModel()}
        annotations={testAnnotationsSectionModel()}
        viewOptions={testDatasetInfoModel().viewOptions}
      />,
    )

    expect(screen.queryByRole('button', { name: /^Cells/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Gene selection', { selector: 'input' })).toHaveValue(
      'gad',
    )
    expect(screen.getByRole('button', { name: 'Layers panel' })).toBeInTheDocument()
  })

  it('puts the image, appearance, colour, genes and clusters in their sections', () => {
    renderPanel()
    for (const name of [/^Image/, /^Transcripts/, /^Annotations/]) {
      fireEvent.click(screen.getByRole('button', { name }))
    }

    const image = screen.getByRole('region', { name: /^Image/ })
    const cells = screen.getByRole('region', { name: /^Cells/ })
    const transcripts = screen.getByRole('region', { name: /^Transcripts/ })
    const shapes = screen.getByRole('region', { name: /^Annotations/ })

    expect(within(image).getByLabelText('Dataset image opacity')).toBeInTheDocument()
    expect(within(cells).getByLabelText('Cell fill opacity')).toBeInTheDocument()
    expect(within(cells).getByLabelText('Cell color')).toBeInTheDocument()
    expect(within(cells).getByLabelText('Annotation set')).toBeInTheDocument()
    // Annotation set follows Cell color, before the genes (a11y-ui review
    // ISS-175).
    const order = [
      within(cells).getByLabelText('Cell color'),
      within(cells).getByLabelText('Annotation set'),
      within(cells).getByRole('heading', { name: 'Genes' }),
    ]
    for (const [before, after] of order.slice(0, -1).map((el, i) => [el, order[i + 1]])) {
      expect(before?.compareDocumentPosition(after as Node) ?? 0).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )
    }
    expect(within(transcripts).getByLabelText('Feature filter')).toBeInTheDocument()
    expect(
      within(shapes).getByRole('heading', { name: 'GeoJSON shapes' }),
    ).toBeInTheDocument()
  })

  it('offers Gene expression only once a gene is picked (15.5-B)', () => {
    const { rerender } = renderPanel()
    const options = () =>
      within(screen.getByLabelText('Cell color'))
        .getAllByRole('option')
        .map((option) => option.textContent)

    expect(options()).not.toContain('Gene expression')

    rerender(
      <StatefulLayerPanel
        panel={{ sections: [header('cells', 'Cells')] }}
        collapsed={false}
        onCollapsedChange={vi.fn()}
        image={testImageSectionModel()}
        cells={testCellsSectionModel({ colour: { selectedGeneCount: 1 } })}
        transcripts={testTranscriptsSectionModel()}
        annotations={testAnnotationsSectionModel()}
        viewOptions={testDatasetInfoModel().viewOptions}
      />,
    )
    expect(options()).toContain('Gene expression')
  })

  it('opens the sections a link names, and reports changes', () => {
    const onExpandedChange = vi.fn()
    renderPanel({ expanded: ['image', 'transcripts'], onExpandedChange })

    expect(screen.getByRole('button', { name: /^Image/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('button', { name: /^Cells/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    fireEvent.click(screen.getByRole('button', { name: /^Cells/ }))
    expect(onExpandedChange).toHaveBeenCalledWith(['image', 'cells', 'transcripts'])
  })

  it('opens the panel and Cells to reveal Clusters, and focuses it', () => {
    const onCollapsedChange = vi.fn()
    const onExpandedChange = vi.fn()
    const props = {
      collapsed: true,
      onCollapsedChange,
      expanded: ['image'] as const,
      onExpandedChange,
    }
    const { rerender } = renderPanel(props)
    const reveal = { section: 'cells', anchor: 'clusters', key: 1 } as const

    rerender(<StatefulLayerPanel {...panelProps()} {...props} reveal={reveal} />)
    expect(onCollapsedChange).toHaveBeenCalledWith(false)
    expect(onExpandedChange).toHaveBeenCalledWith(['image', 'cells'])
    // Still collapsed, so nothing takes focus yet.
    expect(document.body).toHaveFocus()

    rerender(
      <StatefulLayerPanel
        {...panelProps()}
        {...props}
        collapsed={false}
        reveal={reveal}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Clusters' })).toHaveFocus()
  })

  // a11y-ui review ISS-016: a reveal jumps where motion is reduced.
  it('scrolls a revealed section smoothly, or at once where motion is reduced', () => {
    const scrolls: (ScrollIntoViewOptions | boolean | undefined)[] = []
    const scrollIntoView = vi.fn((options?: ScrollIntoViewOptions | boolean) => {
      scrolls.push(options)
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    })
    const matchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query.includes('reduce'),
    })) as unknown as typeof window.matchMedia
    try {
      const props = {
        collapsed: false,
        onCollapsedChange: vi.fn(),
        expanded: ['cells'] as const,
        onExpandedChange: vi.fn(),
      }
      const { rerender } = renderPanel(props)
      rerender(
        <StatefulLayerPanel
          {...panelProps()}
          {...props}
          reveal={{ section: 'cells', anchor: 'clusters', key: 1 }}
        />,
      )
      expect(scrolls.at(-1)).toEqual({ block: 'start', behavior: 'auto' })

      window.matchMedia = (() => ({
        matches: false,
      })) as unknown as typeof window.matchMedia
      rerender(
        <StatefulLayerPanel
          {...panelProps()}
          {...props}
          reveal={{ section: 'cells', anchor: 'clusters', key: 2 }}
        />,
      )
      expect(scrolls.at(-1)).toEqual({ block: 'start', behavior: 'smooth' })
    } finally {
      window.matchMedia = matchMedia
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })
})
