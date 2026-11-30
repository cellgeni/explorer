import { describe, expect, it } from 'vitest'
import type { StackSectionReport } from './StackSectionData'
import {
  stackBoundaryShare,
  stackDetailStatus,
  stackImagePlan,
  stackTranscriptLegend,
  type StackDetailOptions,
  type StackDetailSection,
} from './stackDetailModel'
import type { StackImageState } from './useStackImage'
import type { StackImageLevel } from './stackImageModel'
import { stackTranscriptBudgets, stackTranscriptShare } from './stackTranscriptsModel'

const PYRAMID: readonly StackImageLevel[] = [
  { level: 0, width: 8192, height: 4096 },
  { level: 1, width: 4096, height: 2048 },
  { level: 2, width: 2048, height: 1024 },
]

const OFF_IMAGE: StackImageState = {
  status: 'off',
  levels: null,
  plane: null,
  error: null,
}

function report(overrides: {
  readonly image?: Partial<StackImageState>
  readonly outlines?: Partial<StackSectionReport['outlines']>
  readonly transcripts?: Partial<StackSectionReport['transcripts']>
}): StackSectionReport {
  return {
    image: { ...OFF_IMAGE, ...overrides.image },
    outlines: {
      status: 'idle',
      outlines: null,
      visibleCellCount: 0,
      error: null,
      ...overrides.outlines,
    },
    transcripts: {
      status: 'idle',
      transcripts: null,
      reason: null,
      cellsInView: 0,
      transcriptsInView: null,
      ...overrides.transcripts,
    },
  }
}

function section(
  name: string,
  reported: StackSectionReport | undefined,
  shown = true,
): StackDetailSection {
  return { name, shown, report: reported }
}

const OPTIONS: StackDetailOptions = {
  images: false,
  boundaries: false,
  transcripts: false,
  genes: ['SNAP25'],
  boundaryLimit: 100_000,
  transcriptBudgets: stackTranscriptBudgets(100_000),
  transcriptShare: stackTranscriptShare(4, stackTranscriptBudgets(100_000)),
}

describe('stackBoundaryShare', () => {
  it('divides the Boundary limit among the sections shown', () => {
    expect(stackBoundaryShare(100_000, 1)).toBe(100_000)
    expect(stackBoundaryShare(100_000, 7)).toBe(14_285)
    // Always a cell, so a limit of 1 across many sections outlines one cell.
    expect(stackBoundaryShare(1, 50)).toBe(1)
    expect(stackBoundaryShare(100, 0)).toBe(100)
  })
})

describe('stackImagePlan', () => {
  const ready = (levels: readonly StackImageLevel[] | null) =>
    report({ image: { status: 'loading', levels } })

  it('plans nothing while the images are off', () => {
    expect(stackImagePlan([section('A', ready(PYRAMID))], false)).toEqual([undefined])
  })

  it('waits until every section shown has said what levels its image has', () => {
    const sections = [
      section('A', ready(PYRAMID)),
      section('B', undefined),
      section('C', ready(null)),
    ]

    expect(stackImagePlan(sections, true)).toEqual([undefined, undefined, undefined])
    // A section still turning its image on counts as reading it.
    expect(
      stackImagePlan([section('A', ready(PYRAMID)), section('B', report({}))], true),
    ).toEqual([undefined, undefined])
  })

  it('plans the levels of the sections together, once they have', () => {
    const none = report({ image: { status: 'none', levels: null } })
    const plan = stackImagePlan(
      [section('A', ready(PYRAMID)), section('B', none), section('C', ready(PYRAMID))],
      true,
    )

    // Two images share the budget; the section without one takes no share.
    expect(plan.map((level) => level?.level)).toEqual([1, undefined, 1])
    expect(plan[1]).toBeNull()
  })

  it('gives more sections coarser levels', () => {
    const many = Array.from({ length: 7 }, (_, index) =>
      section(`S${index}`, ready(PYRAMID)),
    )

    expect(stackImagePlan(many, true).map((level) => level?.level)).toEqual(
      Array.from({ length: 7 }, () => 2),
    )
  })

  it('leaves out sections outside the range shown', () => {
    const plan = stackImagePlan(
      [
        section('A', ready(PYRAMID)),
        section('B', undefined, false),
        section('C', ready(PYRAMID)),
      ],
      true,
    )

    expect(plan.map((level) => level?.level)).toEqual([1, undefined, 1])
  })
})

