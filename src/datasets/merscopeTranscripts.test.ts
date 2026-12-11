import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { merscopeFixtureBytes } from '../test/merscopeFixtures'
import { MERSCOPE_CSV_MAX_BYTES } from './merscopeFormat'
import { readMerscopeTranscripts } from './merscopeTranscripts'
import type { SpatialDataPoints } from './spatialDataPoints'

const URL_ = 'https://example.test/region_0/detected_transcripts.csv'
const CELL_A = '1577590100000000000'
const CELL_B = '1577590100000000001'
const CELL_C = '1577590100000000002'

function serving(body: Uint8Array | string, headers: HeadersInit = {}): typeof fetch {
  return vi.fn<typeof fetch>(
    async () => new Response(typeof body === 'string' ? body : body.slice(), { headers }),
  )
}

// Each point as [gene, cell or null, x, y, row in the file], in file order.
function rows(points: SpatialDataPoints) {
  return Array.from({ length: points.count }, (_, index) => {
    const instance = points.instances?.[index] ?? -1
    return [
      points.featureNames[points.features[index] ?? 0],
      instance < 0 ? null : (points.instanceNames?.[instance] ?? null),
      points.x[index],
      points.y[index],
      points.tableRows[index] ?? -1,
    ] as const
  }).sort((a, b) => a[4] - b[4])
}

describe('readMerscopeTranscripts', () => {
  it('reads the named columns, keeping 19-digit cell IDs and -1 as no cell', async () => {
    const progress: string[] = []
    const points = await readMerscopeTranscripts({
      url: URL_,
      fetcher: serving(merscopeFixtureBytes('detected_transcripts.csv')),
      onProgress: (message) => progress.push(message),
    })

    expect(points.count).toBe(8)
    expect(points.skippedRows).toBe(0)
    expect(points.featureNames).toEqual(['GENE_A', 'GENE_B', 'GENE_C', 'Blank-0'])
    expect(points.instanceNames).toEqual([CELL_A, CELL_B, CELL_C])
    // global_z is a plane index without a spacing, so it is not read.
    expect(points.z).toBeUndefined()
    expect(rows(points)).toEqual([
      ['GENE_A', CELL_A, 1010.5, 2010.25, 0],
      ['GENE_A', CELL_A, 1011, 2009.5, 1],
      ['GENE_B', CELL_B, 1030.25, 2010, 2],
      ['GENE_B', CELL_B, 1029.5, 2011, 3],
      ['GENE_B', CELL_B, 1031, 2009, 4],
      ['GENE_C', CELL_C, 1020, 2030.5, 5],
      ['GENE_A', null, 1020, 2020, 6],
      ['Blank-0', null, 1015, 2025, 7],
    ])
    // Sorted into the grid: every point lies in its cell.
    const { grid } = points
    for (let cell = 0; cell < grid.columnCount * grid.rowCount; cell += 1) {
      for (
        let index = grid.starts[cell] ?? 0;
        index < (grid.starts[cell + 1] ?? 0);
        index += 1
      ) {
        expect(Math.floor((points.x[index] ?? 0) / grid.cellSize) - grid.col0).toBe(
          cell % grid.columnCount,
        )
      }
    }
    expect(progress).toEqual([
      'MERSCOPE detected_transcripts.csv read: 8 transcripts of 4 genes (0.0 MB)',
    ])
  })

  it('reads a gzipped file, and one without cell_id as the 2022 release writes', async () => {
    const text = [
      ',barcode_id,global_x,global_y,global_z,x,y,fov,gene,transcript_id',
      '0,3,5.5,6.5,0,55,65,0,GENE_A,ENST1',
      '1,4,7,8,1,70,80,0,GENE_B,ENST2',
      '',
    ].join('\n')

    const points = await readMerscopeTranscripts({
      url: `${URL_}.gz`,
      fetcher: serving(gzipSync(text)),
    })

    expect(points.count).toBe(2)
    expect(points.instances).toBeUndefined()
    expect(points.instanceNames).toBeUndefined()
    expect(rows(points)).toEqual([
      ['GENE_A', null, 5.5, 6.5, 0],
      ['GENE_B', null, 7, 8, 1],
    ])
  })

  it('leaves out rows without both coordinates', async () => {
    const points = await readMerscopeTranscripts({
      url: URL_,
      fetcher: serving('global_x,global_y,gene\n1,2,A\n,3,B\n4,NA,C\n5,6,D\n'),
    })

    expect(points.count).toBe(2)
    expect(points.skippedRows).toBe(2)
    expect(points.featureNames).toEqual(['A', 'D'])
  })

  it('names the specification columns the file lacks', async () => {
    await expect(
      readMerscopeTranscripts({
        url: URL_,
        fetcher: serving('x,y,gene,cell_id\n1,2,A,-1\n'),
      }),
    ).rejects.toThrow(
      'detected_transcripts.csv has no global_x, global_y columns; MERSCOPE transcripts need global_x, global_y, gene.',
    )
  })

  it('refuses a file over the size limit before fetching it, or from its length', async () => {
    const unfetched = vi.fn<typeof fetch>()

    await expect(
      readMerscopeTranscripts({
        url: URL_,
        byteLength: 35 * 1024 ** 3,
        fetcher: unfetched,
      }),
    ).rejects.toThrow(
      'detected_transcripts.csv is 35840.0 MB, above the 300.0 MB browser load limit.',
    )
    expect(unfetched).not.toHaveBeenCalled()

    const cancel = vi.fn<(reason?: unknown) => Promise<void>>(async () => undefined)
    const body = new ReadableStream<Uint8Array>({ cancel })
    await expect(
      readMerscopeTranscripts({
        url: URL_,
        fetcher: async () =>
          new Response(body, {
            headers: { 'Content-Length': String(MERSCOPE_CSV_MAX_BYTES + 1) },
          }),
      }),
    ).rejects.toThrow('above the 300.0 MB browser load limit')
    expect(cancel).toHaveBeenCalled()
  })

  it('stops past the row limit', async () => {
    await expect(
      readMerscopeTranscripts({
        url: URL_,
        rowLimit: 5,
        fetcher: serving(merscopeFixtureBytes('detected_transcripts.csv')),
      }),
    ).rejects.toThrow(
      'detected_transcripts.csv has more than 5 transcripts. Transcripts are read whole, up to 5, so these are not shown.',
    )
  })
})
