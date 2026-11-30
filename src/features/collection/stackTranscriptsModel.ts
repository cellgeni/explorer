import type { Color } from '@deck.gl/core'
import { TRANSCRIPT_EXACT_RENDER_LIMIT } from '../../data/transcriptOverlay'
import type { TranscriptPoint } from '../../data/transcriptOverlay'
import { transcriptFeatureColor } from '../../rendering/transcriptColors'

// The selected genes' transcripts in the stack: exact points for the part of
// each section in view, drawn in the plane of the section. The stack reads
// them only where that is cheap: a region holding few cells, and a budget of
// points shared by the sections, as the Boundary limit is for outlines.

// A stack's budgets, which its sections share, from the exact point limit
// (Settings › Transcripts), the main view's own budget of points to draw and
// of transcripts a read goes through: the tiles in view are read whole, so
// a view of a thousand cells takes twenty seconds a section where one of a
// few dozen takes about three. The platforms whose tiles' counts are not
// known (Atera reads each gene's rows alone) are held to cells in view.
export interface StackTranscriptBudgets {
  // Points drawn, and transcripts of every gene in the tiles in view, over
  // every section of the stack.
  readonly points: number
  readonly scanned: number
  // Cells in view over every section of the stack.
  readonly cells: number
}

export const STACK_TRANSCRIPT_CELL_BUDGET = 5_000

export function stackTranscriptBudgets(
  exactPointLimit: number = TRANSCRIPT_EXACT_RENDER_LIMIT,
): StackTranscriptBudgets {
  return {
    points: exactPointLimit,
    scanned: exactPointLimit,
    cells: STACK_TRANSCRIPT_CELL_BUDGET,
  }
}

export interface StackTranscriptShare {
  // Points a section may draw, transcripts of every gene it may read through
  // in view, and cells it may have in view where the transcripts cannot be
  // counted.
  readonly points: number
  readonly scanned: number
  readonly cells: number
}

// What each of `sectionCount` sections may read of the stack's budgets.
export function stackTranscriptShare(
  sectionCount: number,
  budgets: StackTranscriptBudgets = stackTranscriptBudgets(),
): StackTranscriptShare {
  const sections = Math.max(1, sectionCount)
  const share = (budget: number) => Math.max(1, Math.floor(budget / sections))

  return {
    points: share(budgets.points),
    scanned: share(budgets.scanned),
    cells: share(budgets.cells),
  }
}

// A section's transcripts as deck.gl takes them: positions (x, -y) in the
// dataset's coordinates, as the cells'; a colour for each point by its gene.
// Their z within the section is not used: they are drawn in its plane.
export interface StackTranscripts {
  readonly positions: Float32Array
  readonly colors: Uint8Array
  readonly count: number
  // Each gene with points, with its colour, most points first.
  readonly genes: readonly StackTranscriptGene[]
  // The read stopped at the point limit: more transcripts lie in view.
  readonly capped: boolean
}

export interface StackTranscriptGene {
  readonly name: string
  readonly count: number
  readonly color: readonly [number, number, number]
}

export function stackTranscripts(
  points: readonly TranscriptPoint[],
  capped: boolean,
  colorOf: (gene: string) => Color = transcriptFeatureColor,
): StackTranscripts {
  const positions = new Float32Array(points.length * 2)
  const colors = new Uint8Array(points.length * 4)
  const byGene = new Map<string, { count: number; color: Color }>()

  points.forEach((point, index) => {
    positions[index * 2] = point.position.x
    positions[index * 2 + 1] = -point.position.y

    let gene = byGene.get(point.featureName)
    if (gene === undefined) {
      gene = { count: 0, color: colorOf(point.featureName) }
      byGene.set(point.featureName, gene)
    }
    gene.count += 1
    colors.set(
      [gene.color[0] ?? 0, gene.color[1] ?? 0, gene.color[2] ?? 0, gene.color[3] ?? 255],
      index * 4,
    )
  })

  return {
    positions,
    colors,
    count: points.length,
    capped,
    genes: [...byGene]
      .map(([name, { count, color }]) => ({
        name,
        count,
        color: [color[0] ?? 0, color[1] ?? 0, color[2] ?? 0] as const,
      }))
      .sort(
        (left, right) => right.count - left.count || left.name.localeCompare(right.name),
      ),
  }
}
