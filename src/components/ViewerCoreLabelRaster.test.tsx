import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LabelRasterRegion } from '../datasets/labelRaster'
import type { LabelRasterColorizer } from '../rendering/labelRasterColors'
import { packLabelRasterColor } from '../rendering/labelRasterColors'
import { asCellId } from '../data/cellid'
import type { CellBoundaryDatum, OverviewCellDatum } from '../rendering/deckLayers'
import type { LabelRasterCanvasProps } from './LabelRasterCanvas'
import { ViewerCore } from './ViewerCore'
import type { ViewerLabelRaster } from './viewerCoreTypes'

const drawn = vi.hoisted(() => ({
  layerIds: [] as string[],
  raster: undefined as unknown,
  rasterRenders: 0,
}))

vi.mock('@deck.gl/react', () => ({
  DeckGL: ({ layers = [] }: { readonly layers?: readonly unknown[] }) => {
    drawn.layerIds = layers.map((layer) => (layer as { readonly id: string }).id)
    return <div data-testid="deckgl" />
  },
}))

vi.mock('./LabelRasterCanvas', () => ({
  LabelRasterCanvas: (props: unknown) => {
    drawn.raster = props
    drawn.rasterRenders += 1
    return <canvas className="label-raster-canvas" aria-hidden="true" />
  },
}))

afterEach(() => {
  drawn.layerIds = []
  drawn.raster = undefined
  drawn.rasterRenders = 0
})

const region = { name: 'seg' } as unknown as LabelRasterRegion
const source = { regions: [region] }

function raster(extra: Partial<ViewerLabelRaster> = {}): ViewerLabelRaster {
  return { source, outlines: true, ...extra }
}

function cell(id: string): OverviewCellDatum {
  return {
    id,
    position: [0, 0, 0],
    radiusPixels: 4,
    fillColor: [72, 68, 58, 150],
  }
}

const OUTLINE: CellBoundaryDatum = {
  id: 'aaaaaaaa-1',
  polygon: [
    [-5, -5, 0],
    [5, -5, 0],
    [5, 5, 0],
    [-5, 5, 0],
  ],
  fillColor: [32, 102, 83, 34],
  lineColor: [174, 241, 214, 230],
}

function props(): LabelRasterCanvasProps {
  return drawn.raster as LabelRasterCanvasProps
}

const colour = (colorize: LabelRasterColorizer, label: number, cellId?: string) => {
  const packed = colorize(label, cellId)
  return Array.from(new Uint8Array(new Uint32Array([packed]).buffer))
}

describe('ViewerCore with a labels raster', () => {
  it('draws the raster under the cells at the cell fill opacity, at the image plane', () => {
    const onStatus = vi.fn()
    const { container } = render(
      <ViewerCore
        cells={[cell('aaaaaaaa-1')]}
        cellFillOpacity={0.4}
        labelRaster={raster({ plane: { t: 2 }, onStatus })}
      />,
    )

    expect(container.querySelector('canvas.label-raster-canvas')).toBeInTheDocument()
    expect(props()).toMatchObject({
      source,
      opacity: 0.4,
      plane: { t: 2 },
      onStatus,
    })
    // Between the image canvas and the deck.gl layers.
    const [image, labels, deck] = [
      container.querySelector('canvas.morphology-canvas'),
      container.querySelector('canvas.label-raster-canvas'),
      container.querySelector('.deckgl-host'),
    ]
    expect(image?.compareDocumentPosition(labels as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(labels?.compareDocumentPosition(deck as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('draws no raster by default, or while the cell layers are hidden', () => {
    const { container, rerender } = render(<ViewerCore cells={[cell('aaaaaaaa-1')]} />)
    expect(container.querySelector('canvas.label-raster-canvas')).toBeNull()

    rerender(
      <ViewerCore
        cells={[cell('aaaaaaaa-1')]}
        cellLayersVisible={false}
        labelRaster={raster()}
      />,
    )
    expect(container.querySelector('canvas.label-raster-canvas')).toBeNull()
  })

  it('keeps the outlines hoverable but draws their lines and fills only when asked', () => {
    const view = (labelRaster: ViewerLabelRaster | null) => (
      <ViewerCore
        cells={[cell('aaaaaaaa-1')]}
        boundaries={[OUTLINE]}
        cellBoundaryHoverEnabled
        cellBoundaryOpacity={1}
        observationColorMode="annotations"
        annotationStyleColors={[
          { id: 'a', label: 'A', cellIds: [asCellId('aaaaaaaa-1')], color: '#ff0000' },
        ]}
        labelRaster={labelRaster}
      />
    )
    const { rerender } = render(view(null))

    expect(drawn.layerIds).toEqual(
      expect.arrayContaining([
        'cell-boundary-fills',
        'cell-boundary-paths',
        'cell-boundary-hit-areas',
      ]),
    )

    // Raster only: still read and pickable, not drawn.
    rerender(view(raster({ outlines: false })))
    expect(drawn.layerIds).toContain('cell-boundary-hit-areas')
    expect(drawn.layerIds).not.toContain('cell-boundary-paths')
    expect(drawn.layerIds).not.toContain('cell-boundary-fills')

    // Both.
    rerender(view(raster({ outlines: true })))
    expect(drawn.layerIds).toEqual(
      expect.arrayContaining(['cell-boundary-fills', 'cell-boundary-paths']),
    )
  })

  it("paints a label in its cell's class colour, and follows a new colouring", () => {
    const cells = [cell('aaaaaaaa-1'), cell('aaaaaaab-1')]
    const view = (color: string) => (
      <ViewerCore
        cells={cells}
        observationColorMode="annotations"
        annotationStyleColors={[
          { id: 'a', label: 'A', cellIds: [asCellId('aaaaaaaa-1')], color },
        ]}
        labelRaster={raster()}
      />
    )
    const { rerender } = render(view('#ff0000'))
    const first = props().colorizer

    expect(colour(first, 1, 'aaaaaaaa-1')).toEqual([255, 0, 0, 255])
    // A cell in no shown class (a hidden class) is not painted.
    expect(first(2, 'aaaaaaab-1')).toBe(0)
    // A label with no row has a colour of its own, not any class's.
    expect(first(3, undefined)).not.toBe(0)
    expect(first(3, undefined)).not.toBe(packLabelRasterColor(255, 0, 0))

    rerender(view('#00ff00'))

    expect(props().colorizer).not.toBe(first)
    expect(colour(props().colorizer, 1, 'aaaaaaaa-1')).toEqual([0, 255, 0, 255])
  })

  it('paints expressing cells in their expression colour and the rest in the zero colour', () => {
    const cells = [cell('aaaaaaaa-1'), cell('aaaaaaab-1')]
    render(
      <ViewerCore
        cells={cells}
        geneExpressionActive
        expressionElements={[
          { ...cell('aaaaaaaa-1'), fillColor: [240, 128, 120, 220], expressionCount: 7 },
        ]}
        labelRaster={raster()}
      />,
    )

    expect(colour(props().colorizer, 1, 'aaaaaaaa-1')).toEqual([240, 128, 120, 255])
    // Not expressing: the colour of a cell the gene does not mark.
    const zero = colour(props().colorizer, 2, 'aaaaaaab-1')
    expect(zero.slice(0, 3)).toEqual([72, 68, 58])
    expect(zero[3]).toBe(255)
  })
})
