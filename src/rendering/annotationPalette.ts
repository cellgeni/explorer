// Categorical colours for sets whose file gives none: Okabe-Ito's seven
// (black left out), which stay apart under protanopia and deuteranopia (the
// first three at least CIEDE2000 17, all seven 11; a11y-ui review ISS-105),
// then tab10's brown, which keeps the first eight as far apart (tab10's
// orange was 1.6 from Okabe-Ito's under deuteranopia), then the rest of
// tab10 and tab20, Set1, Dark2, Set3, Paired and others. No two are
// within CIE76 ΔE 5 of each other (the test checks): tab10's blue and the
// Dark2 green and orange that Okabe-Ito's own come within that of were left
// out, and the Set1, Paired and later entries that repeated an earlier colour
// were swapped for Kelly and Tableau colours (EXP-049).
export const ANNOTATION_DEFAULT_PALETTE = [
  '#0072b2',
  '#e69f00',
  '#009e73',
  '#cc79a7',
  '#56b4e9',
  '#d55e00',
  '#f0e442',
  '#8c564b',
  '#ff7f0e',
  '#2ca02c',
  '#d62728',
  '#9467bd',
  '#e377c2',
  '#7f7f7f',
  '#bcbd22',
  '#17becf',
  '#aec7e8',
  '#ffbb78',
  '#98df8a',
  '#ff9896',
  '#c5b0d5',
  '#c49c94',
  '#f7b6d2',
  '#c7c7c7',
  '#dbdb8d',
  '#9edae5',
  '#9c755f',
  '#4daf4a',
  '#984ea3',
  '#b3446c',
  '#ffff33',
  '#a65628',
  '#f781bf',
  '#999999',
  '#e41a1c',
  '#7570b3',
  '#e7298a',
  '#66a61e',
  '#e6ab02',
  '#a6761d',
  '#666666',
  '#8dd3c7',
  '#ffffb3',
  '#bebada',
  '#fb8072',
  '#80b1d3',
  '#fdb462',
  '#b3de69',
  '#fccde5',
  '#d9d9d9',
  '#bc80bd',
  '#ccebc5',
  '#ffed6f',
  '#a6cee3',
  '#b2df8a',
  '#dcd300',
  '#fdbf6f',
  '#c2b280',
  '#ffff99',
  '#59a14f',
  '#264653',
  '#2a9d8f',
  '#e9c46a',
  '#f4a261',
  '#e76f51',
  '#003f5c',
  '#58508d',
  '#bc5090',
  '#ff6361',
  '#ffa600',
  '#006d77',
  '#83c5be',
  '#ffddd2',
  '#e29578',
  '#6a4c93',
  '#1982c4',
  '#8ac926',
  '#ffca3a',
  '#3d348b',
  '#7678ed',
  '#f7b801',
  '#f18701',
  '#f35b04',
  '#005f73',
  '#0a9396',
  '#94d2bd',
  '#ee9b00',
  '#ca6702',
  '#bb3e03',
  '#ae2012',
  '#9b2226',
  '#5f0f40',
  '#9a031e',
  '#fb8b24',
  '#e68fac',
  '#0f4c5c',
  '#2b2d42',
  '#8d99ae',
  '#ef233c',
  '#d90429',
  '#118ab2',
  '#06d6a0',
] as const
const FALLBACK_ANNOTATION_COLOR = '#1f77b4'

export function annotationPaletteColor(index: number): string {
  return (
    ANNOTATION_DEFAULT_PALETTE[
      positiveModulo(index, ANNOTATION_DEFAULT_PALETTE.length)
    ] ?? FALLBACK_ANNOTATION_COLOR
  )
}

// Gives palette colours in order, skipping those `usedColors` already has, so
// a colour freed by a removal is used again before a taken one. Once every
// palette colour is taken they repeat in turn, from `usedCount`.
export function unusedAnnotationPaletteColors(
  usedColors: Iterable<string>,
  usedCount: number,
): () => string {
  const used = new Set([...usedColors].map((color) => color.toLowerCase()))
  let paletteIndex = 0
  let count = usedCount

  return () => {
    while (
      paletteIndex < ANNOTATION_DEFAULT_PALETTE.length &&
      used.has(ANNOTATION_DEFAULT_PALETTE[paletteIndex] ?? '')
    ) {
      paletteIndex += 1
    }

    const color =
      paletteIndex < ANNOTATION_DEFAULT_PALETTE.length
        ? (ANNOTATION_DEFAULT_PALETTE[paletteIndex] ?? FALLBACK_ANNOTATION_COLOR)
        : annotationPaletteColor(count)
    used.add(color)
    paletteIndex += 1
    count += 1
    return color
  }
}

export function normalizeAnnotationColor(color: string): string | null {
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : null
}

function positiveModulo(value: number, divisor: number): number {
  return ((Math.trunc(value) % divisor) + divisor) % divisor
}
