// What a copied link holds, by the parts of the view a reader sets, for
// Share's message (a11y-ui review ISS-174): "view, genes, colouring and
// 1 panel beside". A version 2 link leaves out each value at its default
// (docs/ui-reference/shareable-url.md), so a part named here is one the
// reader changed or a manifest set.
const LINK_PARTS: readonly {
  readonly label: string
  readonly keys: readonly string[]
}[] = [
  { label: 'view', keys: ['view', 'sectionCamera', 'imageCamera', 'roiCamera', 'roi3d'] },
  { label: 'genes', keys: ['genes', 'geneSets'] },
  {
    label: 'colouring',
    keys: [
      'cellColor',
      'groups',
      'classColors',
      'hiddenClasses',
      'shownClasses',
      'cellTrack',
      'scale',
      'score',
      'geneRange',
    ],
  },
  { label: 'channels', keys: ['channels', 'channelColors', 'channelSets'] },
  { label: 'image plane', keys: ['z', 't', 'p'] },
  { label: 'selection', keys: ['roi', 'card'] },
  { label: 'shapes', keys: ['shapes'] },
  { label: 'Cell Query conditions', keys: ['query'] },
  { label: 'Segment Region settings', keys: ['segment'] },
  { label: 'open panels', keys: ['panel'] },
]

export function shareLinkContents(link: string): readonly string[] {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return []
  }
  // A value may be in the query (`?collection=`) as well as the hash.
  const params = [new URLSearchParams(url.hash.slice(1)), url.searchParams]
  const has = (key: string) => params.some((values) => (values.get(key) ?? '') !== '')
  const parts = LINK_PARTS.filter((part) => part.keys.some(has)).map((part) => part.label)
  const beside = new Set(params.flatMap((values) => values.getAll('compare'))).size

  return beside === 0
    ? parts
    : [...parts, `${beside.toLocaleString()} ${beside === 1 ? 'panel' : 'panels'} beside`]
}

// "view, genes and colouring".
export function listPhrase(items: readonly string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`
}
