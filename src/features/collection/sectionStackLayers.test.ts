import type { PickingInfo } from '@deck.gl/core'
import { describe, expect, it } from 'vitest'
import { micrometers } from '../../data/coords'
import type { SpatialElement } from '../../datasets/spatialDataset'
import {
  previewBounds,
  type PreviewCells,
  type PreviewClasses,
  type PreviewScores,
  type PreviewValues,
} from './collectionPreviewData'
import {
  contextPointCount,
  sectionStackLayers,
  stackCellColors,
  stackPick,
  stackPickDepth,
  stackPickPosition,
  stackPickText,
  type SectionStackLayerOptions,
  type StackSectionInput,
} from './sectionStackLayers'
import { linkedSectionOutlines } from './linkedSectionLayers'
import { sectionModelMatrix, type StackFrame } from './sectionStackModel'
import { DEFAULT_STACK_IMAGE_OPACITY } from './stackImageModel'
import type { StackImagePlane } from './stackImageTexture'
import { stackTranscripts } from './stackTranscriptsModel'
import { stackPythonLayers } from './stackPythonLayers'
import type { ComposedPythonOverlay } from '../../rendering/pythonOverlay'

const OPTIONS: SectionStackLayerOptions = {
  colorScale: 'plasma',
  radiusScale: 2,
  showContext: true,
}

const CELLS: PreviewCells = (() => {
  const positions = new Float32Array([0, 0, 10, 20, 30, 5])
  const bounds = previewBounds(positions)
  if (bounds === null) throw new Error('Expected cells.')
  return { positions, cellIds: ['cell-0', 'cell-1', 'cell-2'], bounds }
})()
const SCORES: PreviewScores = {
  positions: CELLS.positions,
  scores: new Float32Array([3, 0, 1]),
  ids: ['cell-0', 'cell-1', 'cell-2'],
  maxScore: 3,
}
const CLASSES: PreviewClasses = {
  classes: [
    { id: 'neuron', label: 'Neuron', cellCount: 2 },
    { id: 'glia', label: 'Glia', cellCount: 1 },
  ],
  classOf: Int32Array.from([0, 1, 0]),
  members: [Uint32Array.of(0, 2), Uint32Array.of(1)],
}
// Cell 1 has no value.
const VALUES: PreviewValues = {
  values: Float64Array.of(0, Number.NaN, 10),
  count: 2,
  min: 0,
  max: 10,
}
const TRACK = { id: 'h5ad:qv', label: 'qv', min: 0, max: 10 }
// The same cells placed in 3D, and their scores with each one's z.
const DEEP_CELLS: PreviewCells = {
  ...CELLS,
  depths: { values: Float32Array.of(4, 8, 12), min: 4, max: 12 },
}
const DEEP_SCORES: PreviewScores = { ...SCORES, depths: Float32Array.of(4, 8, 12) }
const MATRIX = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -15, 10, 40, 1)

function section(overrides: Partial<StackSectionInput> = {}): StackSectionInput {
  return {
    cells: CELLS,
    classes: null,
    overlay: null,
    modelMatrix: MATRIX,
    scaleMin: 0,
    scaleMax: 4,
    ...overrides,
  }
}

interface LayerProps {
  readonly id: string
  readonly data: {
    readonly length: number
    readonly attributes: Readonly<
      Record<string, { readonly value: Float32Array | Uint8Array; readonly size: number }>
    >
  }
  readonly modelMatrix: Float32Array
  readonly getRadius?: number
  readonly billboard: boolean
  readonly pickable: boolean
  readonly parameters?: {
    readonly depthWriteEnabled?: boolean
    readonly depthCompare?: string
  }
  readonly image?: unknown
  readonly bounds?: readonly number[]
  readonly opacity?: number
  readonly radiusMinPixels?: number
  readonly visible?: boolean
}

function props(layer: unknown): LayerProps {
  return (layer as { readonly props: LayerProps }).props
}

function pick(id: string, index: number): PickingInfo {
  return { layer: { id }, index } as unknown as PickingInfo
}

