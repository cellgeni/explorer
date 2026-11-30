import type { StackSectionReport } from './StackSectionData'
import { planStackImageLevels, type StackImageLevel } from './stackImageModel'
import type {
  StackTranscriptBudgets,
  StackTranscriptGene,
  StackTranscriptShare,
} from './stackTranscriptsModel'

// What the stack reads beyond its cells (images, outlines, transcripts): how
// the sections share their budgets, and what the stack says under it when a
// section has none, or has less than it could.

// One section, for the notes: its name, whether it is within the range
// shown, and what it has read so far.
export interface StackDetailSection {
  readonly name: string
  readonly shown: boolean
  readonly report: StackSectionReport | undefined
}

// The share of the Boundary limit each shown section may outline: the limit
// is the stack's, over every section, as the transcripts' budget is.
export function stackBoundaryShare(limit: number, shownCount: number): number {
  return Math.max(1, Math.floor(limit / Math.max(1, shownCount)))
}

// The level each section draws its image from, once every image being read
// has said what levels it has: undefined for every section until then, so the
// planes are drawn once and not again as each image arrives; null for a
// section whose image has no level that fits the budget.
export function stackImagePlan(
  sections: readonly StackDetailSection[],
  imagesOn: boolean,
): readonly (StackImageLevel | null | undefined)[] {
  const nothing = sections.map(() => undefined)
  if (!imagesOn) return nothing

  const pending = sections.some(
    ({ shown, report }) =>
      shown &&
      (report === undefined ||
        report.image.status === 'off' ||
        (report.image.status === 'loading' && report.image.levels === null)),
  )
  if (pending) return nothing

  return planStackImageLevels(
    sections.map(({ shown, report }) => (shown ? (report?.image.levels ?? null) : null)),
  )
}

// The genes whose transcripts the sections shown draw, in the colour each is
// drawn in, those with the most points first.
export function stackTranscriptLegend(
  sections: readonly StackDetailSection[],
): readonly StackTranscriptGene[] {
  const byName = new Map<string, StackTranscriptGene>()

  for (const { shown, report } of sections) {
    if (!shown) continue

    for (const gene of report?.transcripts.transcripts?.genes ?? []) {
      const known = byName.get(gene.name)
      byName.set(
        gene.name,
        known === undefined ? gene : { ...known, count: known.count + gene.count },
      )
    }
  }

  return [...byName.values()].sort(
    (left, right) => right.count - left.count || left.name.localeCompare(right.name),
  )
}

export interface StackDetailOptions {
  readonly images: boolean
  readonly boundaries: boolean
  readonly transcripts: boolean
  readonly genes: readonly string[]
  // The Boundary limit, and the stack's transcript budgets, which the shown
  // sections share.
  readonly boundaryLimit: number
  readonly transcriptBudgets: StackTranscriptBudgets
  readonly transcriptShare: StackTranscriptShare
}

// The notes under the stack, one for each thing it could not do for some
// sections, the sections named.
export function stackDetailStatus(
  sections: readonly StackDetailSection[],
  options: StackDetailOptions,
): readonly string[] {
  const shown = sections.filter(
    (section): section is StackDetailSection & { readonly report: StackSectionReport } =>
      section.shown && section.report !== undefined,
  )
  const notes: string[] = []

  if (options.images) notes.push(...imageNotes(sections, shown))

  if (options.boundaries) {
    notes.push(...outlineNotes(shown, sections, options.boundaryLimit))
  }

  if (options.transcripts) notes.push(...transcriptNotes(shown, sections, options))

  return notes
}

type ShownSection = StackDetailSection & { readonly report: StackSectionReport }

function imageNotes(
  all: readonly StackDetailSection[],
  shown: readonly ShownSection[],
): string[] {
  const notes: string[] = []
  const total = all.filter((section) => section.shown).length
  const reading = all.filter(
    ({ shown: isShown, report }) =>
      isShown &&
      (report === undefined ||
        ['off', 'loading', 'composing'].includes(report.image.status)),
  ).length

  if (reading > 0) {
    notes.push(
      `Reading images: ${(total - reading).toLocaleString()} of ${total.toLocaleString()}`,
    )
  }

  const withStatus = (status: string) =>
    shown.filter(({ report }) => report.image.status === status)
  const none = withStatus('none')
  const tooLarge = withStatus('tooLarge')
  const failed = withStatus('error')
  const ready = withStatus('ready')

  if (none.length > 0) notes.push(`No image to show: ${namesText(none)}`)
  if (tooLarge.length > 0) {
    notes.push(`The image is too large for the stack's textures: ${namesText(tooLarge)}`)
  }
  if (failed.length > 0) {
    notes.push(
      `The image could not be read: ${namesText(failed)}${failed[0]?.report.image.error == null ? '' : ` (${failed[0].report.image.error})`}`,
    )
  }

  if (reading === 0 && ready.length > 0) {
    const widest = Math.max(
      ...ready.map(({ report }) => report.image.plane?.level.width ?? 0),
    )
    const tallest = Math.max(
      ...ready.map(({ report }) => report.image.plane?.level.height ?? 0),
    )
    notes.push(
      `Images drawn at up to ${widest.toLocaleString()} × ${tallest.toLocaleString()} pixels each`,
    )
  }

  return notes
}

