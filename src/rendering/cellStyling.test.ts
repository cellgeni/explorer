import { describe, expect, it } from 'vitest'
import { type CellId, intToCellId } from '../data/cellid'
import {
  DISTINCT_COLOR_COUNT,
  NO_DISTINCT_COLOR,
} from '../features/neighbourhood/distinctColors'
import { cie76 } from '../test/colorDifference'
import {
  annotationMembership,
  createElementObservationColorizer,
  createObservationColorizer,
  DISTINCT_CELL_COLORS,
  styleOverviewCellsByDistinctColors,
  styleOverviewCellsByObservation,
  type AnnotationColorStyle,
  type CellMetadataColorStyle,
} from './cellStyling'
import type { OverviewCellDatum } from './deckLayers'

const cellA = intToCellId(1, 1)
const cellB = intToCellId(1, 2)
const cells: readonly OverviewCellDatum[] = [
  {
    id: cellA,
    position: [0, 0, 0],
    radiusPixels: 3,
    fillColor: [215, 63, 124, 180],
    transcriptCount: 1,
    cellArea: 10,
  },
  {
    id: cellB,
    position: [10, 0, 0],
    radiusPixels: 3,
    fillColor: [215, 63, 124, 180],
    transcriptCount: 16,
    cellArea: 40,
  },
]

describe('cell observation styling', () => {
  it('colors overview cells by transcript count', () => {
    const styled = styleOverviewCellsByObservation(cells, 'transcript-count')

    expect(styled[0]?.fillColor).not.toEqual(styled[1]?.fillColor)
    expect(styled[1]?.fillColor[3]).toBeGreaterThan(styled[0]?.fillColor[3] ?? 0)
  })

  it('leaves cells to the gene expression styling in gene expression mode', () => {
    expect(styleOverviewCellsByObservation(cells, 'gene-expression')).toBe(cells)
  })

  it('colors overview cells by cell area', () => {
    const styled = styleOverviewCellsByObservation(cells, 'cell-area')

    expect(styled[0]?.fillColor).not.toEqual(styled[1]?.fillColor)
  })

  it('colors matching cells by loaded annotations', () => {
    const styled = styleOverviewCellsByObservation(cells, 'annotations', {
      annotations: [
        {
          id: 'annotation-1',
          cellIds: [cellB],
          color: '#1f77b4',
        },
      ],
    })

    // Cells in no shown class fade.
    expect(styled[0]?.fillColor).toEqual([72, 68, 58, 16])
    expect(styled[1]?.fillColor).toEqual([31, 119, 180, 230])
  })

  it('fades every cell when every class is hidden', () => {
    const styled = styleOverviewCellsByObservation(cells, 'annotations', {
      annotations: [],
    })

    expect(styled.map((cell) => cell.fillColor)).toEqual(
      cells.map(() => [72, 68, 58, 16]),
    )
  })

  it('keeps the first matching annotation color when skipping non-rendered cells', () => {
    const styled = styleOverviewCellsByObservation(
      [cells[1] as OverviewCellDatum],
      'annotations',
      {
        annotations: [
          {
            id: 'annotation-offscreen',
            cellIds: [cellA],
            color: '#ff0000',
          },
          {
            id: 'annotation-first-match',
            cellIds: [cellB],
            color: '#1f77b4',
          },
          {
            id: 'annotation-later-match',
            cellIds: [cellB],
            color: '#2ca02c',
          },
        ],
      },
    )

    expect(styled[0]?.fillColor).toEqual([31, 119, 180, 230])
  })

  it('colors matching cells by continuous metadata values', () => {
    const styled = styleOverviewCellsByObservation(cells, 'metadata', {
      metadataTrack: {
        id: 'metadata:confidence',
        values: [{ cellId: cellB, value: 0.75 }],
        min: 0,
        max: 1,
      },
    })

    expect(styled[0]?.fillColor).toEqual([72, 68, 58, 44])
    expect(styled[1]?.fillColor).not.toEqual(cells[1]?.fillColor)
  })

  // AnnData stores a missing obs value as NaN (EXP-046).
  it('draws a NaN or infinite metadata value as no value', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const styled = styleOverviewCellsByObservation(cells, 'metadata', {
        metadataTrack: {
          id: 'metadata:doublet-score',
          values: [
            { cellId: cellA, value },
            { cellId: cellB, value: 0.75 },
          ],
          min: 0,
          max: 1,
        },
      })

      expect(styled[0]?.fillColor).toEqual([72, 68, 58, 44])
    }
  })
})

describe('element observation styling', () => {
  it('colours bins by the annotation listing their barcode', () => {
    const colorize = createElementObservationColorizer('annotations', {
      annotations: [{ id: 'cluster-1', cellIds: [cellA], color: '#ff0000' }],
    })

    expect(colorize?.({ id: cellA })).toEqual([255, 0, 0, 230])
    // A bin in no shown class fades, as a cell does.
    expect(colorize?.({ id: cellB })[3]).toBeLessThan(230)
  })

  it('leaves bins unchanged in modes only cells have values for', () => {
    for (const mode of ['transcript-count', 'cell-area', 'gene-expression'] as const) {
      expect(createElementObservationColorizer(mode)).toBeNull()
    }

    expect(
      createElementObservationColorizer('annotations', { annotations: [] }),
    ).toBeNull()
  })

  it('colours bins by a metadata track', () => {
    const colorize = createElementObservationColorizer('metadata', {
      metadataTrack: {
        id: 'score',
        values: [
          { cellId: cellA, value: 0 },
          { cellId: cellB, value: 10 },
        ],
        min: 0,
        max: 10,
      },
    })

    expect(colorize?.({ id: cellA })).not.toEqual(colorize?.({ id: cellB }))
  })
})