describe('sectionStackLayers', () => {
  it('lifts each section’s cells to its depth with its model matrix', () => {
    const { layers, targets } = sectionStackLayers([section(), null], OPTIONS)

    expect(layers).toHaveLength(1)
    const cells = props(layers[0])
    expect(cells.id).toBe('section-stack-0-cells')
    expect(cells.modelMatrix).toBe(MATRIX)
    expect(cells.billboard).toBe(true)
    expect(cells.pickable).toBe(true)
    expect([...cells.data.attributes.getPosition!.value]).toEqual([
      0, -0, 10, -20, 30, -5,
    ])
    expect(stackPick(pick('section-stack-0-cells', 2), targets)).toEqual({
      section: 0,
      kind: 'cell',
      index: 2,
    })
  })

  it('draws scoring cells solid, highest last, over a faint outline that hides nothing', () => {
    const input = section({ overlay: { kind: 'scores', scores: SCORES } })
    const { layers, targets } = sectionStackLayers([input], OPTIONS)

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-scored',
      'section-stack-0-context',
    ])
    const scored = props(layers[0])
    expect([...scored.data.attributes.getPosition!.value]).toEqual([30, -5, 0, -0])
    const context = props(layers[1])
    expect(context.data.length).toBe(3)
    expect(context.pickable).toBe(false)
    expect(context.parameters?.depthWriteEnabled).toBe(false)

    // The second point drawn is the highest score, cell 0's.
    const picked = stackPick(pick('section-stack-0-scored', 1), targets)
    expect(picked).toEqual({ section: 0, kind: 'score', index: 0 })
    expect(stackPickText(picked!, 'S1', input, ['Aqp4'])).toBe('S1 · Aqp4 3')
    expect(stackPickText(picked!, 'S1', input, ['Aqp4', 'Gfap'])).toBe('S1 · Score 3')

    expect(
      sectionStackLayers([input], { ...OPTIONS, showContext: false }).layers.map(
        (layer) => props(layer).id,
      ),
    ).toEqual(['section-stack-0-scored'])
  })

  it('draws shown classes solid and hidden ones as the outline', () => {
    const input = section({
      classes: CLASSES,
      overlay: { kind: 'classes', classOf: CLASSES.classOf, colors: ['#ff0000', null] },
    })
    const { layers, targets } = sectionStackLayers([input], OPTIONS)

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-classes',
      'section-stack-0-context',
    ])
    const shown = props(layers[0])
    expect([...shown.data.attributes.getPosition!.value]).toEqual([0, -0, 30, -5])
    expect([...shown.data.attributes.getFillColor!.value]).toEqual([
      255, 0, 0, 255, 255, 0, 0, 255,
    ])
    expect([...props(layers[1]).data.attributes.getPosition!.value]).toEqual([10, -20])

    const picked = stackPick(pick('section-stack-0-classes', 1), targets)
    expect(picked).toEqual({ section: 0, kind: 'cell', index: 2 })
    expect(stackPickText(picked!, 'S1', input, [])).toBe('S1 · cell-2 · Neuron')
  })

  it('sizes cells by their radii, gathered with the cells each layer draws', () => {
    const radius = Float32Array.of(4, 5, 6)
    const input = section({
      cells: { ...CELLS, radius },
      classes: CLASSES,
      overlay: { kind: 'classes', classOf: CLASSES.classOf, colors: ['#ff0000', null] },
    })
    const { layers } = sectionStackLayers([input], OPTIONS)

    expect([...props(layers[0]).data.attributes.getRadius!.value]).toEqual([4, 6])
    expect([...props(layers[1]).data.attributes.getRadius!.value]).toEqual([5])

    // Visium spots share one radius; cells without an area are 10 µm across.
    const spots = props(
      sectionStackLayers([section({ cells: { ...CELLS, radius: 27.5 } })], OPTIONS)
        .layers[0],
    )
    expect(spots.getRadius).toBe(27.5)
    expect(spots.data.attributes.getRadius).toBeUndefined()
    expect(props(sectionStackLayers([section()], OPTIONS).layers[0]).getRadius).toBe(5)
  })

  it('draws cells with a value of the track solid, those without as the outline', () => {
    const input = section({ overlay: { kind: 'values', values: VALUES, track: TRACK } })
    const { layers, targets } = sectionStackLayers([input], OPTIONS)

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-values',
      'section-stack-0-context',
    ])
    const shown = props(layers[0])
    expect([...shown.data.attributes.getPosition!.value]).toEqual([0, -0, 30, -5])
    // The main view's metadata colours, lowest to highest.
    expect([...shown.data.attributes.getFillColor!.value]).toEqual([
      42, 110, 126, 255, 253, 231, 37, 255,
    ])
    expect([...props(layers[1]).data.attributes.getPosition!.value]).toEqual([10, -20])

    const picked = stackPick(pick('section-stack-0-values', 1), targets)
    expect(picked).toEqual({ section: 0, kind: 'cell', index: 2 })
    expect(stackPickText(picked!, 'S1', input, [])).toBe('S1 · cell-2 · qv 10')

    // Another range recolours the same cells.
    const wider = sectionStackLayers(
      [
        section({
          overlay: { kind: 'values', values: VALUES, track: { ...TRACK, max: 20 } },
        }),
      ],
      OPTIONS,
    )
    expect([...props(wider.layers[0]).data.attributes.getFillColor!.value]).toEqual([
      42, 110, 126, 255, 116, 177, 101, 255,
    ])
  })

  it('draws the main view’s own colours on its cells, by ID (plan 24, 43)', () => {
    const byId = new Map([
      ['cell-2', [10, 20, 30, 200] as const],
      ['cell-0', [1, 2, 3] as const],
    ])
    const overlay = stackCellColors(CELLS, byId)
    expect(stackCellColors(CELLS, byId)).toBe(overlay)
    const input = section({ overlay })
    const { layers, targets } = sectionStackLayers([input], OPTIONS)

    // cell-1 has no colour in the main view, so is drawn plain.
    expect(layers.map((layer) => props(layer).id)).toEqual(['section-stack-0-colors'])
    expect([...props(layers[0]).data.attributes.getFillColor!.value]).toEqual([
      1, 2, 3, 255, 72, 68, 58, 220, 10, 20, 30, 200,
    ])
    const picked = stackPick(pick('section-stack-0-colors', 2), targets)
    expect(stackPickText(picked!, 'S1', input, [])).toBe('S1 · cell-2')
  })

  // A cell without a transcript count has alpha NaN under Transcript count;
  // drawn as alpha 0 it would vanish from the 3D view.
  it('draws cells the main view gives no usable colour plain, and none coloured when no cell has one', () => {
    const overlay = stackCellColors(
      CELLS,
      new Map([
        ['cell-0', [72, 68, 58, Number.NaN]],
        ['cell-1', [5, 6, 7, 255]],
      ]),
    )

    expect([...(overlay?.colors ?? [])]).toEqual([
      72, 68, 58, 220, 5, 6, 7, 255, 72, 68, 58, 220,
    ])
    expect(
      stackCellColors(
        CELLS,
        new Map(
          ['cell-0', 'cell-1', 'cell-2'].map((id) => [id, [72, 68, 58, Number.NaN]]),
        ),
      ),
    ).toBeNull()
  })

  it('hands deck.gl the same data while only the depth changes', () => {
    const input = section({ overlay: { kind: 'scores', scores: SCORES } })
    const first = sectionStackLayers([input], OPTIONS).layers
    const second = sectionStackLayers(
      [{ ...input, modelMatrix: Float32Array.of(...MATRIX.slice(0, 14), 80, 1) }],
      OPTIONS,
    ).layers

    expect(props(second[0]).data).toBe(props(first[0]).data)
    expect(props(second[1]).data).toBe(props(first[1]).data)
  })

  it('draws cells placed in 3D at their own z', () => {
    const plain = sectionStackLayers([section({ cells: DEEP_CELLS })], OPTIONS)
    const cells = props(plain.layers[0])

    expect(cells.data.attributes.getPosition!.size).toBe(3)
    expect([...cells.data.attributes.getPosition!.value]).toEqual([
      0, -0, 4, 10, -20, 8, 30, -5, 12,
    ])
    const picked = stackPick(pick('section-stack-0-cells', 1), plain.targets)
    expect(stackPickDepth(picked!, section({ cells: DEEP_CELLS }))).toBe(8)

    // Scores keep their cells' z, highest last.
    const scoredInput = section({
      cells: DEEP_CELLS,
      overlay: { kind: 'scores', scores: DEEP_SCORES },
    })
    const scored = sectionStackLayers([scoredInput], OPTIONS)
    expect([...props(scored.layers[0]).data.attributes.getPosition!.value]).toEqual([
      30, -5, 12, 0, -0, 4,
    ])
    expect([...props(scored.layers[1]).data.attributes.getPosition!.value]).toHaveLength(
      9,
    )
    const pickedScore = stackPick(pick('section-stack-0-scored', 0), scored.targets)
    expect(stackPickDepth(pickedScore!, scoredInput)).toBe(12)
    // Where each was picked, in its dataset's coordinates.
    expect(stackPickPosition(picked!, section({ cells: DEEP_CELLS }))).toEqual([10, 20])
    expect(stackPickPosition(pickedScore!, scoredInput)).toEqual([30, 5])

    // Shown and hidden classes alike.
    const classes = sectionStackLayers(
      [
        section({
          cells: DEEP_CELLS,
          classes: CLASSES,
          overlay: {
            kind: 'classes',
            classOf: CLASSES.classOf,
            colors: ['#ff0000', null],
          },
        }),
      ],
      OPTIONS,
    )
    expect([...props(classes.layers[0]).data.attributes.getPosition!.value]).toEqual([
      0, -0, 4, 30, -5, 12,
    ])
    expect([...props(classes.layers[1]).data.attributes.getPosition!.value]).toEqual([
      10, -20, 8,
    ])

    // Cells in their section's plane have no depth of their own.
    expect(stackPickDepth(picked!, section())).toBeNull()
  })

  it('picks nothing from the outline or outside the cells', () => {
    const { targets } = sectionStackLayers([section()], OPTIONS)

    expect(stackPick(pick('section-stack-0-context', 0), targets)).toBeNull()
    expect(stackPick(pick('section-stack-0-cells', -1), targets)).toBeNull()
  })
})