function outlineNotes(
  shown: readonly ShownSection[],
  all: readonly StackDetailSection[],
  limit: number,
): string[] {
  const notes: string[] = []
  const count = all.filter((section) => section.shown).length
  const withStatus = (...statuses: string[]) =>
    shown.filter(({ report }) => statuses.includes(report.outlines.status))
  const zoom = withStatus('zoom')
  const none = withStatus('none')
  const failed = withStatus('error')

  if (withStatus('checking', 'loading').length > 0) notes.push('Reading cell outlines')
  if (zoom.length > 0) {
    notes.push(
      `Cell outlines are not drawn for ${namesText(zoom)}: too many cells in view. Zoom in, or show fewer sections (the Boundary limit of ${limit.toLocaleString()} cells is shared by the ${count.toLocaleString()} sections shown, ${stackBoundaryShare(limit, count).toLocaleString()} each)`,
    )
  }
  if (none.length > 0) notes.push(`No cell outlines to show: ${namesText(none)}`)
  if (failed.length > 0) {
    notes.push(
      `Cell outlines could not be read: ${namesText(failed)}${failed[0]?.report.outlines.error == null ? '' : ` (${failed[0].report.outlines.error})`}`,
    )
  }

  return notes
}

function transcriptNotes(
  shown: readonly ShownSection[],
  all: readonly StackDetailSection[],
  options: StackDetailOptions,
): string[] {
  if (options.genes.length === 0) return ['Select genes to show their transcripts']

  const notes: string[] = []
  const count = all.filter((section) => section.shown).length
  const withStatus = (...statuses: string[]) =>
    shown.filter(({ report }) => statuses.includes(report.transcripts.status))
  const unavailable = withStatus('unavailable')
  const zoom = withStatus('zoom')
  const failed = withStatus('error')
  const capped = shown.filter(({ report }) => report.transcripts.transcripts?.capped)

  if (withStatus('checking', 'loading').length > 0) notes.push('Reading transcripts')

  // Sections with one reason are named together.
  const reasons = new Map<string, string[]>()
  for (const { name, report } of unavailable) {
    const reason = report.transcripts.reason ?? 'no transcripts to read'
    reasons.set(reason, [...(reasons.get(reason) ?? []), name])
  }
  for (const [reason, names] of reasons) {
    notes.push(
      `No transcripts to show for ${namesText(names)}: ${reason.replace(/\.$/, '')}`,
    )
  }

  // Sections whose tiles' transcripts can be counted are held to the
  // transcripts in view; the others to their cells.
  const byTranscripts = zoom.filter(
    ({ report }) => report.transcripts.transcriptsInView !== null,
  )
  const byCells = zoom.filter(
    ({ report }) => report.transcripts.transcriptsInView === null,
  )
  const sharedBy = `shared by the ${count.toLocaleString()} sections shown`

  if (byTranscripts.length > 0) {
    notes.push(
      `Transcripts are not read for ${namesText(byTranscripts)}: too many in view. Zoom in, or show fewer sections (the exact point limit of ${options.transcriptBudgets.scanned.toLocaleString()} transcripts is ${sharedBy}, ${options.transcriptShare.scanned.toLocaleString()} each)`,
    )
  }
  if (byCells.length > 0) {
    notes.push(
      `Transcripts are not read for ${namesText(byCells)}: more than ${options.transcriptShare.cells.toLocaleString()} cells in view. Zoom in, or show fewer sections (the stack's ${options.transcriptBudgets.cells.toLocaleString()} cells in view are ${sharedBy})`,
    )
  }
  if (capped.length > 0) {
    notes.push(
      `Transcripts stop at ${options.transcriptShare.points.toLocaleString()} points for ${namesText(capped)}; zoom in for the rest (the stack's ${options.transcriptBudgets.points.toLocaleString()} points are shared by the ${count.toLocaleString()} sections shown)`,
    )
  }
  if (failed.length > 0) {
    notes.push(
      `Transcripts could not be read: ${namesText(failed)}${failed[0]?.report.transcripts.reason == null ? '' : ` (${failed[0].report.transcripts.reason})`}`,
    )
  }

  return notes
}

// Up to three names, then how many more.
function namesText(
  sections: readonly { readonly name: string }[] | readonly string[],
): string {
  const names = sections.map((section) =>
    typeof section === 'string' ? section : section.name,
  )
  const shown = names.slice(0, 3).join(', ')

  return names.length > 3 ? `${shown} +${(names.length - 3).toLocaleString()}` : shown
}
