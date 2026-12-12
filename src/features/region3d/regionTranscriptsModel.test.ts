import { describe, expect, it } from 'vitest'
import type { Color } from '@deck.gl/core'
import type { CellId } from '../../data/cellid'
import { micrometers, type DataPoint } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import type { TranscriptPoint } from '../../data/transcriptOverlay'
import type { SpatialElement } from '../../datasets/spatialDataset'
import { orbitAxisDirections } from '../../components/orbitAxesModel'
import {
  fittedRegionViewState,
  NUCLEUS_OUTLINE_COLOR,
  openingRegionDepthScaleLog2,
  packRegionTranscripts,
  REGION_CELL_PALETTE,
  regionCellBoxes,
  regionCellKey,
  regionCellPaletteIndices,
  regionCells,
  regionExtent,
  regionFrame,
  regionGeneLegend,
  regionLimitText,
  regionNucleusOverlapCount,
  regionNucleusPaths,
  regionNucleusRings,
  regionOutlinePaths,
  regionOutlineRings,
  regionOutlines,
  regionSummaryText,
  UNASSIGNED_COLOR,
  type RegionStyle,
} from './regionTranscriptsModel'

const BOX: RoiSelection = {
  kind: 'box',
  bbox: {
    minX: micrometers(100),
    minY: micrometers(200),
    maxX: micrometers(140),
    maxY: micrometers(220),
  },
}

function point(
  x: number,
  y: number,
  z: number | undefined,
  cell: string | null,
  featureName = 'EPCAM',
): TranscriptPoint {
  return {
    id: `${x}:${y}:${z ?? ''}`,
    cellId: cell === null ? null : cellId(cell),
    featureName,
    fovName: null,
    position: { x: micrometers(x), y: micrometers(y) },
    ...(z === undefined ? {} : { zLocation: z }),
    qv: 30,
  }
}

function square(x: number, y: number, size: number): DataPoint[] {
  return [
    { x: micrometers(x), y: micrometers(y) },
    { x: micrometers(x + size), y: micrometers(y) },
    { x: micrometers(x + size), y: micrometers(y + size) },
    { x: micrometers(x), y: micrometers(y + size) },
  ]
}

function outline(id: string, ring: DataPoint[]): SpatialElement {
  return { id: cellId(id), geometry: { kind: 'polygon', rings: [ring] } }
}

// Short IDs for reading; the region code takes any string a dataset gives.
function cellId(id: string): CellId {
  return id as CellId
}

const GENE_COLOR: Color = [10, 20, 30, 235]

function style(overrides: Partial<RegionStyle> = {}): RegionStyle {
  return {
    colorBy: 'cell',
    cellPalette: new Uint8Array([0, 1, 2, 3]),
    geneColor: () => GENE_COLOR,
    hiddenGenes: new Set(),
    showUnassigned: true,
    focus: null,
    opacity: 1,
    ...overrides,
  }
}

describe('regionFrame', () => {
  it('centres on the selection and spans the transcripts’ z', () => {
    const frame = regionFrame(BOX, [point(110, 205, 12, 'a'), point(130, 215, 20, 'b')])

    expect(frame).toEqual({
      centerX: 120,
      centerY: 210,
      width: 40,
      height: 20,
      zMin: 12,
      zMax: 20,
    })
  })

  it('is flat when no transcript has a z', () => {
    const frame = regionFrame(BOX, [point(110, 205, undefined, 'a')])

    expect([frame.zMin, frame.zMax]).toEqual([0, 0])
  })
})

describe('openingRegionDepthScaleLog2', () => {
  it('opens the z span about a quarter as deep as the region is wide', () => {
    // 100 µm wide, 15 µm deep: a quarter is 25 µm, ×1.7, so ×2.
    const frame = { centerX: 0, centerY: 0, width: 100, height: 60, zMin: 10, zMax: 25 }

    expect(openingRegionDepthScaleLog2(frame)).toBe(1)
  })

  it('keeps true depth for a deep region and a flat one, and stops at ×16', () => {
    expect(
      openingRegionDepthScaleLog2({
        centerX: 0,
        centerY: 0,
        width: 20,
        height: 20,
        zMin: 0,
        zMax: 15,
      }),
    ).toBe(0)
    expect(
      openingRegionDepthScaleLog2({
        centerX: 0,
        centerY: 0,
        width: 20,
        height: 20,
        zMin: 5,
        zMax: 5,
      }),
    ).toBe(0)
    expect(
      openingRegionDepthScaleLog2({
        centerX: 0,
        centerY: 0,
        width: 5_000,
        height: 20,
        zMin: 0,
        zMax: 1,
      }),
    ).toBe(4)
  })
})