describe('Python layers in the 3D cell view (plan 29)', () => {
  // Overview rows by cell ID: cell-2 is row 0, cell-0 row 2, cell-1 row 1.
  const ROWS: Readonly<Record<string, number>> = { 'cell-2': 0, 'cell-1': 1, 'cell-0': 2 }
  const rowOf = (cellId: string) => ROWS[cellId]

  function composed(change: Partial<ComposedPythonOverlay>): ComposedPythonOverlay {
    return { colors: null, hidden: null, highlights: [], ...change }
  }

  it('matches Python’s rows to the cells by ID', () => {
    // Row 0 (cell-2) red; row 1 (cell-1) hidden.
    const layers = stackPythonLayers(
      {
        composed: composed({
          colors: Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0),
          hidden: Uint8Array.of(0, 1, 0),
          highlights: [
            { name: 'Ring', color: [255, 255, 255], rows: Uint32Array.of(0, 2) },
          ],
        }),
        names: ['Result', 'Ring'],
        rowOf,
      },
      CELLS,
    )

    expect([...(layers?.colors ?? [])]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 255])
    expect([...(layers?.hidden ?? [])]).toEqual([0, 1, 0])
    expect([...(layers?.highlights[0]?.cells ?? [])]).toEqual([2, 0])
  })

  it('has nothing to draw when Python has drawn nothing', () => {
    expect(
      stackPythonLayers({ composed: composed({}), names: [], rowOf }, CELLS),
    ).toBeNull()
  })

  it('draws coloured cells solid, the rest faint, rings above, and hidden cells nowhere', () => {
    const python = stackPythonLayers(
      {
        composed: composed({
          colors: Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0),
          hidden: Uint8Array.of(0, 1, 0),
          highlights: [{ name: 'Ring', color: [255, 255, 255], rows: Uint32Array.of(0) }],
        }),
        names: ['Result', 'Ring'],
        rowOf,
      },
      CELLS,
    )
    // The class colouring it takes over.
    const input = section({
      classes: CLASSES,
      overlay: {
        kind: 'classes',
        classOf: CLASSES.classOf,
        colors: ['#00ff00', '#0000ff'],
      },
      python,
    })
    const { layers, targets } = sectionStackLayers([input], OPTIONS)

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-python',
      'section-stack-0-python-ring-Ring',
      'section-stack-0-context',
    ])
    const solid = props(layers[0])
    // Cell 2 (row 0) in red; cell 0 faint; cell 1 hidden.
    expect([...solid.data.attributes.getPosition!.value]).toEqual([30, -5])
    expect([...solid.data.attributes.getFillColor!.value]).toEqual([255, 0, 0, 255])
    expect([...props(layers[2]).data.attributes.getPosition!.value]).toEqual([0, -0])
    expect(props(layers[1]).pickable).toBe(false)
    expect(stackPick(pick('section-stack-0-python', 0), targets)).toEqual({
      section: 0,
      kind: 'cell',
      index: 2,
    })

    // Other cells off: only the coloured one and its ring.
    const hidden = sectionStackLayers([input], { ...OPTIONS, showContext: false })
    expect(hidden.layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-python',
      'section-stack-0-python-ring-Ring',
    ])
  })

  it('keeps the section’s own colouring under rings alone', () => {
    const python = stackPythonLayers(
      {
        composed: composed({
          highlights: [{ name: 'Ring', color: [255, 255, 255], rows: Uint32Array.of(1) }],
        }),
        names: ['Ring'],
        rowOf,
      },
      CELLS,
    )
    const { layers } = sectionStackLayers([section({ python })], OPTIONS)

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-cells',
      'section-stack-0-python-ring-Ring',
    ])
  })
})

