// CosMx flat-file names: AtoMx SIP prefixes every file with the run or slide
// name, so a file's name gives its run and role. Kept apart from the parsers
// (cosmxFormat.ts) for the manifest and detection code, which load early.

// Each file's name after the run or slide prefix; a deposit may gzip any of
// them (`.csv.gz`).
export const COSMX_FILE_SUFFIXES = {
  exprMat: '_exprMat_file.csv',
  metadata: '_metadata_file.csv',
  polygons: '-polygons.csv',
  fovPositions: '_fov_positions_file.csv',
} as const

export type CosmxFileRole = keyof typeof COSMX_FILE_SUFFIXES

// The transcripts, which name a run but are not read.
export const COSMX_TRANSCRIPTS_SUFFIX = '_tx_file.csv'

// Each CSV is streamed, so the limit is the text read rather than one string;
// the arrays built from a count matrix are a fraction of its text.
export const COSMX_CSV_MAX_BYTES = 1024 * 1024 * 1024

// Outlines are read whole; larger polygon files start with cell boundaries
// off, as MERSCOPE's boundaries do.
export const COSMX_BOUNDARIES_AUTOLOAD_MAX_BYTES = 100 * 1024 * 1024

// A flat file's run prefix and role, from its name: `Run5654_exprMat_file.csv`
// is run `Run5654`'s count matrix. Null for other names.
export function cosmxFileFromName(name: string): {
  readonly prefix: string
  readonly role: CosmxFileRole | 'transcripts'
  readonly gzip: boolean
} | null {
  const gzip = /\.gz$/i.test(name)
  const plain = gzip ? name.slice(0, -3) : name
  const suffixes: readonly (readonly [CosmxFileRole | 'transcripts', string])[] = [
    ...(Object.entries(COSMX_FILE_SUFFIXES) as [CosmxFileRole, string][]),
    ['transcripts', COSMX_TRANSCRIPTS_SUFFIX],
  ]

  for (const [role, suffix] of suffixes) {
    if (
      plain.length > suffix.length &&
      plain.toLowerCase().endsWith(suffix.toLowerCase())
    ) {
      return { prefix: plain.slice(0, -suffix.length), role, gzip }
    }
  }

  return null
}

export function cosmxFileName(
  prefix: string,
  role: CosmxFileRole,
  gzip: boolean,
): string {
  return `${prefix}${COSMX_FILE_SUFFIXES[role]}${gzip ? '.gz' : ''}`
}