describe('annotation membership', () => {
  const cellC = intToCellId(1, 3)

  it('names every class listing a cell, in class order, once each', () => {
    const membership = annotationMembership([
      { id: 'a', label: 'A', cellIds: [cellA, cellB, cellA], color: '#ff0000' },
      { id: 'b', cellIds: [cellB], color: '#00ff00' },
      { id: 'c', label: 'C', cellIds: [cellB, cellB], color: '#0000ff' },
    ])

    expect(membership.labelsOf(cellA)).toEqual(['A'])
    expect(membership.labelsOf(cellB)).toEqual(['A', 'b', 'C'])
    expect(membership.labelsOf(cellC)).toBeUndefined()
    expect(membership.firstClassOf(cellB)).toBe(0)
  })

  it('walks the classes once, at the first lookup, for cells, bins and labels', () => {
    const counted = countedWalks<CellId>([cellA, cellB])
    const annotations: readonly AnnotationColorStyle[] = [
      { id: 'a', label: 'A', cellIds: counted.items, color: '#ff0000' },
    ]
    const colorizeCells = createObservationColorizer(cells, 'annotations', {
      annotations,
    })
    const colorizeBins = createElementObservationColorizer('annotations', {
      annotations,
    })
    expect(counted.passes()).toBe(0)

    expect(colorizeCells?.(cells[0]!)).toEqual([255, 0, 0, 230])
    expect(colorizeBins?.({ id: cellB })).toEqual([255, 0, 0, 230])
    expect(annotationMembership(annotations).labelsOf(cellA)).toEqual(['A'])
    expect(counted.passes()).toBe(1)

    // A new list of classes is walked again.
    createObservationColorizer(cells, 'annotations', {
      annotations: [...annotations],
    })?.(cells[0]!)
    expect(counted.passes()).toBe(2)
  })

  it('reads a metadata track once for the cells and the bins', () => {
    const counted = countedWalks([
      { cellId: cellA, value: 0 },
      { cellId: cellB, value: 10 },
    ])
    const metadataTrack: CellMetadataColorStyle = {
      id: 'score',
      values: counted.items,
      min: 0,
      max: 10,
    }

    const colorizeCells = createObservationColorizer(cells, 'metadata', { metadataTrack })
    const colorizeBins = createElementObservationColorizer('metadata', { metadataTrack })

    expect(colorizeCells?.(cells[1]!)).toEqual(colorizeBins?.({ id: cellB }))
    expect(counted.passes()).toBe(1)
  })

  it('colours a track held by row as its list, without listing it (plan 33-D4)', () => {
    const listed: CellMetadataColorStyle = {
      id: 'distance',
      values: [{ cellId: cellB, value: 4 }],
      min: 4,
      max: 4,
    }
    let read = 0
    const byRow: CellMetadataColorStyle = {
      id: 'distance',
      min: 4,
      max: 4,
      // cellA has no distance.
      rows: { cells, values: Float64Array.of(Number.NaN, 4) },
      get values() {
        read += 1
        return listed.values
      },
    }
    const expected = createObservationColorizer(cells, 'metadata', {
      metadataTrack: listed,
    })
    const colorize = createObservationColorizer(cells, 'metadata', {
      metadataTrack: byRow,
    })

    cells.forEach((cell, row) => {
      // By row, by ID (a hover), and for a bin of the same ID.
      expect(colorize?.(cell, row)).toEqual(expected?.(cell))
      expect(colorize?.(cell)).toEqual(expected?.(cell))
      expect(
        createElementObservationColorizer('metadata', { metadataTrack: byRow })?.(cell),
      ).toEqual(expected?.(cell))
    })
    // Other cells than the track's are found by ID.
    const others = cells.map((cell) => ({ ...cell }))
    const colorizeOthers = createObservationColorizer(others, 'metadata', {
      metadataTrack: byRow,
    })
    expect(colorizeOthers?.(others[1]!, 1)).toEqual(expected?.(cells[1]!))
    expect(read).toBe(0)
  })
})

// A list that counts how often it is walked.
function countedWalks<T>(items: readonly T[]): {
  readonly items: readonly T[]
  readonly passes: () => number
} {
  let passes = 0
  const counted = new Proxy([...items], {
    get(target, property, receiver) {
      if (property === Symbol.iterator) passes += 1
      return Reflect.get(target, property, receiver) as unknown
    },
  })
  return { items: counted, passes: () => passes }
}

describe('distinct cell colours (plan 43)', () => {
  it('has a colour for each index, no two within CIE76 ΔE 29', () => {
    expect(DISTINCT_CELL_COLORS).toHaveLength(DISTINCT_COLOR_COUNT)
    const close: string[] = []
    DISTINCT_CELL_COLORS.forEach((first, i) => {
      DISTINCT_CELL_COLORS.slice(i + 1).forEach((second) => {
        const distance = cie76(first, second)
        if (distance < 29) close.push(`${first} ${second} ΔE ${distance.toFixed(1)}`)
      })
    })
    expect(close).toEqual([])
  })

  it('colours each cell by its index, leaving a cell without one as it is', () => {
    const styled = styleOverviewCellsByDistinctColors(
      cells,
      Uint8Array.from([3, NO_DISTINCT_COLOR]),
    )
    expect(styled[0]?.fillColor).toEqual([67, 99, 216, 230])
    expect(styled[0]?.id).toBe(cellA)
    expect(styled[1]).toBe(cells[1])
  })

  it('leaves the colours on the cells to the cells', () => {
    expect(createObservationColorizer(cells, 'distinct')).toBeNull()
    expect(createElementObservationColorizer('distinct')).toBeNull()
  })
})