// What a section draws beside its cells: its image under them, its outlines
// and transcripts over them, each placed by the section's model matrix alone.
describe('sectionStackLayers section images, outlines and transcripts', () => {
  const PLANE: StackImagePlane = {
    image: { width: 4, height: 2 } as unknown as HTMLCanvasElement,
    bounds: [0, -50, 100, 0],
    level: { level: 2, width: 4, height: 2 },
  }
  const square = (id: string, x: number, y: number): SpatialElement => ({
    id,
    geometry: {
      kind: 'polygon',
      rings: [
        [
          { x: micrometers(x - 2), y: micrometers(y - 2) },
          { x: micrometers(x + 2), y: micrometers(y - 2) },
          { x: micrometers(x + 2), y: micrometers(y + 2) },
          { x: micrometers(x - 2), y: micrometers(y + 2) },
        ],
      ],
    },
  })
  const OUTLINES = linkedSectionOutlines(
    [square('cell-0', 0, 0), square('cell-1', 10, 20)],
    CELLS,
  )
  const TRANSCRIPTS = stackTranscripts(
    [
      {
        id: 't0',
        cellId: null,
        featureName: 'Aqp4',
        fovName: null,
        position: { x: micrometers(3), y: micrometers(4) },
        qv: 30,
      },
    ],
    false,
    () => [10, 20, 30, 235],
  )

  it('draws nothing beside the cells until they are given', () => {
    const ids = sectionStackLayers([section()], OPTIONS).layers.map(
      (layer) => props(layer).id,
    )

    expect(ids).toEqual(['section-stack-0-cells'])
    // Given as nothing, as a toggle left off gives them.
    expect(
      sectionStackLayers(
        [section({ image: null, outlines: null, transcripts: null })],
        OPTIONS,
      ).layers,
    ).toHaveLength(1)
  })

  it('draws a section’s image as a plane at its depth, first, behind every cell', () => {
    const second = Float32Array.of(...MATRIX.slice(0, 14), 80, 1)
    const { layers } = sectionStackLayers(
      [
        section({ image: PLANE }),
        section({ modelMatrix: second, overlay: { kind: 'scores', scores: SCORES } }),
        section({ modelMatrix: second, image: PLANE }),
      ],
      OPTIONS,
    )

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-image',
      'section-stack-2-image',
      'section-stack-0-cells',
      'section-stack-1-scored',
      'section-stack-2-cells',
      'section-stack-1-context',
    ])
    const plane = props(layers[0])
    // At its section's depth, by the same model matrix as its cells.
    expect(plane.modelMatrix).toBe(MATRIX)
    expect(props(layers[1]).modelMatrix).toBe(second)
    expect(plane.image).toBe(PLANE.image)
    expect([...plane.bounds!]).toEqual([0, -50, 100, 0])
    // Not picked, and writing no depth, so it hides no cell.
    expect(plane.pickable).toBe(false)
    expect(plane.parameters?.depthWriteEnabled).toBe(false)
    expect(plane.opacity).toBe(DEFAULT_STACK_IMAGE_OPACITY)
  })

  it('draws the images in the order given, farthest from the camera first', () => {
    const second = Float32Array.of(...MATRIX.slice(0, 14), 80, 1)
    const imageIds = (imageOrder?: readonly number[]) =>
      sectionStackLayers(
        [
          section({ image: PLANE }),
          section({ modelMatrix: second, image: PLANE }),
          section({ modelMatrix: second, image: PLANE }),
        ],
        imageOrder === undefined ? OPTIONS : { ...OPTIONS, imageOrder },
      )
        .layers.map((layer) => props(layer).id)
        .filter((id) => id?.endsWith('-image'))

    expect(imageIds()).toEqual([
      'section-stack-0-image',
      'section-stack-1-image',
      'section-stack-2-image',
    ])
    expect(imageIds([2, 0, 1])).toEqual([
      'section-stack-2-image',
      'section-stack-0-image',
      'section-stack-1-image',
    ])
    // A section the order leaves out is drawn after, in section order.
    expect(imageIds([1])).toEqual([
      'section-stack-1-image',
      'section-stack-0-image',
      'section-stack-2-image',
    ])
  })

  it('draws the images at the Image opacity', () => {
    const { layers } = sectionStackLayers([section({ image: PLANE })], {
      ...OPTIONS,
      imageOpacity: 0.25,
    })

    expect(props(layers[0]).opacity).toBe(0.25)
  })

  it('draws the outlines over the cells, in the section’s place, in their cells’ colours', () => {
    const input = section({
      outlines: OUTLINES,
      overlay: { kind: 'scores', scores: SCORES },
    })
    const { layers, targets } = sectionStackLayers([input], {
      ...OPTIONS,
      outlineOpacity: 0.5,
    })

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-scored',
      'section-stack-0-outlines-cell-boundary-paths',
      'section-stack-0-context',
    ])
    const paths = props(layers[1])
    expect(paths.modelMatrix).toBe(MATRIX)
    expect(paths.pickable).toBe(false)
    // Drawn over the cells of every section, with no depth test: they lie in
    // the plane the cells' balls cross.
    expect(paths.parameters).toMatchObject({
      depthCompare: 'always',
      depthWriteEnabled: false,
    })
    expect(paths.data.length).toBe(2)
    // The scored cell's outline takes its score's colour; the unscored one
    // keeps the unscored cells' grey.
    const colors = [...paths.data.attributes.getColor!.value]
    const second = (paths.data as unknown as { readonly startIndices: ArrayLike<number> })
      .startIndices[1]!
    expect(colors.length).toBe((paths.data.attributes.getPath!.value.length / 3) * 4)
    expect(colors.slice(0, 3)).not.toEqual(colors.slice(second * 4, second * 4 + 3))
    // Outlines are not a pick target.
    expect([...targets.keys()]).toEqual(['section-stack-0-scored'])
  })

  it('leaves out outlines that hold no cell', () => {
    const none = linkedSectionOutlines([], CELLS)

    expect(
      sectionStackLayers([section({ outlines: none })], OPTIONS).layers.map(
        (layer) => props(layer).id,
      ),
    ).toEqual(['section-stack-0-cells'])
  })

  it('draws the transcripts over the cells, in their genes’ colours, in the section’s plane', () => {
    const { layers } = sectionStackLayers(
      [section({ transcripts: TRANSCRIPTS })],
      OPTIONS,
    )

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-cells',
      'section-stack-0-transcripts',
    ])
    const points = props(layers[1])
    expect(points.modelMatrix).toBe(MATRIX)
    expect([...points.data.attributes.getPosition!.value]).toEqual([3, -4])
    expect([...points.data.attributes.getFillColor!.value]).toEqual([10, 20, 30, 235])
    expect(points.pickable).toBe(false)
    expect(points.billboard).toBe(true)
    expect(points.parameters?.depthCompare).toBe('always')
  })

  it('draws no transcripts layer for a read that found none', () => {
    const none = stackTranscripts([], false)

    expect(
      sectionStackLayers([section({ transcripts: none })], OPTIONS).layers,
    ).toHaveLength(1)
  })

  it('leaves the faint cells out while asked to, and keeps the solid ones', () => {
    const input = section({ overlay: { kind: 'scores', scores: SCORES } })
    const visible = (contextVisible: boolean | undefined) =>
      sectionStackLayers([input], {
        ...OPTIONS,
        ...(contextVisible === undefined ? {} : { contextVisible }),
      }).layers.map((layer) => [props(layer).id, props(layer).visible])

    expect(visible(undefined)).toEqual([
      ['section-stack-0-scored', true],
      ['section-stack-0-context', true],
    ])
    // Hidden, not removed, so the cells stay on the GPU for the camera's rest.
    expect(visible(false)).toEqual([
      ['section-stack-0-scored', true],
      ['section-stack-0-context', false],
    ])
  })

  it('counts the cells a stack blends as its faint outline', () => {
    const scored = section({ overlay: { kind: 'scores', scores: SCORES } })
    const classed = section({
      classes: CLASSES,
      overlay: { kind: 'classes', classOf: CLASSES.classOf, colors: ['#ff0000', null] },
    })

    // Every cell of a section coloured by scores, classes or values; none for
    // cells drawn solid without colouring, or without the outline.
    expect(contextPointCount([scored, classed, section(), null], true)).toBe(6)
    expect(contextPointCount([scored, classed], false)).toBe(0)
    expect(contextPointCount([section()], true)).toBe(0)
  })

  it('draws images under everything, outlines and transcripts over it, faint cells last', () => {
    const { layers } = sectionStackLayers(
      [
        section({
          image: PLANE,
          outlines: OUTLINES,
          transcripts: TRANSCRIPTS,
          overlay: { kind: 'scores', scores: SCORES },
        }),
      ],
      OPTIONS,
    )

    expect(layers.map((layer) => props(layer).id)).toEqual([
      'section-stack-0-image',
      'section-stack-0-scored',
      'section-stack-0-outlines-cell-boundary-paths',
      'section-stack-0-transcripts',
      'section-stack-0-context',
    ])
  })

  it('hands deck.gl the same outline style while only the depth changes', () => {
    const input = section({
      outlines: OUTLINES,
      overlay: { kind: 'scores', scores: SCORES },
    })
    const first = sectionStackLayers([input], OPTIONS).layers
    const second = sectionStackLayers(
      [{ ...input, modelMatrix: Float32Array.of(...MATRIX.slice(0, 14), 80, 1) }],
      OPTIONS,
    ).layers

    expect(props(second[1]).data).toBe(props(first[1]).data)
  })

  // A section's collection `transform` is in its model matrix, which places
  // every layer it draws (the sibling branch's per-section transforms).
  describe('through a section’s transform', () => {
    const FRAME: StackFrame = {
      centerX: 0,
      centerY: 0,
      centerZ: 0,
      width: 100,
      height: 100,
      depth: 0,
    }
    // A quarter turn: x' = −y, y' = x, in the data's coordinates.
    const turned = {
      entry: {
        path: 's.zarr',
        url: 'https://example.test/s.zarr',
        name: 's',
        coordinateSystem: 'block',
        transform: { a: 0, b: -1, c: 0, d: 1, e: 0, f: 0 },
      },
      z: 0,
    }
    // Where the matrix puts a point drawn at (x, y) in the section's own
    // coordinates, as deck.gl gives it, (x, −y).
    const placed = (matrix: Float32Array, x: number, y: number) => {
      const [m0 = 0, m1 = 0, , , m4 = 0, m5 = 0, , , , , , , tx = 0, ty = 0] = matrix
      return [m0 * x + m4 * y + tx + 0, m1 * x + m5 * y + ty + 0]
    }

    it('turns the image plane, the outlines and the transcripts with the cells', () => {
      const matrix = sectionModelMatrix(FRAME, turned, 1)
      const { layers } = sectionStackLayers(
        [
          section({
            modelMatrix: matrix,
            image: PLANE,
            outlines: OUTLINES,
            transcripts: TRANSCRIPTS,
          }),
        ],
        OPTIONS,
      )

      // One matrix places the cells and all that is drawn beside them.
      expect(layers.map((layer) => props(layer).id)).toEqual([
        'section-stack-0-image',
        'section-stack-0-cells',
        'section-stack-0-outlines-cell-boundary-paths',
        'section-stack-0-transcripts',
      ])
      for (const layer of layers) expect(props(layer).modelMatrix).toBe(matrix)

      // The matrix turns: the data point (10, 20) of the section is at (−20,
      // 10) in the frame, which deck.gl draws at (−20, −10), and the plane's
      // corners and the cell's outline turn with it.
      expect(placed(matrix, 10, -20)).toEqual([-20, -10])
      const [left = 0, bottom = 0, right = 0, top = 0] = PLANE.bounds
      expect(placed(matrix, left, bottom)).toEqual([-50, 0])
      expect(placed(matrix, right, top)).toEqual([0, -100])
      // The same plane in a section without a transform stays as read.
      const plain = {
        ...turned.entry,
        transform: undefined,
      } as unknown as typeof turned.entry
      const upright = sectionModelMatrix(FRAME, { ...turned, entry: plain }, 1)
      expect(placed(upright, right, top)).toEqual([100, 0])
    })
  })
})