describe('regionExtent', () => {
  it('stretches z with Depth', () => {
    const frame = regionFrame(BOX, [point(110, 205, 10, 'a'), point(120, 205, 16, 'a')])

    expect(regionExtent(frame, 4)).toEqual([40, 20, 24])
  })
})

describe('regionCells', () => {
  it('gives each cell a sorted slot, counts its transcripts and the unassigned', () => {
    const points = [
      point(110, 205, 12, 'b'),
      point(111, 205, 12, null),
      point(112, 205, 12, 'a'),
      point(113, 205, 12, 'b'),
    ]
    const cells = regionCells(points, ['c'])

    expect(cells.ids).toEqual(['a', 'b', 'c'])
    expect([...cells.transcriptCell]).toEqual([1, -1, 0, 1])
    expect([...cells.transcriptCounts]).toEqual([1, 2, 0])
    expect(cells.unassignedCount).toBe(1)
  })
})

describe('regionCellKey', () => {
  it('lists each cell by its colour, most transcripts first, up to the limit', () => {
    const points = [
      point(110, 205, 12, 'b'),
      point(111, 205, 12, null),
      point(112, 205, 12, 'a'),
      point(113, 205, 12, 'b'),
    ]
    const cells = regionCells(points, ['c'])
    const palette = Uint8Array.of(2, 0, 1)

    expect(regionCellKey(cells, palette)).toEqual({
      items: [
        { id: 'b', color: REGION_CELL_PALETTE[0], transcripts: 2 },
        { id: 'a', color: REGION_CELL_PALETTE[2], transcripts: 1 },
        { id: 'c', color: REGION_CELL_PALETTE[1], transcripts: 0 },
      ],
      more: 0,
    })
    expect(regionCellKey(cells, palette, 2)).toMatchObject({
      items: [{ id: 'b' }, { id: 'a' }],
      more: 1,
    })
  })
})

describe('regionCellPaletteIndices', () => {
  it('gives touching cells different colours and far cells any', () => {
    // Three cells side by side, 10 µm each, and one far away.
    const ids = ['a', 'b', 'c', 'd']
    const points = [
      point(105, 205, 12, 'a'),
      point(115, 205, 12, 'b'),
      point(125, 205, 12, 'c'),
      point(500, 500, 12, 'd'),
    ]
    const cells = regionCells(points)
    const rings = [
      { cellId: 'a', ring: square(100, 200, 10) },
      { cellId: 'b', ring: square(110, 200, 10) },
      { cellId: 'c', ring: square(120, 200, 10) },
    ]
    const outlines = regionOutlines(rings, cells)
    const boxes = regionCellBoxes(cells, points, outlines)

    expect(cells.ids).toEqual(ids)
    // With two colours, the middle cell differs from both neighbours, so
    // the outer two share one.
    const two = regionCellPaletteIndices(cells, boxes, 2)
    expect(two[1]).not.toBe(two[0])
    expect(two[1]).not.toBe(two[2])
    expect(two[0]).toBe(two[2])

    const full = regionCellPaletteIndices(cells, boxes)
    expect(full[1]).not.toBe(full[0])
    expect(full[1]).not.toBe(full[2])
    expect(Math.max(...full)).toBeLessThan(REGION_CELL_PALETTE.length)
  })

  it('colours the same cells the same way every time', () => {
    const points = [point(105, 205, 12, 'a'), point(115, 205, 12, 'b')]
    const cells = regionCells(points)
    const boxes = regionCellBoxes(cells, points, [])

    expect([...regionCellPaletteIndices(cells, boxes)]).toEqual([
      ...regionCellPaletteIndices(regionCells([...points].reverse()), boxes),
    ])
  })

  it('has no greys, which mark the unassigned', () => {
    for (const color of REGION_CELL_PALETTE) {
      const [r = 0, g = 0, b = 0] = color
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeGreaterThan(20)
    }
  })
})