describe('stackDetailStatus', () => {
  it('says nothing for what is off', () => {
    expect(
      stackDetailStatus([section('A', report({ image: { status: 'none' } }))], OPTIONS),
    ).toEqual([])
  })

  it('counts the images read, then names the sections without one', () => {
    const sections = [
      section('Section 01', report({ image: { status: 'none' } })),
      section('Section 02', report({ image: { status: 'composing', levels: PYRAMID } })),
      section('Section 03', report({ image: { status: 'ready', levels: PYRAMID } })),
    ]

    expect(stackDetailStatus(sections, { ...OPTIONS, images: true })).toEqual([
      'Reading images: 2 of 3',
      'No image to show: Section 01',
    ])
  })

  it('says at what size the images are drawn once all are', () => {
    const plane = (width: number, height: number) =>
      ({ level: { level: 2, width, height } }) as unknown as StackImageState['plane']
    const sections = [
      section('A', report({ image: { status: 'ready', plane: plane(2048, 1024) } })),
      section('B', report({ image: { status: 'ready', plane: plane(1024, 1536) } })),
      section('C', report({ image: { status: 'tooLarge', levels: PYRAMID } })),
      section('D', report({ image: { status: 'error', error: 'Tile 503' } })),
    ]

    expect(stackDetailStatus(sections, { ...OPTIONS, images: true })).toEqual([
      "The image is too large for the stack's textures: C",
      'The image could not be read: D (Tile 503)',
      'Images drawn at up to 2,048 × 1,536 pixels each',
    ])
  })

  it('names up to three sections, then how many more', () => {
    const sections = ['A', 'B', 'C', 'D', 'E'].map((name) =>
      section(name, report({ image: { status: 'none' } })),
    )

    expect(stackDetailStatus(sections, { ...OPTIONS, images: true })).toEqual([
      'No image to show: A, B, C +2',
    ])
  })

  it('tells why outlines are not drawn, with the limit the sections share', () => {
    const sections = [
      section('A', report({ outlines: { status: 'zoom' } })),
      section('B', report({ outlines: { status: 'ready' } })),
      section('C', report({ outlines: { status: 'none' } })),
      section('D', report({ outlines: { status: 'error', error: 'No range' } })),
      section('E', report({ outlines: { status: 'loading' } })),
      section('F', report({ outlines: { status: 'zoom' } }), false),
    ]

    expect(stackDetailStatus(sections, { ...OPTIONS, boundaries: true })).toEqual([
      'Reading cell outlines',
      'Cell outlines are not drawn for A: too many cells in view. Zoom in, or show fewer sections (the Boundary limit of 100,000 cells is shared by the 5 sections shown, 20,000 each)',
      'No cell outlines to show: C',
      'Cell outlines could not be read: D (No range)',
    ])
  })

  it('asks for genes before it reads transcripts', () => {
    expect(
      stackDetailStatus([section('A', report({}))], {
        ...OPTIONS,
        transcripts: true,
        genes: [],
      }),
    ).toEqual(['Select genes to show their transcripts'])
  })

  it('names the sections without transcripts by the reason, and the platform’s own words', () => {
    const unavailable = (reason: string) =>
      report({ transcripts: { status: 'unavailable', reason } })
    const sections = [
      section('A', unavailable('SpatialData datasets have no transcripts to read')),
      section('B', unavailable('SpatialData datasets have no transcripts to read')),
      section('C', unavailable('its transcript files cannot be read')),
    ]

    expect(stackDetailStatus(sections, { ...OPTIONS, transcripts: true })).toEqual([
      'No transcripts to show for A, B: SpatialData datasets have no transcripts to read',
      'No transcripts to show for C: its transcript files cannot be read',
    ])
  })

  it('tells why transcripts are not read or are cut short, and what the budget is', () => {
    const sections = [
      section(
        'A',
        report({
          transcripts: { status: 'zoom', cellsInView: 900, transcriptsInView: 800_000 },
        }),
      ),
      section('B', report({ transcripts: { status: 'zoom', cellsInView: 9_000 } })),
      section(
        'C',
        report({
          transcripts: {
            status: 'ready',
            transcripts: {
              positions: new Float32Array(0),
              colors: new Uint8Array(0),
              count: 0,
              genes: [],
              capped: true,
            },
          },
        }),
      ),
      section(
        'D',
        report({ transcripts: { status: 'error', reason: 'Failed to fetch' } }),
      ),
    ]

    expect(stackDetailStatus(sections, { ...OPTIONS, transcripts: true })).toEqual([
      'Transcripts are not read for A: too many in view. Zoom in, or show fewer sections (the exact point limit of 100,000 transcripts is shared by the 4 sections shown, 25,000 each)',
      "Transcripts are not read for B: more than 1,250 cells in view. Zoom in, or show fewer sections (the stack's 5,000 cells in view are shared by the 4 sections shown)",
      "Transcripts stop at 25,000 points for C; zoom in for the rest (the stack's 100,000 points are shared by the 4 sections shown)",
      'Transcripts could not be read: D (Failed to fetch)',
    ])
  })
})

describe('stackTranscriptLegend', () => {
  const drawn = (genes: readonly [string, number][], shown = true) =>
    section(
      'S',
      report({
        transcripts: {
          status: 'ready',
          transcripts: {
            positions: new Float32Array(0),
            colors: new Uint8Array(0),
            count: genes.reduce((sum, [, count]) => sum + count, 0),
            capped: false,
            genes: genes.map(([name, count]) => ({
              name,
              count,
              color: [1, 2, 3] as const,
            })),
          },
        },
      }),
      shown,
    )

  it('names the genes drawn over the sections shown, most points first', () => {
    const legend = stackTranscriptLegend([
      drawn([
        ['AQP4', 2],
        ['SNAP25', 5],
      ]),
      drawn([['AQP4', 4]]),
      drawn([['GFAP', 100]], false),
    ])

    expect(legend.map(({ name, count }) => [name, count])).toEqual([
      ['AQP4', 6],
      ['SNAP25', 5],
    ])
    expect(legend[0]?.color).toEqual([1, 2, 3])
  })

  it('is empty before anything is read', () => {
    expect(
      stackTranscriptLegend([section('S', undefined), section('T', report({}))]),
    ).toEqual([])
  })
})
