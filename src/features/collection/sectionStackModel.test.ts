import { describe, expect, it } from 'vitest'
import { parseDatasetCollection } from '../../datasets/datasetCollection'
import type { PreviewCells } from './collectionPreviewData'
import type { PreviewEntry } from './collectionPreviewStore'
import {
  cellViewStatus,
  MAX_STACK_DEPTH_SCALE_LOG2,
  OPENING_STACK_VIEW,
  openingStackDepthScaleLog2,
  sectionDepthRange,
  sectionModelMatrix,
  shownSections,
  stackBounds,
  stackDepths,
  stackFrame,
  stackSections,
  stackStatus,
  stackViewFromLink,
  stackViewLink,
} from './sectionStackModel'

const COLLECTION = parseDatasetCollection(
  {
    version: 1,
    datasets: [
      { dataset: 'p1-s3.zarr', name: 'S3', coordinateSystem: 'patient-1', z: 20 },
      { dataset: 'p1-s1.zarr', name: 'S1', coordinateSystem: 'patient-1', z: 0 },
      { dataset: 'p1-s2.zarr', name: 'S2', coordinateSystem: 'patient-1', z: 10 },
      { dataset: 'p2-s1.zarr', coordinateSystem: 'patient-2', z: 0 },
      { dataset: 'p3-s1.zarr', coordinateSystem: 'patient-3' },
      { dataset: 'p3-s2.zarr', coordinateSystem: 'patient-3' },
      { dataset: 'atlas.zarr' },
    ],
  },
  'https://example.test/study/collection.json',
)
const url = (path: string) => `https://example.test/study/${path}`
const S1 = COLLECTION.datasets[1]!

function boxedCells(bounds: PreviewCells['bounds']): PreviewCells {
  return { bounds } as PreviewCells
}

const READY: PreviewEntry = {
  cells: {} as PreviewCells,
  scores: null,
  classes: null,
  values: null,
  loading: false,
  unavailable: null,
  image: null,
  note: null,
  error: null,
}