describe('regionOutlineRings', () => {
  it('keeps the outlines of cells with transcripts or in the selection, not nuclei', () => {
    const elements: SpatialElement[] = [
      // Outside, with a transcript in view.
      outline('a', square(10, 10, 5)),
      // Inside, with none.
      outline('b', square(120, 210, 5)),
      // Outside, with none.
      outline('c', square(10, 10, 5)),
      {
        id: cellId('n'),
        geometry: { kind: 'polygon', rings: [square(120, 210, 2)] },
        metadata: { segmentation: { kind: 'nucleus' } },
      },
      {
        id: cellId('p'),
        geometry: {
          kind: 'circle',
          center: { x: micrometers(120), y: micrometers(210) },
          diameter: micrometers(5),
        },
      },
    ]

    const rings = regionOutlineRings(elements, BOX, [point(110, 205, 12, 'a')])

    expect(rings.map((ring) => ring.cellId)).toEqual(['a', 'b'])
  })

  it('tests the vertices against a lasso, not its box', () => {
    const lasso: RoiSelection = {
      kind: 'lasso',
      bbox: BOX.bbox,
      points: [
        { x: micrometers(100), y: micrometers(200) },
        { x: micrometers(140), y: micrometers(200) },
        { x: micrometers(100), y: micrometers(220) },
      ],
    }
    const elements = [
      outline('in', square(101, 201, 2)),
      outline('out', square(136, 216, 2)),
    ]

    expect(regionOutlineRings(elements, lasso, []).map((ring) => ring.cellId)).toEqual([
      'in',
    ])
  })
})

describe('packRegionTranscripts', () => {
  const points = [
    point(110, 205, 12, 'a'),
    point(130, 215, 20, null),
    point(120, 210, 16, 'b', 'KRT19'),
  ]
  const cells = regionCells(points)
  const frame = regionFrame(BOX, points)

  it('places each transcript about the region’s centre, y negated, z about its middle', () => {
    const { front, faint } = packRegionTranscripts(points, cells, frame, style())

    expect(faint.length).toBe(0)
    // -0 for y at the centre; equal to 0 as a position.
    expect([...front.positions].map((value) => value + 0)).toEqual([
      -10, 5, -4, 10, -5, 4, 0, 0, 0,
    ])
    expect([...front.index]).toEqual([0, 1, 2])
  })

  it('colours by cell, the unassigned grey and dimmer', () => {
    const { front } = packRegionTranscripts(points, cells, frame, style())
    const [a, b] = [REGION_CELL_PALETTE[0], REGION_CELL_PALETTE[1]]

    expect([...front.colors.slice(0, 4)]).toEqual([...(a ?? []).slice(0, 3), 255])
    expect([...front.colors.slice(4, 8)]).toEqual([...UNASSIGNED_COLOR.slice(0, 3), 140])
    expect([...front.colors.slice(8, 12)]).toEqual([...(b ?? []).slice(0, 3), 255])
  })

  it('colours by gene with the 2D view’s colour and alpha, under the opacity', () => {
    const { front } = packRegionTranscripts(
      points,
      cells,
      frame,
      style({ colorBy: 'gene', opacity: 0.5 }),
    )

    expect([...front.colors.slice(0, 4)]).toEqual([10, 20, 30, 118])
  })

  it('leaves out hidden genes and, when asked, the unassigned', () => {
    const { front } = packRegionTranscripts(
      points,
      cells,
      frame,
      style({ hiddenGenes: new Set(['KRT19']), showUnassigned: false }),
    )

    expect([...front.index]).toEqual([0])
  })

  it('puts the focused cell in front and the rest faint', () => {
    const { front, faint } = packRegionTranscripts(
      points,
      cells,
      frame,
      style({ focus: 1 }),
    )

    expect([...front.index]).toEqual([2])
    expect([...faint.index]).toEqual([0, 1])
    expect(faint.colors[3]).toBe(Math.round(255 * 0.12))
  })
})

