import { gzipSync } from 'node:zlib'

// Small CosMx flat-file runs, laid out as AtoMx SIP exports them (see
// docs/plan/phases/32-cosmx.md). Also read by the Playwright smoke test, so
// nothing here needs Vitest.

// The legacy export (2022 public releases, S-BSST1483): quoted headers, a
// quoted `fov` in the metadata, NegPrb columns, `cell_ID` 0 rows for each
// FOV's unassigned transcripts, and FOV positions in pixels only. The
// metadata lists its cells in another order and has one cell the count matrix
// lacks; a polygon belongs to no cell.
export const LEGACY_RUN = {
  exprMat: [
    '"fov","cell_ID","GENE_A","GENE_B","NegPrb3","NegPrb5"',
    '1,0,5,6,1,2',
    '1,1,0,3,1,0',
    '1,2,2,0,0,0',
    '2,0,1,1,0,0',
    '2,1,4,4,0,1',
    '',
  ].join('\n'),
  metadata: [
    '"fov","cell_ID","Area","AspectRatio","CenterX_local_px","CenterY_local_px","CenterX_global_px","CenterY_global_px","Width","Height","Mean.DAPI","Max.DAPI"',
    '"2",1,400,1,10,20,1010,2020,20,20,50,90',
    '"1",1,100,1,10,20,110,220,10,10,30,60',
    '"1",2,200,1.5,30,40,130,240,12,8,NA,70',
    '"2",3,300,1,40,40,1040,2040,15,15,10,20',
    '',
  ].join('\n'),
  polygons: [
    '"fov","cellID","x_local_px","y_local_px","x_global_px","y_global_px"',
    '1,1,0,0,100,210',
    '1,1,20,0,120,210',
    '1,1,20,20,120,230',
    '1,1,0,20,100,230',
    '1,2,20,30,120,230',
    '1,2,40,30,140,230',
    '1,2,40,50,140,250',
    '2,1,0,10,1000,2010',
    '2,1,20,10,1020,2010',
    '2,1,20,30,1020,2030',
    '2,9,0,0,1000,2000',
    '2,9,2,0,1002,2000',
    '2,9,2,2,1002,2002',
    '',
  ].join('\n'),
  fovPositions: [
    '"fov","x_global_px","y_global_px"',
    '1,100,200',
    '2,1000,2000',
    '',
  ].join('\n'),
} as const

// The AtoMx 1.3+ export: Negative and SystemControl columns, study-wide
// `cell` names, FOV-level QC and analysis columns, `nCount_RNA` and
// `Area.um2`, CRLF line ends, and FOV positions in millimetres too
// (0.12029 µm per pixel).
export const ATOMX_RUN = {
  exprMat: [
    'fov,cell_ID,GENE_A,GENE_B,GENE_C,Negative1,SystemControl1,SystemControl2',
    '1,1,1,0,2,0,1,1',
    '1,2,0,5,0,1,0,0',
    '',
  ].join('\r\n'),
  metadata: [
    'fov,Area,CenterX_local_px,CenterY_local_px,cell_id,assay_type,slide_ID,CenterX_global_px,CenterY_global_px,cell_ID,median_RNA,nCount_RNA,nCount_negprobes,Area.um2,RNA_nbclust_0a1b_1_clusters,cell',
    '1,3037,3938,25,c_1_1_1,RNA,1,4256,29816,1,86,3,0,43.9,T cell,c_1_1_1',
    '1,8790,2741,52,c_1_1_2,RNA,1,4300,29700,2,86,5,1,127.2,"Fibroblast, lining",c_1_1_2',
    '',
  ].join('\r\n'),
  fovPositions: [
    'FOV,x_global_px,y_global_px,x_global_mm,y_global_mm',
    '1,0,29791,0.0000000,3.583410',
    '2,4255,29791,0.5119157,3.583410',
    '3,8511,29791,1.0238314,3.583410',
    '4,0,25535,0.0000000,3.071494',
    '',
  ].join('\r\n'),
} as const

// A protein run: mean intensities, not counts.
export const PROTEIN_EXPR_MAT = [
  'fov,cell_ID,CD3,CD45,Ms IgG1',
  '1,1,12.5,300.25,0.5',
  '1,2,0,41.75,1.25',
  '',
].join('\n')

export const COSMX_ROOT = 'https://example.test/cosmx'

// Serves files under COSMX_ROOT by name: strings as text, `gzip` names
// gzipped; HEAD answers with the length.
export function cosmxFetcher(
  files: Readonly<Record<string, string | Uint8Array>>,
  options: { readonly gzip?: readonly string[] } = {},
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const name = decodeURIComponent(url.pathname.split('/').pop() ?? '')
    const file = files[name]

    if (!url.href.startsWith(COSMX_ROOT) || file === undefined) {
      return new Response(null, { status: 404 })
    }

    const text = typeof file === 'string' ? new TextEncoder().encode(file) : file
    const bytes = options.gzip?.includes(name) === true ? gzipSync(text) : text

    return new Response(init?.method === 'HEAD' ? null : bytes.slice(), {
      headers: { 'Content-Length': String(bytes.byteLength) },
    })
  }) as typeof fetch
}

// The files of a run under its prefix.
export function cosmxRunFiles(
  prefix: string,
  run: { readonly [role: string]: string },
): Record<string, string> {
  const suffixes: Readonly<Record<string, string>> = {
    exprMat: '_exprMat_file.csv',
    metadata: '_metadata_file.csv',
    polygons: '-polygons.csv',
    fovPositions: '_fov_positions_file.csv',
  }

  return Object.fromEntries(
    Object.entries(run).map(([role, text]) => [`${prefix}${suffixes[role] ?? ''}`, text]),
  )
}