describe('section stack', () => {
  it('stacks the open dataset’s coordinate system by depth', () => {
    const sections = stackSections(COLLECTION, url('p1-s2.zarr'))

    expect(sections.map(({ entry, z }) => [entry.name, z])).toEqual([
      ['S1', 0],
      ['S2', 10],
      ['S3', 20],
    ])
  })

  it('stacks nothing without depths, a second section or a collection', () => {
    expect(stackSections(COLLECTION, url('p2-s1.zarr'))).toEqual([])
    expect(stackSections(COLLECTION, url('p3-s1.zarr'))).toEqual([])
    expect(stackSections(COLLECTION, url('atlas.zarr'))).toEqual([])
    expect(stackSections(COLLECTION, null)).toEqual([])
    expect(stackSections(null, url('p1-s1.zarr'))).toEqual([])
  })

  it('frames the read sections’ cells and every section’s depth', () => {
    expect(
      stackFrame(
        [0, 10, 40],
        [
          { minX: 0, maxX: 100, minY: 0, maxY: 50 },
          null,
          { minX: 20, maxX: 200, minY: -10, maxY: 30 },
        ],
      ),
    ).toEqual({
      centerX: 100,
      centerY: 20,
      centerZ: 20,
      width: 200,
      height: 60,
      depth: 40,
    })
    expect(stackFrame([0, 10], [null, null])).toBeNull()
  })

  it('opens stretched to about a quarter as deep as wide, never flattened', () => {
    const frame = { centerX: 0, centerY: 0, centerZ: 0, width: 4000, height: 2000 }

    // 18 sections 10 µm apart: 170 µm deep, so 1,000 µm wants ×5.9, ×8.
    expect(openingStackDepthScaleLog2({ ...frame, depth: 170 })).toBe(3)
    // Already deep enough.
    expect(openingStackDepthScaleLog2({ ...frame, depth: 3000 })).toBe(0)
    // Two sections 1 µm apart: as far as the control goes.
    expect(openingStackDepthScaleLog2({ ...frame, depth: 1 })).toBe(
      MAX_STACK_DEPTH_SCALE_LOG2,
    )
    expect(openingStackDepthScaleLog2({ ...frame, depth: 0 })).toBe(0)
    expect(openingStackDepthScaleLog2(null)).toBe(0)
  })

  it('centres a section on the frame at its stretched depth', () => {
    const frame = {
      centerX: 100,
      centerY: 20,
      centerZ: 20,
      width: 200,
      height: 60,
      depth: 40,
    }
    const matrix = sectionModelMatrix(frame, { entry: S1, z: 40 }, 4)

    // Drawn at (x, -y): the frame's centre (100, -20) goes to the origin.
    expect([...matrix.slice(12)]).toEqual([-100, 20, 80, 1])
    // A cell's own z, for cells placed in 3D, is stretched too.
    expect([...matrix.slice(0, 12)]).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 4, 0])
  })

  describe('with a transform per section', () => {
    // Section 2 is turned a quarter of a turn about its own origin (x' = -y,
    // y' = x) and shifted by (500, 0) µm into the shared frame.
    const turned = parseDatasetCollection(
      {
        version: 1,
        datasets: [
          { dataset: 's1.zarr', name: 'S1', coordinateSystem: 'block', z: 0 },
          {
            dataset: 's2.zarr',
            name: 'S2',
            coordinateSystem: 'block',
            z: 10,
            transform: [
              [0, -1, 500],
              [1, 0, 0],
            ],
          },
        ],
      },
      'https://example.test/study/collection.json',
    )
    const sections = stackSections(turned, url('s1.zarr'))
    const frame = {
      centerX: 100,
      centerY: 20,
      centerZ: 5,
      width: 0,
      height: 0,
      depth: 10,
    }
    // A cell at (30, 70) µm of section 2, drawn at (x, -y) = (30, -70).
    const place = (matrix: Float32Array, x: number, y: number, z = 0) => [
      matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!,
      matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!,
      matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!,
    ]

    it('places a section’s cells in the shared frame, centred on the stack', () => {
      const [first, second] = sections
      if (first === undefined || second === undefined) throw new Error('two sections')

      // Without a transform the section stays as read.
      expect(place(sectionModelMatrix(frame, first, 2), 30, -70)).toEqual([-70, -50, -10])
      // (30, 70) goes to (-70 + 500, 30) = (430, 30) in the frame, which is
      // (430, -30) drawn, then centred on the frame's (100, -20), at depth.
      expect(place(sectionModelMatrix(frame, second, 2), 30, -70)).toEqual([330, -10, 10])
      // A cell's own depth is stretched, not turned.
      expect(place(sectionModelMatrix(frame, second, 2), 30, -70, 3)).toEqual([
        330, -10, 16,
      ])
    })

    it('keeps the box of each section’s cells where its transform puts them', () => {
      const previews: PreviewEntry[] = [
        { ...READY, cells: boxedCells({ minX: 0, maxX: 200, minY: 0, maxY: 100 }) },
        { ...READY, cells: boxedCells({ minX: 0, maxX: 80, minY: 0, maxY: 100 }) },
      ]

      expect(stackBounds(sections, previews)).toEqual([
        { minX: 0, maxX: 200, minY: 0, maxY: 100 },
        // x' = 500 - y runs 400 to 500, y' = x runs 0 to 80.
        { minX: 400, maxX: 500, minY: 0, maxY: 80 },
      ])
      expect(stackBounds(sections, [previews[0] ?? null, null])).toEqual([
        { minX: 0, maxX: 200, minY: 0, maxY: 100 },
        null,
      ])
      expect(stackFrame([0, 10], stackBounds(sections, previews))).toMatchObject({
        centerX: 250,
        centerY: 50,
        width: 500,
        height: 100,
      })
    })
  })

  it('spans the depths of cells placed in 3D above their section', () => {
    const sections = stackSections(COLLECTION, url('p1-s1.zarr'))
    const deep: PreviewEntry = {
      ...READY,
      cells: {
        ...READY.cells,
        depths: { values: Float32Array.of(2, 7), min: 2, max: 7 },
      } as PreviewCells,
    }

    expect(stackDepths(sections, [READY, deep, null])).toEqual([0, 12, 17, 20])
  })

  it('says what the 3D view of one dataset’s cells is reading or cannot show', () => {
    expect(cellViewStatus(null, false)).toEqual({
      reading: 'Reading cells',
      missing: null,
      uncolored: null,
    })
    expect(cellViewStatus(READY, false)).toEqual({
      reading: null,
      missing: null,
      uncolored: null,
    })
    expect(cellViewStatus({ ...READY, loading: true }, true).reading).toBe(
      'Reading colours',
    )
    expect(
      cellViewStatus(
        { ...READY, cells: null, unavailable: 'No cells to preview.' },
        true,
      ),
    ).toEqual({
      reading: null,
      missing: 'Not shown: no cells to preview',
      uncolored: null,
    })
    expect(cellViewStatus({ ...READY, cells: null, error: 'HTTP 403' }, false)).toEqual({
      reading: null,
      missing: 'Not shown: the cells could not be read',
      uncolored: null,
    })
  })

  it('counts the sections read, and names those it cannot show', () => {
    const sections = stackSections(COLLECTION, url('p1-s1.zarr'))

    expect(stackStatus(sections, [READY, READY, READY], false)).toEqual({
      reading: null,
      missing: null,
      uncolored: null,
    })
    expect(
      stackStatus(
        sections,
        [
          READY,
          { ...READY, cells: null, unavailable: 'No cells to preview.' },
          { ...READY, cells: null, error: 'HTTP 403' },
        ],
        false,
      ),
    ).toEqual({
      reading: null,
      missing: 'Not shown: S2 (no cells to preview), S3 (could not be read)',
      uncolored: null,
    })
    // Cells read, then the colours failed: the section is drawn (EXP-248).
    expect(
      stackStatus(sections, [READY, { ...READY, error: 'HTTP 503' }, READY], true),
    ).toEqual({
      reading: null,
      missing: null,
      uncolored: 'Colours could not be read: S2',
    })
    // Cells read but the genes' scores still loading.
    expect(
      stackStatus(sections, [READY, { ...READY, loading: true }, null], true).reading,
    ).toBe('Reading sections: 1 of 3')
    expect(
      stackStatus(sections, [READY, { ...READY, loading: true }, READY], false),
    ).toEqual({
      reading: null,
      missing: null,
      uncolored: null,
    })
  })

  it('keeps the camera, Depth and sections shown in the link, rounded', () => {
    const view = {
      camera: {
        target: [12.345, -6.78, 0.04] as const,
        zoom: -1.23456,
        rotationX: 30.06,
        rotationOrbit: -45,
      },
      depthScaleLog2: 2.25,
      range: { minZ: 10, maxZ: 20 },
    }
    const link = stackViewLink(view)

    expect(link).toEqual({
      sectionCamera: '12.3,-6.8,0,-1.235,30.1,-45',
      sectionDepth: '4.7568',
      sectionRange: '10,20',
    })
    expect(stackViewFromLink(link)).toEqual({
      camera: {
        target: [12.3, -6.8, 0],
        zoom: -1.235,
        rotationX: 30.1,
        rotationOrbit: -45,
      },
      depthScaleLog2: 2.25,
      range: { minZ: 10, maxZ: 20 },
    })
    expect(stackViewLink(OPENING_STACK_VIEW)).toEqual({})
  })

  it('leaves out link values it cannot read, and keeps Depth within its control', () => {
    expect(
      stackViewFromLink({
        sectionCamera: '1,2,3,4,5',
        sectionDepth: '0',
        sectionRange: '20,x',
      }),
    ).toEqual(OPENING_STACK_VIEW)
    expect(stackViewFromLink({ sectionDepth: '1000000' }).depthScaleLog2).toBe(
      MAX_STACK_DEPTH_SCALE_LOG2,
    )
    // A range written deepest first.
    expect(stackViewFromLink({ sectionRange: '20,0' }).range).toEqual({
      minZ: 0,
      maxZ: 20,
    })
  })

  it('shows the sections within a range, or all of them', () => {
    const sections = stackSections(COLLECTION, url('p1-s1.zarr'))

    expect(shownSections(sections, null)).toEqual({ first: 0, last: 2 })
    expect(shownSections(sections, { minZ: 10, maxZ: 20 })).toEqual({ first: 1, last: 2 })
    expect(shownSections(sections, { minZ: 10, maxZ: 10 })).toEqual({ first: 1, last: 1 })
    // A range that holds none shows them all.
    expect(shownSections(sections, { minZ: 11, maxZ: 19 })).toEqual({ first: 0, last: 2 })

    expect(sectionDepthRange(sections, 1, 2)).toEqual({ minZ: 10, maxZ: 20 })
    expect(sectionDepthRange(sections, 2, 1)).toEqual({ minZ: 10, maxZ: 20 })
    expect(sectionDepthRange(sections, 0, 2)).toBeNull()
  })
})