describe('regionOutlinePaths', () => {
  const points = [point(110, 205, 10, 'a'), point(112, 206, 14, 'a')]
  const cells = regionCells(points, ['b'])
  const frame = regionFrame(BOX, points)
  const outlines = regionOutlines(
    [
      { cellId: 'a', ring: square(108, 204, 4) },
      {
        cellId: 'b',
        ring: [...square(130, 210, 4), { x: micrometers(130), y: micrometers(210) }],
      },
    ],
    cells,
  )

  it('draws each outline closed at the bottom and the top of the z range', () => {
    const { front, faint } = regionOutlinePaths(outlines, frame, style())

    expect(faint).toEqual([])
    expect(
      front.map((path) => [path.outline, path.path.length / 3, path.path[2]]),
    ).toEqual([
      [0, 5, -2],
      [0, 5, 2],
      // Already closed: no vertex added.
      [1, 5, -2],
      [1, 5, 2],
    ])
    // The first vertex, about the centre, y negated.
    expect([...front[0]!.path.slice(0, 3)]).toEqual([-12, 6, -2])
    expect([...front[0]!.path.slice(12, 15)]).toEqual([-12, 6, -2])
  })

  it('draws one ring when the range is flat', () => {
    const flat = regionFrame(BOX, [point(110, 205, 10, 'a')])

    expect(regionOutlinePaths(outlines, flat, style()).front).toHaveLength(2)
  })

  it('takes the cell’s colour, light grey by gene, and fades the unfocused', () => {
    const byCell = regionOutlinePaths(outlines, frame, style())
    expect(byCell.front[0]?.color.slice(0, 3)).toEqual(
      REGION_CELL_PALETTE[0]?.slice(0, 3),
    )

    const byGene = regionOutlinePaths(outlines, frame, style({ colorBy: 'gene' }))
    expect(byGene.front[0]?.color.slice(0, 3)).toEqual([210, 214, 220])

    const focused = regionOutlinePaths(outlines, frame, style({ focus: 1 }))
    expect(focused.front.map((path) => path.outline)).toEqual([1, 1])
    expect(focused.faint.map((path) => path.outline)).toEqual([0, 0])
    expect(focused.faint[0]?.color[3]).toBeLessThan(focused.front[0]?.color[3] ?? 0)
  })
})

describe('regionNucleusRings', () => {
  function nucleus(
    id: string,
    cell: string | undefined,
    ring: DataPoint[],
  ): SpatialElement {
    return {
      id: cellId(id),
      geometry: { kind: 'polygon', rings: [ring] },
      metadata: {
        segmentation: {
          kind: 'nucleus',
          ...(cell === undefined ? {} : { cellId: cell }),
        },
      },
    }
  }

  it('keeps the nuclei of the cells in view, by the cell their source names', () => {
    const cells = regionCells([point(110, 205, 12, 'a')], ['b'])
    const elements: SpatialElement[] = [
      nucleus('a', 'a', square(110, 205, 2)),
      // A second nucleus of b (Atera numbers them after the first).
      nucleus('b#nucleus-2', 'b', square(120, 210, 2)),
      // A cell not in view.
      nucleus('c', 'c', square(130, 210, 2)),
      // No cell named.
      nucleus('d', undefined, square(130, 212, 2)),
      // A cell outline, not a nucleus.
      outline('a', square(108, 204, 5)),
      // Too few vertices.
      nucleus('e', 'a', square(110, 205, 2).slice(0, 2)),
    ]

    expect(regionNucleusRings(elements, cells).map((ring) => ring.cellId)).toEqual([
      'a',
      'b',
    ])
  })
})

describe('regionNucleusPaths', () => {
  const points = [point(110, 205, 10, 'a'), point(112, 206, 14, 'b')]
  const cells = regionCells(points)
  const frame = regionFrame(BOX, points)
  const nuclei = regionOutlines(
    [
      { cellId: 'a', ring: square(109, 204, 2) },
      { cellId: 'b', ring: square(111, 205, 2) },
    ],
    cells,
  )

  it('draws each nucleus as a column in the 2D view’s nucleus colour, by cell or gene', () => {
    const { front, faint } = regionNucleusPaths(nuclei, frame, style())

    expect(faint).toEqual([])
    expect(front.map((path) => [path.outline, path.path[2]])).toEqual([
      [0, -2],
      [0, 2],
      [1, -2],
      [1, 2],
    ])
    expect(front.every((path) => path.color.slice(0, 3).join() === '128,188,255')).toBe(
      true,
    )
    expect(NUCLEUS_OUTLINE_COLOR).toEqual([128, 188, 255])
  })

  it('fades the nuclei of the cells not focused', () => {
    const { front, faint } = regionNucleusPaths(nuclei, frame, style({ focus: 1 }))

    expect(front.map((path) => path.outline)).toEqual([1, 1])
    expect(faint.map((path) => path.outline)).toEqual([0, 0])
    expect(faint[0]?.color[3]).toBeLessThan(front[0]?.color[3] ?? 0)
  })
})

describe('regionNucleusOverlapCount', () => {
  it('counts a cell’s transcripts its source marks as over the nucleus', () => {
    const points: TranscriptPoint[] = [
      { ...point(110, 205, 10, 'a'), overlapsNucleus: true },
      { ...point(111, 205, 11, 'a'), overlapsNucleus: false },
      { ...point(112, 205, 12, 'a'), overlapsNucleus: true },
      { ...point(113, 205, 13, 'b'), overlapsNucleus: true },
      point(114, 205, 14, 'c'),
    ]
    const cells = regionCells(points)

    expect(regionNucleusOverlapCount(points, cells, 0)).toBe(2)
    expect(regionNucleusOverlapCount(points, cells, 1)).toBe(1)
    // None of c's transcripts carries the mark.
    expect(regionNucleusOverlapCount(points, cells, 2)).toBeNull()
  })
})

describe('regionGeneLegend', () => {
  it('lists the genes drawn, most first, without hidden ones', () => {
    const legend = regionGeneLegend(
      [
        point(1, 1, 1, null, 'B'),
        point(1, 1, 1, null, 'A'),
        point(1, 1, 1, null, 'B'),
        point(1, 1, 1, null, 'C'),
      ],
      { geneColor: () => GENE_COLOR, hiddenGenes: new Set(['C']) },
    )

    expect(legend.map((gene) => [gene.name, gene.count])).toEqual([
      ['B', 2],
      ['A', 1],
    ])
  })
})

describe('regionSummaryText', () => {
  it('counts the transcripts, the cells with any and the unassigned, over the z range', () => {
    const points = [
      point(110, 205, 12.04, 'a'),
      point(111, 205, 27.36, null),
      point(1_112, 205, 15, 'b'),
    ]
    const cells = regionCells(points, ['c'])

    expect(regionSummaryText(points, cells, regionFrame(BOX, points), 20)).toBe(
      '3 transcripts at QV ≥ 20 in 2 cells (1 unassigned), z 12 to 27.4 µm.',
    )
  })

  it('leaves the cells out where they are not known', () => {
    const points = [point(110, 205, 10, null), point(112, 206, 14, null)]

    expect(
      regionSummaryText(points, regionCells(points), regionFrame(BOX, points), 20, {
        cellsKnown: false,
      }),
    ).toBe('2 transcripts at QV ≥ 20, z 10 to 14 µm.')
  })

  it('says when there are none', () => {
    expect(regionSummaryText([], regionCells([]), regionFrame(BOX, []), 30)).toBe(
      'No transcripts at QV ≥ 30 in the selection.',
    )
  })

  it('says when the read is an even sample of the selection, and of how many', () => {
    expect(regionLimitText(100_000, { regionCount: 412_345 })).toBe(
      "An even sample of 100,000 of the selection's 412,345 transcripts, the Exact budget: draw a smaller region, or raise Exact budget in the Transcripts section.",
    )
    expect(regionLimitText(100_000, {})).toContain(
      "An even sample of 100,000 of the selection's transcripts",
    )
  })

  it('says where the budget stopped the read', () => {
    expect(regionLimitText(100_000)).toContain('100,000 transcripts')
  })
})

describe('fittedRegionViewState', () => {
  it('fits as the image’s 3D view does with nothing covering the canvas', () => {
    const fitted = fittedRegionViewState([100, 100, 30], { width: 800, height: 600 }, 0)

    expect(fitted.target).toEqual([0, 0, 0])
    expect(fitted.rotationOrbit).toBe(-30)
  })

  it('shows the region’s centre half the cards’ width right of the canvas’s', () => {
    const size = { width: 1000, height: 600 }
    const fitted = fittedRegionViewState([100, 100, 30], size, 400)
    const scale = 2 ** (fitted.zoom as number)
    const [x = 0, y = 0, z = 0] = fitted.target ?? []
    // The centre is at minus the target; its place on screen, right of the
    // canvas's centre, in pixels.
    const right = orbitAxisDirections(fitted.rotationX ?? 0, fitted.rotationOrbit ?? 0)
    const along = (name: 'x' | 'y' | 'z') =>
      right.find((axis) => axis.name === name)?.dx ?? 0
    // orbitAxisDirections gives data axes, whose y is the world's −y.
    const shown = (-x * along('x') + y * along('y') - z * along('z')) * scale

    expect(shown).toBeCloseTo(200, 6)
    // Zoomed to fit the 600 px left beside the cards.
    expect(fitted.zoom).toBeCloseTo(Math.log2((600 * 0.9) / Math.hypot(100, 100, 30)), 6)
  })
})
