import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ANNDATA_ZARR_FIXTURE_ORIGIN,
  annDataZarrFixtureFetcher,
} from '../../test/annDataZarrFixtures'
import {
  NotH5FileError,
  readH5Structure,
  type H5FileRef,
  type H5Structure,
  type ReadH5StructureOptions,
} from '../../data/h5Structure'
import { H5T_CLASS, type H5ValuePreview } from '../../data/h5StructureTypes'
import { createInProcessH5Worker, openH5WorkerFile } from '../../data/h5WorkerFile'
import { parquetChunkCache } from '../../data/parquetChunkCache'
import {
  createH5Bytes,
  writeBrowsableH5ad,
  writeLargeFeatureBarcodeMatrix,
} from '../../test/h5Fixtures'
import { byteRangeFetcher, zipArchive } from '../../test/zipFixtures'
import {
  readParquetStructure,
  type ParquetFileRef,
  type ParquetStructure,
  type ReadParquetStructureOptions,
} from '../../data/parquetStructure'
import {
  readParquetRows as readRows,
  type ParquetRowPreview,
  type ReadParquetRowsOptions,
} from '../../data/parquetRows'
import { spatialDataShapesFixtureBytes } from '../../test/spatialDataShapesFixtures'
import { rangeFetcher, xeniumCellsFixtureBytes } from '../../test/xeniumCellsFixtures'
import {
  structureFromFlatNodes,
  type ReadZarrStructureOptions,
  type ZarrStructure,
} from '../../zarr/zarrStructure'
import type { ZarrValuePreview } from '../../zarr/zarrValuePreview'
import { H5FileView } from './H5StructureView'
import { StoreStructureDrawer, StoreStructureView } from './StoreStructureDrawer'
import { formatBytes } from './storeStructureModel'
import type { ListStoreFolder } from './useStoreFolderListing'
import { useStoreStructure, type ReadZarrValues } from './useStoreStructure'

// Rows read by one test must not be kept for the next.
afterEach(() => {
  parquetChunkCache.clear()
})

const STORE_URL = `${ANNDATA_ZARR_FIXTURE_ORIGIN}/tiny.zarr`
const fixtureFetcher = annDataZarrFixtureFetcher()

type Reader = (url: string, options: ReadZarrStructureOptions) => Promise<ZarrStructure>
type RowsReader = (
  structure: ParquetStructure,
  options: ReadParquetRowsOptions,
) => Promise<ParquetRowPreview>
type ParquetReader = (
  file: ParquetFileRef,
  options: ReadParquetStructureOptions,
) => Promise<ParquetStructure>

type H5Reader = (file: H5FileRef, options: ReadH5StructureOptions) => Promise<H5Structure>

function Harness({
  url = STORE_URL,
  fetcher = fixtureFetcher,
  localFile,
  read,
  readParquet,
  readParquetRows,
  readH5,
}: {
  readonly url?: string
  readonly fetcher?: typeof fetch
  // A file the "Browse Local" button picks.
  readonly localFile?: File
  readonly read?: Reader
  readonly readParquet?: ParquetReader
  readonly readParquetRows?: RowsReader
  readonly readH5?: H5Reader
}) {
  const store = useStoreStructure({
    fetcher,
    ...(read === undefined ? {} : { read }),
    ...(readParquet === undefined ? {} : { readParquet }),
    ...(readParquetRows === undefined ? {} : { readParquetRows }),
    ...(readH5 === undefined ? {} : { readH5 }),
  })

  return (
    <>
      <button
        type="button"
        title="Browse"
        onClick={() => {
          store.browse(url)
        }}
      >
        Browse
      </button>
      {localFile === undefined ? null : (
        <button
          type="button"
          title="Browse Local"
          onClick={() => {
            store.browseLocalFile(localFile)
          }}
        >
          Browse Local
        </button>
      )}
      <StoreStructureDrawer store={store} />
    </>
  )
}

function drawer() {
  return screen.getByRole('dialog', { name: 'Store structure' })
}

function flatStore(flat: Parameters<typeof structureFromFlatNodes>[0]['flat']) {
  return structureFromFlatNodes({
    url: 'https://bucket.test/sample.zarr',
    source: 'consolidated',
    zarrFormat: 2,
    listing: null,
    truncated: false,
    flat,
  })
}

function renderStoreView(
  structure: ZarrStructure,
  readValues: ReadZarrValues = () => Promise.reject(new Error('Not read in this test.')),
  listFolder: ListStoreFolder = () => Promise.resolve(null),
  onBrowseFile: (file: ParquetFileRef) => void = () => undefined,
  onBrowseH5File: (file: H5FileRef) => void = () => undefined,
) {
  render(
    <StoreStructureView
      state={{ status: 'ready', target: structure.url, value: structure }}
      readValues={readValues}
      listFolder={listFolder}
      onRetry={() => undefined}
      onBrowseFile={onBrowseFile}
      onBrowseH5File={onBrowseH5File}
    />,
  )
  return screen.getByRole('tree', { name: 'Store contents' })
}

const SMALL_STORE = [
  { path: '', kind: 'group' },
  { path: 'obs', kind: 'group' },
  { path: 'obs/cluster', kind: 'group' },
  { path: 'obs/cluster/codes', kind: 'array' },
  { path: 'var', kind: 'group' },
  { path: 'var/gene', kind: 'array' },
] as const

describe('the structure tree', () => {
  const row = (path: string) => screen.getByTitle(`Show details of ${path}`)

  it('is one tab stop, with rows as tree items at their levels', () => {
    const tree = renderStoreView(flatStore([...SMALL_STORE]))
    fireEvent.click(screen.getByRole('button', { name: 'Expand All' }))

    const rows = within(tree).getAllByRole('treeitem')
    expect(rows).toHaveLength(6)
    expect(rows.filter((item) => item.tabIndex === 0)).toEqual([row('/')])
    expect(row('obs/cluster/codes')).toHaveAttribute('aria-level', '4')
    expect(row('obs')).toHaveAttribute('aria-expanded', 'true')
    expect(row('var/gene')).not.toHaveAttribute('aria-expanded')
    expect(tree.querySelectorAll('button')).toHaveLength(0)
  })

  it('moves with the arrow keys, Home and End, and opens and closes groups', () => {
    renderStoreView(flatStore([...SMALL_STORE]))
    const key = (key: string) => {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key })
    }
    row('/').focus()

    key('ArrowDown')
    expect(row('obs')).toHaveFocus()
    expect(row('obs')).toHaveAttribute('tabindex', '0')
    expect(row('/')).toHaveAttribute('tabindex', '-1')
    // obs is open (a small store opens the root's child groups).
    key('ArrowRight')
    expect(row('obs/cluster')).toHaveFocus()
    key('ArrowRight')
    expect(row('obs/cluster')).toHaveAttribute('aria-expanded', 'true')
    key('ArrowRight')
    expect(row('obs/cluster/codes')).toHaveFocus()
    key('ArrowLeft')
    expect(row('obs/cluster')).toHaveFocus()
    key('ArrowLeft')
    expect(row('obs/cluster')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTitle('Show details of obs/cluster/codes')).toBeNull()
    key('End')
    expect(row('var/gene')).toHaveFocus()
    key('ArrowUp')
    expect(row('var')).toHaveFocus()
    key('Home')
    expect(row('/')).toHaveFocus()

    // Enter shows a row's details; moving does not.
    key('ArrowDown')
    expect(screen.queryByRole('region', { name: 'obs' })).toBeNull()
    key('Enter')
    expect(screen.getByRole('region', { name: 'obs' })).toBeInTheDocument()
    expect(row('obs')).toHaveAttribute('aria-selected', 'true')
  })

  it('keeps the root open on Collapse All while filtering', () => {
    renderStoreView(flatStore([...SMALL_STORE]))
    fireEvent.change(screen.getByPlaceholderText('Filter by name or path'), {
      target: { value: 'codes' },
    })
    expect(row('obs/cluster/codes')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Collapse All' }))

    expect(row('/')).toHaveAttribute('aria-expanded', 'true')
    expect(row('obs')).toHaveAttribute('aria-expanded', 'false')
  })

  it('moves focus to the first row Show More adds', () => {
    renderStoreView(
      flatStore([
        { path: '', kind: 'group' },
        ...Array.from({ length: 450 }, (_, index) => ({
          path: `item${String(index).padStart(3, '0')}`,
          kind: 'group' as const,
        })),
      ]),
    )
    const more = screen.getByTitle('Show more of the 450 items in the root')
    expect(more).toHaveTextContent('Show More (250 hidden)')
    more.focus()

    fireEvent.keyDown(more, { key: 'Enter' })

    expect(screen.queryByTitle('Show more of the 450 items in the root')).toBeNull()
    expect(row('item200')).toHaveFocus()
    expect(row('item200')).toHaveAttribute('tabindex', '0')
  })
})

// A consolidated SpatialData store over HTTP: its metadata names the elements'
// groups, and the Parquet files beside them are for a listing to find.
const SPATIALDATA_STORE = [
  { path: '', kind: 'group' },
  { path: 'points', kind: 'group' },
  {
    path: 'points/transcripts',
    kind: 'group',
    attributes: { 'encoding-type': 'ngff:points' },
  },
  { path: 'shapes', kind: 'group' },
  {
    path: 'shapes/cells',
    kind: 'group',
    attributes: { 'encoding-type': 'ngff:shapes' },
  },
] as const

describe('files beside a consolidated store’s nodes', () => {
  const row = (path: string) => screen.getByTitle(`Show details of ${path}`)

  it('lists a folder when it is selected, once, and offers the files it finds', async () => {
    const listFolder = vi.fn<ListStoreFolder>(async () => ({
      kind: 'S3 listing',
      entries: { folders: [], files: [{ name: 'shapes.parquet', size: 1_492 }] },
    }))
    const browsed: ParquetFileRef[] = []
    renderStoreView(flatStore([...SPATIALDATA_STORE]), undefined, listFolder, (file) =>
      browsed.push(file),
    )
    expect(listFolder).not.toHaveBeenCalled()
    expect(
      screen.getByText(/Consolidated metadata lists Zarr nodes only\./),
    ).toBeInTheDocument()

    fireEvent.click(row('shapes/cells'))
    // Until the listing arrives the pointer to the file stays.
    expect(screen.getByText(/Its geometry is in shapes\.parquet/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Listing the files in this folder…',
    )
    expect(await screen.findByTitle('Expand cells')).toBeInTheDocument()
    expect(listFolder).toHaveBeenCalledTimes(1)
    expect(listFolder.mock.calls[0]?.[1]).toBe('shapes/cells')
    expect(screen.queryByText(/Its geometry is in shapes\.parquet/)).toBeNull()
    expect(screen.queryByText(/Consolidated metadata lists Zarr nodes only/)).toBeNull()
    expect(
      screen.getByText("Consolidated metadata, and the host's S3 listing for files"),
    ).toBeInTheDocument()

    // The file is in the tree, with its size, and has Browse File of its own.
    fireEvent.click(screen.getByTitle('Expand cells'))
    expect(row('shapes/cells/shapes.parquet')).toHaveTextContent('1.49 KB')
    fireEvent.click(row('shapes/cells/shapes.parquet'))
    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))
    expect(browsed).toEqual([
      {
        url: 'https://bucket.test/sample.zarr/shapes/cells/shapes.parquet',
        byteLength: 1_492,
      },
    ])

    // Opened again, a folder is not listed again.
    fireEvent.click(row('shapes/cells'))
    fireEvent.click(screen.getByTitle('Collapse cells'))
    fireEvent.click(screen.getByTitle('Expand cells'))
    expect(listFolder).toHaveBeenCalledTimes(1)
  })

  // The files a listing finds are files like any other: an HDF5 file gets the
  // HDF5 Browse File, a Parquet file the Parquet one.
  it('offers Browse File for the HDF5 and Parquet files it lists', async () => {
    const listFolder = vi.fn<ListStoreFolder>(async () => ({
      kind: 'S3 listing',
      entries: {
        folders: [],
        files: [
          { name: 'cell_feature_matrix.h5', size: 433_000_000 },
          { name: 'cells.parquet', size: 18_900_000 },
          { name: 'notes.txt', size: 12 },
        ],
      },
    }))
    const parquet: ParquetFileRef[] = []
    const h5: H5FileRef[] = []
    renderStoreView(
      flatStore([{ path: '', kind: 'group' }]),
      undefined,
      listFolder,
      (file) => parquet.push(file),
      (file) => h5.push(file),
    )

    fireEvent.click(row('/'))
    fireEvent.click(await screen.findByTitle('Show details of cell_feature_matrix.h5'))
    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))
    expect(h5).toEqual([
      { url: 'https://bucket.test/sample.zarr/cell_feature_matrix.h5' },
    ])
    expect(parquet).toEqual([])

    fireEvent.click(screen.getByTitle('Show details of cells.parquet'))
    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))
    expect(parquet).toEqual([
      { url: 'https://bucket.test/sample.zarr/cells.parquet', byteLength: 18_900_000 },
    ])
    expect(h5).toHaveLength(1)

    // Neither is offered for a file that is neither.
    fireEvent.click(screen.getByTitle('Show details of notes.txt'))
    expect(screen.queryByRole('button', { name: 'Browse File' })).toBeNull()
  })

  it('lists a group opened with its chevron, but nothing for Expand All', async () => {
    const listFolder = vi.fn<ListStoreFolder>(async () => ({
      kind: 'index page',
      entries: { folders: ['points.parquet'], files: [] },
    }))
    renderStoreView(flatStore([...SPATIALDATA_STORE]), undefined, listFolder)

    fireEvent.click(screen.getByRole('button', { name: 'Expand All' }))
    expect(listFolder).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTitle('Collapse points'))
    fireEvent.click(screen.getByTitle('Expand points'))
    await waitFor(() => {
      expect(listFolder).toHaveBeenCalledTimes(1)
    })
    expect(listFolder.mock.calls[0]?.[1]).toBe('points')
  })

  it('says so, and asks no more folders, when the host lists none', async () => {
    const listFolder = vi.fn<ListStoreFolder>(async () => null)
    renderStoreView(flatStore([...SPATIALDATA_STORE]), undefined, listFolder)

    fireEvent.click(row('shapes/cells'))
    expect(
      await screen.findByText(/The host does not list folders, so the files beside/),
    ).toBeInTheDocument()
    // Today's pointer to the file stays.
    expect(screen.getByText(/Its geometry is in shapes\.parquet/)).toBeInTheDocument()

    fireEvent.click(row('points/transcripts'))
    expect(
      await screen.findByText(/The host does not list folders, so the files beside/),
    ).toBeInTheDocument()
    expect(listFolder).toHaveBeenCalledTimes(1)
  })

  it('says when one folder cannot be listed although the host lists', async () => {
    const listFolder = vi
      .fn<ListStoreFolder>()
      .mockResolvedValueOnce({
        kind: 'S3 listing',
        entries: { folders: [], files: [{ name: 'shapes.parquet' }] },
      })
      .mockResolvedValueOnce(null)
    renderStoreView(flatStore([...SPATIALDATA_STORE]), undefined, listFolder)

    fireEvent.click(row('shapes/cells'))
    await screen.findByTitle('Expand cells')
    fireEvent.click(row('points/transcripts'))

    expect(
      await screen.findByText(/The host could not list this folder/),
    ).toBeInTheDocument()
    expect(listFolder).toHaveBeenCalledTimes(2)
  })

  it('does not list a walked store, which has its files already', () => {
    const listFolder = vi.fn<ListStoreFolder>(async () => null)
    renderStoreView(
      structureFromFlatNodes({
        url: 'https://bucket.test/sample.zarr',
        source: 'walked',
        zarrFormat: 2,
        listing: 'S3 listing',
        truncated: false,
        flat: [...SPATIALDATA_STORE],
      }),
      undefined,
      listFolder,
    )

    fireEvent.click(row('shapes/cells'))

    expect(listFolder).not.toHaveBeenCalled()
    expect(screen.queryByText(/Consolidated metadata lists Zarr nodes only/)).toBeNull()
  })
})

describe('StoreStructureDrawer', () => {
  it('reads the store and shows its tree, summary and node details', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))

    expect(drawer()).toBeVisible()
    expect(await within(drawer()).findByText('Consolidated metadata')).toBeInTheDocument()
    expect(within(drawer()).getByText('Zarr v2')).toBeInTheDocument()
    expect(within(drawer()).getByText('AnnData 0.1.0')).toBeInTheDocument()
    expect(within(drawer()).getByText('13 groups · 14 arrays')).toBeInTheDocument()

    // A small store opens the root's child groups.
    fireEvent.click(screen.getByTitle('Expand cluster'))
    fireEvent.click(screen.getByTitle('Show details of obs/cluster/codes'))

    const details = screen.getByRole('region', { name: 'codes' })
    expect(within(details).getByText('/obs/cluster/codes')).toBeInTheDocument()
    expect(within(details).getByText('Array (Zarr v2)')).toBeInTheDocument()
    expect(within(details).getByText('int8')).toBeInTheDocument()
    expect(
      within(details).getByText(`${STORE_URL}/obs/cluster/codes`),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Collapse obs'))
    expect(screen.queryByTitle('Show details of obs/cluster')).not.toBeInTheDocument()
  })

  it('shows the first values of an array, read as soon as they are cheap', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    await within(drawer()).findByText('Consolidated metadata')

    fireEvent.click(screen.getByTitle('Show details of obs/score'))
    const score = screen.getByRole('region', { name: 'score' })
    const column = await within(score).findByRole('table', { name: 'Values' })
    expect(within(score).getByText('All 6 values.')).toBeInTheDocument()
    // float32, as NumPy prints it.
    expect(within(column).getByText('0.9')).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Show details of X'))
    const matrix = screen.getByRole('region', { name: 'X' })
    const table = await within(matrix).findByRole('table', { name: 'Values' })
    expect(within(matrix).getByText('All 24 values.')).toBeInTheDocument()
    const cells = within(table).getAllByRole('row')[4]?.querySelectorAll('td')
    expect(Array.from(cells ?? [], (cell) => cell.textContent)).toEqual([
      '7',
      '0',
      '8',
      '0',
    ])
  })

  it('filters the tree by path', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    await within(drawer()).findByText('Consolidated metadata')

    fireEvent.change(screen.getByPlaceholderText('Filter by name or path'), {
      target: { value: 'X_' },
    })

    expect(screen.getByText('2 matches.')).toBeInTheDocument()
    expect(screen.getByTitle('Show details of obsm/X_umap')).toBeInTheDocument()
    expect(screen.getByTitle('Show details of obsm/X_scvi')).toBeInTheDocument()
    expect(screen.queryByTitle('Show details of obs')).not.toBeInTheDocument()

    // A group the filter opened closes on request.
    fireEvent.click(screen.getByTitle('Collapse obsm'))
    expect(screen.queryByTitle('Show details of obsm/X_umap')).not.toBeInTheDocument()

    // A matching group keeps its contents, closed.
    fireEvent.change(screen.getByPlaceholderText('Filter by name or path'), {
      target: { value: 'cluster' },
    })
    expect(
      screen.queryByTitle('Show details of obs/cluster/codes'),
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Expand cluster'))
    expect(screen.getByTitle('Show details of obs/cluster/codes')).toBeInTheDocument()
  })

  it('reports a failed read and retries it', async () => {
    const read = vi.fn<Reader>(async () => {
      throw new TypeError('Failed to fetch')
    })
    render(<Harness read={read} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))

    const alert = await within(drawer()).findByRole('alert')
    expect(within(alert).getByText('Network request failed')).toBeInTheDocument()

    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2)
    })
  })

  it('keeps what it read while closed, and stops a read when closed', async () => {
    let finish: (() => void) | undefined
    const signals: AbortSignal[] = []
    const read = vi.fn<Reader>(async (url, options) => {
      if (options.signal !== undefined) signals.push(options.signal)
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return (await import('../../zarr/zarrStructure')).readZarrStructure(url, {
        fetcher: fixtureFetcher,
      })
    })
    render(<Harness read={read} />)

    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    expect(within(drawer()).getByRole('status')).toHaveTextContent('Reading the store…')
    fireEvent.click(screen.getByRole('button', { name: 'Close Store structure' }))
    expect(signals[0]?.aborted).toBe(true)

    // Reopened, it reads again, and keeps the result once it has one.
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => {
      finish?.()
    })
    await within(drawer()).findByText('Consolidated metadata')

    fireEvent.click(screen.getByRole('button', { name: 'Close Store structure' }))
    expect(screen.queryByRole('dialog', { name: 'Store structure' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    expect(within(drawer()).getByText('Consolidated metadata')).toBeInTheDocument()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('browses a Parquet file by address: schema, row groups and column details', async () => {
    const bytes = xeniumCellsFixtureBytes('cells.parquet')
    const readParquet = vi.fn<ParquetReader>((file, options) =>
      readParquetStructure(file, { ...options, fetcher: rangeFetcher(bytes) }),
    )
    render(
      <Harness url="https://bucket.test/run/cells.parquet" readParquet={readParquet} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))

    const dialog = screen.getByRole('dialog', { name: 'Parquet file' })
    expect(
      await within(dialog).findByText('10 rows · 8 columns · 3 row groups'),
    ).toBeInTheDocument()
    expect(readParquet).toHaveBeenCalledWith(
      { url: 'https://bucket.test/run/cells.parquet' },
      expect.anything(),
    )
    expect(within(dialog).getByText('Parquet, format version 2')).toBeInTheDocument()
    expect(within(dialog).getByText('Arrow schema')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Back to Store' })).toBeNull()

    // The file's details list its row groups.
    const file = screen.getByRole('region', { name: 'cells.parquet' })
    const rowGroups = within(file).getByRole('table', { name: 'Row groups' })
    expect(within(rowGroups).getAllByRole('row')).toHaveLength(4)

    fireEvent.click(screen.getByTitle('Show details of cell_area'))
    const details = screen.getByRole('region', { name: 'cell_area' })
    const fact = (label: string) =>
      within(details).getByText(label).nextElementSibling?.textContent
    expect(fact('Type')).toBe('double')
    expect(fact('Stored as')).toBe('DOUBLE')
    expect(fact('Repetition')).toBe('optional')
    expect(fact('Compression')).toBe('ZSTD')
    expect(fact('Nulls')).toBe('1')
    expect(fact('Minimum')).toBe('30')
    expect(fact('Maximum')).toBe('39')
  })

  it('opens a Parquet file from the store, and goes back to the tree as it was', async () => {
    const storeUrl = 'https://bucket.test/sample.zarr'
    const read = vi.fn<Reader>(async () =>
      structureFromFlatNodes({
        url: storeUrl,
        source: 'walked',
        zarrFormat: 2,
        listing: 'S3 listing',
        truncated: false,
        flat: [
          { path: '', kind: 'group' },
          { path: 'shapes', kind: 'group' },
          {
            path: 'shapes/cells',
            kind: 'group',
            attributes: { 'encoding-type': 'ngff:shapes' },
          },
          // The fixture's size, which the footer is read by.
          { path: 'shapes/cells/shapes.parquet', kind: 'file', storedBytes: 2_068 },
        ],
      }),
    )
    const readParquet = vi.fn<ParquetReader>((file, options) =>
      readParquetStructure(file, {
        ...options,
        fetcher: rangeFetcher(spatialDataShapesFixtureBytes('cell_boundaries.parquet')),
      }),
    )
    render(<Harness url={storeUrl} read={read} readParquet={readParquet} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    await within(drawer()).findByText('Contents')

    fireEvent.click(screen.getByTitle('Expand cells'))
    fireEvent.click(screen.getByTitle('Show details of shapes/cells/shapes.parquet'))
    const browseFile = screen.getByRole('button', { name: 'Browse File' })
    browseFile.focus()
    fireEvent.click(browseFile)

    const dialog = screen.getByRole('dialog', { name: 'Parquet file' })
    // Focus goes with the view, not left on a button the drawer hid.
    expect(document.activeElement?.closest('[hidden]')).toBeNull()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(
      await within(dialog).findByText('GeoParquet 1.1.0, pandas, Arrow schema'),
    ).toBeInTheDocument()
    // Its listed size goes with it, so no request is spent finding it out.
    expect(readParquet).toHaveBeenCalledWith(
      { url: `${storeUrl}/shapes/cells/shapes.parquet`, byteLength: 2_068 },
      expect.anything(),
    )
    expect(within(dialog).getByText('WKB geometry')).toBeInTheDocument()
    expect(within(dialog).getByText('pandas index')).toBeInTheDocument()

    const back = within(dialog).getByRole('button', { name: 'Back to Store' })
    back.focus()
    fireEvent.click(back)
    expect(drawer()).toBeVisible()
    // Back where it was in the store.
    expect(screen.getByRole('button', { name: 'Browse File' })).toHaveFocus()
    expect(
      screen.getByTitle('Show details of shapes/cells/shapes.parquet'),
    ).toHaveAttribute('aria-selected', 'true')
    expect(read).toHaveBeenCalledTimes(1)
  })

  describe('a points folder of Parquet parts', () => {
    const storeUrl = 'https://bucket.test/sample.zarr'
    const partUrl = (index: number) =>
      `${storeUrl}/points/tx/points.parquet/part.${index}.parquet`
    const cells = xeniumCellsFixtureBytes('cells.parquet')
    const cellsV1 = xeniumCellsFixtureBytes('cells_v1.parquet')

    // A listed store whose points element holds `files` as parts.
    function renderPoints(files: readonly Uint8Array[]) {
      const fetcher = byteRangeFetcher(
        new Map(files.map((bytes, index) => [partUrl(index), bytes])),
      )
      const read = vi.fn<Reader>(async () =>
        structureFromFlatNodes({
          url: storeUrl,
          source: 'walked',
          zarrFormat: 2,
          listing: 'S3 listing',
          truncated: false,
          flat: [
            { path: '', kind: 'group' },
            { path: 'points', kind: 'group' },
            {
              path: 'points/tx',
              kind: 'group',
              attributes: { 'encoding-type': 'ngff:points' },
            },
            ...files.map((bytes, index) => ({
              path: `points/tx/points.parquet/part.${index}.parquet`,
              kind: 'file' as const,
              storedBytes: bytes.byteLength,
            })),
          ],
        }),
      )
      const readParquet = vi.fn<ParquetReader>((file, options) =>
        readParquetStructure(file, { ...options, fetcher }),
      )
      const readParquetRows = vi.fn<RowsReader>((structure, options) =>
        readRows(structure, { ...options, fetcher }),
      )
      render(
        <Harness
          url={storeUrl}
          read={read}
          readParquet={readParquet}
          readParquetRows={readParquetRows}
        />,
      )
      return { readParquet, readParquetRows }
    }

    async function openTable() {
      fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
      await within(drawer()).findByText('Contents')
      fireEvent.click(screen.getByTitle('Expand tx'))
      fireEvent.click(screen.getByTitle('Show details of points/tx'))
      fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))
      return screen.getByRole('dialog', { name: 'Parquet file' })
    }

    it('opens as one table: its rows, parts, schema and row groups', async () => {
      const { readParquet } = renderPoints([cells, cells, cells])
      const dialog = await openTable()

      expect(
        await within(dialog).findByText('30 rows · 8 columns · 9 row groups'),
      ).toBeInTheDocument()
      expect(readParquet).toHaveBeenCalledWith(
        {
          url: `${storeUrl}/points/tx/points.parquet`,
          parts: [0, 1, 2].map((index) => ({
            url: partUrl(index),
            byteLength: cells.byteLength,
          })),
        },
        expect.anything(),
      )
      expect(
        within(dialog).getByText(/ in 3 parts, of which the footers are /),
      ).toBeVisible()
      expect(within(dialog).getByText('The same in all 3 parts')).toBeVisible()
      const file = screen.getByRole('region', { name: 'points.parquet' })
      expect(within(file).getByText('Table (Parquet, a folder of 3 parts)')).toBeVisible()
      // The row groups say which part holds each.
      const groups = within(file).getByRole('table', { name: 'Row groups' })
      expect(
        within(groups)
          .getAllByRole('columnheader')
          .map((header) => header.textContent),
      ).toEqual(['Group', 'Part', 'Rows', 'Compressed', 'Uncompressed'])
      expect(within(groups).getAllByRole('row')).toHaveLength(10)
      expect(
        within(groups).getAllByText('part.2.parquet', { selector: 'td' }),
      ).toHaveLength(3)
      // There is no one address for a folder of parts to copy.
      expect(within(file).queryByRole('button', { name: 'Copy' })).toBeNull()
    })

    it('says which parts have another schema than the first', async () => {
      renderPoints([cells, cells, cellsV1])
      const dialog = await openTable()

      expect(
        await within(dialog).findByText('1 part differ from the first'),
      ).toBeVisible()
      expect(
        within(dialog).getByText(
          /part\.2\.parquet: 6 columns where the first part has 8/,
        ),
      ).toBeVisible()
    })

    it('pages through the rows from one part to the next', async () => {
      const { readParquetRows } = renderPoints([cells, cells])
      const dialog = await openTable()
      await within(dialog).findByText('20 rows · 8 columns · 6 row groups')

      fireEvent.click(within(dialog).getByRole('button', { name: 'Rows' }))
      await within(dialog).findByRole('table', { name: 'First rows' })
      expect(
        within(dialog).getByText(
          /^First 4 rows of 20, from row group 0 \(part\.0\.parquet\);/,
        ),
      ).toBeVisible()

      // The last rows of the first part, then the first of the second.
      const field = within(dialog).getByRole('spinbutton', { name: 'Go to row' })
      fireEvent.change(field, { target: { value: '8' } })
      fireEvent.keyDown(field, { key: 'Enter' })
      await within(dialog).findByText(
        /^Rows 8 to 9 of 20, from row group 2 \(part\.0\.parquet\);/,
      )
      fireEvent.click(within(dialog).getByRole('button', { name: 'Next Rows' }))
      await within(dialog).findByText(
        /^Rows 10 to 13 of 20, from row group 3 \(part\.1\.parquet\);/,
      )
      expect(readParquetRows.mock.lastCall?.[1]).toMatchObject({ rowStart: 10, rows: 4 })
    })

    it('says when the zip compresses the parts that Browse File would read', async () => {
      const storeZip = 'https://bucket.test/sample.zarr.zip'
      const read = vi.fn<Reader>(async () =>
        structureFromFlatNodes({
          url: storeZip,
          source: 'zip',
          zarrFormat: 2,
          listing: null,
          truncated: false,
          flat: [
            { path: '', kind: 'group' },
            {
              path: 'points/tx',
              kind: 'group',
              attributes: { 'encoding-type': 'ngff:points' },
            },
            ...[0, 1].map((index) => ({
              path: `points/tx/points.parquet/part.${index}.parquet`,
              kind: 'file' as const,
              storedBytes: 2_000_000,
              deflated: true,
            })),
          ],
        }),
      )
      const readParquet = vi.fn<ParquetReader>(() => new Promise(() => undefined))
      render(<Harness url={storeZip} read={read} readParquet={readParquet} />)
      fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
      await within(drawer()).findByText('Contents')
      fireEvent.click(screen.getByTitle('Expand tx'))
      fireEvent.click(screen.getByTitle('Show details of points/tx'))

      expect(
        screen.getByText(
          'The zip compresses 2 of these parts, so reading their footers means downloading all of them (4 MB uncompressed).',
        ),
      ).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))
      // Each part's path is in the zip, and the footers are counted as they come.
      expect(readParquet.mock.calls[0]?.[0]).toEqual({
        url: storeZip,
        zipPath: 'points/tx/points.parquet',
        parts: [0, 1].map((index) => ({
          url: storeZip,
          zipPath: `points/tx/points.parquet/part.${index}.parquet`,
        })),
      })
      expect(
        within(screen.getByRole('dialog', { name: 'Parquet file' })).getByRole('status'),
      ).toHaveTextContent('Reading the parts’ footers… 0 of 2')
    })
  })

  it('shows the first rows of a file, read as soon as they are cheap', async () => {
    const fetcher = rangeFetcher(spatialDataShapesFixtureBytes('cell_boundaries.parquet'))
    const readParquetRows = vi.fn<RowsReader>((structure, options) =>
      readRows(structure, { ...options, fetcher }),
    )
    render(
      <Harness
        url="https://bucket.test/shapes.parquet"
        readParquet={(file, options) =>
          readParquetStructure(file, { ...options, fetcher })
        }
        readParquetRows={readParquetRows}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    const dialog = screen.getByRole('dialog', { name: 'Parquet file' })
    await within(dialog).findByText('4 rows · 2 columns · 1 row group')
    fireEvent.click(screen.getByTitle('Show details of geometry'))

    fireEvent.click(within(dialog).getByRole('button', { name: 'Rows' }))
    const table = await within(dialog).findByRole('table', { name: 'First rows' })
    expect(readParquetRows).toHaveBeenCalledTimes(1)
    expect(
      within(dialog).getByText(/^First 4 rows of 4, from row group 0; read /),
    ).toBeInTheDocument()
    const [header, first] = within(table).getAllByRole('row')
    expect(header?.textContent).toBe('Rowgeometrybinary__index_level_0__string')
    expect(within(first ?? table).getByText('Polygon, 5 points')).toBeInTheDocument()
    expect(within(first ?? table).getByText('aaaa-1')).toBeInTheDocument()

    // The tree keeps its selection, and the rows are not read again.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Columns' }))
    expect(screen.getByTitle('Show details of geometry')).toHaveAttribute(
      'aria-selected',
      'true',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rows' }))
    expect(within(dialog).getByRole('table', { name: 'First rows' })).toBeInTheDocument()
    expect(readParquetRows).toHaveBeenCalledTimes(1)
  })

  it('pages through the rows of a file, from one row group to the next', async () => {
    const fetcher = rangeFetcher(xeniumCellsFixtureBytes('cells.parquet'))
    const readParquetRows = vi.fn<RowsReader>((structure, options) =>
      readRows(structure, { ...options, fetcher }),
    )
    render(
      <Harness
        url="https://bucket.test/cells.parquet"
        readParquet={(file, options) =>
          readParquetStructure(file, { ...options, fetcher })
        }
        readParquetRows={readParquetRows}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    const dialog = screen.getByRole('dialog', { name: 'Parquet file' })
    await within(dialog).findByText('10 rows · 8 columns · 3 row groups')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rows' }))
    await within(dialog).findByRole('table', { name: 'First rows' })
    expect(
      within(dialog).getByText(/^First 4 rows of 10, from row group 0;/),
    ).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Previous Rows' })).toBeDisabled()

    // The next page holds the second row group's rows, numbered from the file's start.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next Rows' }))
    const table = await within(dialog).findByRole('table', { name: 'Rows' })
    expect(
      within(dialog).getByText(/^Rows 4 to 7 of 10, from row group 1;/),
    ).toBeVisible()
    const rowNumbers = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.firstElementChild?.textContent)
    expect(rowNumbers).toEqual(['4', '5', '6', '7'])
    expect(readParquetRows.mock.lastCall?.[1]).toMatchObject({ rowStart: 4, rows: 4 })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next Rows' }))
    await within(dialog).findByText(/^Rows 8 to 9 of 10, from row group 2;/)
    expect(within(dialog).getByRole('button', { name: 'Next Rows' })).toBeDisabled()

    // A row typed in starts the page there; the control counts from 0.
    const field = within(dialog).getByRole('spinbutton', { name: 'Go to row' })
    fireEvent.change(field, { target: { value: '5' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await within(dialog).findByText(/^Rows 5 to 7 of 10, from row group 1;/)

    // Back, a page ends where the one shown starts: first in the same row
    // group, then in the one before it.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous Rows' }))
    await within(dialog).findByText(/^Row 4 of 10, from row group 1;/)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous Rows' }))
    await within(dialog).findByText(/^First 4 rows of 10, from row group 0;/)
    expect(within(dialog).getByRole('table', { name: 'First rows' })).toBeVisible()
  })

  it('asks before reading rows that may cost a large row group', async () => {
    const fetcher = rangeFetcher(xeniumCellsFixtureBytes('cells.parquet'))
    const readParquetRows = vi.fn<RowsReader>((structure, options) =>
      readRows(structure, { ...options, fetcher }),
    )
    // The first row group's chunks as if they were 20 MB.
    const readParquet = vi.fn<ParquetReader>(async (file, options) => {
      const structure = await readParquetStructure(file, { ...options, fetcher })
      return {
        ...structure,
        rowGroups: structure.rowGroups.map((group, index) =>
          index === 0 ? { ...group, compressedBytes: 20_000_000 } : group,
        ),
      }
    })
    render(
      <Harness
        url="https://bucket.test/cells.parquet"
        readParquet={readParquet}
        readParquetRows={readParquetRows}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    const dialog = screen.getByRole('dialog', { name: 'Parquet file' })
    await within(dialog).findByText('10 rows · 8 columns · 3 row groups')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Rows' }))
    expect(within(dialog).getByText(/up to 20 MB/)).toBeInTheDocument()
    expect(readParquetRows).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Read Rows' }))
    const table = await within(dialog).findByRole('table', { name: 'First rows' })
    expect(within(table).getAllByRole('row')).toHaveLength(5)
    expect(within(table).getAllByText('null')).toHaveLength(1)
  })

  it('reads an HDF5 file and shows its datasets and first values', async () => {
    const bytes = await createH5Bytes(writeBrowsableH5ad)
    const closes: (() => void)[] = []
    const readH5 = vi.fn<H5Reader>(async (url, options) => {
      const structure = await readH5Structure(url, {
        ...options,
        open: () => openH5WorkerFile(bytes.slice()),
      })
      const close = vi.fn(structure.close)
      closes.push(close)
      return { ...structure, close }
    })
    const { unmount } = render(
      <Harness url="https://bucket.test/run/sample.h5ad" readH5={readH5} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))

    const dialog = screen.getByRole('dialog', { name: 'HDF5 file' })
    expect(
      await within(dialog).findByText('AnnData (encoding 0.1.0)'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('6 groups · 6 datasets · 2 links'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('missing target')).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Show details of X/data'))
    const data = screen.getByRole('region', { name: 'data' })
    expect(within(data).getByText('gzip (level 4)')).toBeInTheDocument()
    expect(within(data).getByText('256 · 4 chunks')).toBeInTheDocument()
    expect(within(data).getByText('float32')).toBeInTheDocument()

    // Cheap to read, so read at once.
    fireEvent.click(screen.getByTitle('Show details of obs/_index'))
    const index = screen.getByRole('region', { name: '_index' })
    const table = await within(index).findByRole('table', { name: 'Values' })
    expect(within(table).getByText('cell-99')).toBeInTheDocument()
    expect(within(index).getByText('The first 100, of 250.')).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Show details of uns/pi'))
    const scalar = screen.getByRole('region', { name: 'pi' })
    expect(await within(scalar).findByText('3.5')).toBeInTheDocument()

    // The worker closes with the drawer's owner.
    unmount()
    expect(closes).toHaveLength(1)
    expect(closes[0]).toHaveBeenCalledTimes(1)
  })
})

describe('Browse File for an HDF5 file in a store, a zip and on disk', () => {
  const ZIP_URL = 'https://bucket.test/Xenium_outs.zip'
  const ENTRY = 'outs/cell_feature_matrix.h5'

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // A run folder zipped whole, with a matrix of over 2 MiB, read as the H5
  // worker reads it: by range, from the archive.
  async function zippedRun(deflate: boolean) {
    const bytes = await createH5Bytes((file) => {
      writeLargeFeatureBarcodeMatrix(file)
    })
    const zip = zipArchive([
      { name: 'outs/experiment.xenium', data: new Uint8Array(50) },
      { name: ENTRY, data: bytes, deflate },
    ])
    const fetcher = byteRangeFetcher(new Map([[ZIP_URL, zip]]))
    // The worker's first request goes to the page's fetch.
    vi.stubGlobal('fetch', fetcher)
    const readH5 = (
      file: H5FileRef,
      options: ReadH5StructureOptions,
      limits: Partial<ReadH5StructureOptions> = {},
    ) =>
      readH5Structure(file, {
        ...options,
        ...limits,
        workerFactory: () =>
          createInProcessH5Worker({
            createRangeRead: () => (start, end) => zip.slice(start, end),
          }),
      })

    return { bytes, fetcher, readH5 }
  }

  function zipTree(
    flat: Parameters<typeof structureFromFlatNodes>[0]['flat'],
  ): ZarrStructure {
    return {
      ...structureFromFlatNodes({
        url: ZIP_URL,
        source: 'zip',
        zarrFormat: null,
        listing: null,
        truncated: false,
        flat,
      }),
      zip: { fileCount: flat.length, root: '', bytes: 10, zarr: false },
    }
  }

  it('lists a zipped run, browses its stored HDF5 entry in place, and goes back', async () => {
    const { bytes, fetcher, readH5 } = await zippedRun(false)
    render(<Harness url={ZIP_URL} fetcher={fetcher} readH5={readH5} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))

    expect(await within(drawer()).findByText('Zip archive')).toBeInTheDocument()
    expect(within(drawer()).getByText('2 files')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle(`Show details of ${ENTRY}`))
    const browseFile = screen.getByRole('button', { name: 'Browse File' })
    expect(browseFile).toBeEnabled()
    // Stored, so there is nothing to say about the zip's compression.
    expect(screen.queryByText(/The zip compresses this file/)).toBeNull()
    browseFile.focus()
    fireEvent.click(browseFile)

    const dialog = screen.getByRole('dialog', { name: 'HDF5 file' })
    expect(
      await within(dialog).findByText('10x feature-barcode matrix'),
    ).toBeInTheDocument()
    // Where it is, with no address of its own to copy.
    expect(within(dialog).getByText(ENTRY)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Copy' })).toBeNull()
    // The entry's size, read in parts rather than whole.
    const shown = dialog.querySelector<HTMLElement>('.store-structure-view:not([hidden])')
    expect(shown).not.toBeNull()
    expect(
      within(shown as HTMLElement).getByText(formatBytes(bytes.byteLength)),
    ).toBeVisible()
    expect(within(shown as HTMLElement).getByText(/ in \d+ requests?$/)).toBeVisible()

    const back = within(dialog).getByRole('button', { name: 'Back to Store' })
    back.focus()
    fireEvent.click(back)
    expect(drawer()).toBeVisible()
    expect(screen.getByRole('button', { name: 'Browse File' })).toHaveFocus()
    expect(screen.getByTitle(`Show details of ${ENTRY}`)).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('says why a compressed entry over the limit is not browsed', async () => {
    const { fetcher, readH5 } = await zippedRun(true)
    render(
      <Harness
        url={ZIP_URL}
        fetcher={fetcher}
        // The entry is under the limit the tree knows, so Browse File is
        // offered; the read holds it to this one.
        readH5={(file, options) =>
          readH5(file, options, { maxInflatedBytes: 1024 * 1024 })
        }
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    await within(drawer()).findByText('Zip archive')
    fireEvent.click(screen.getByTitle(`Show details of ${ENTRY}`))
    expect(
      screen.getByText(/The zip compresses this file, so browsing it means/),
    ).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))

    const dialog = screen.getByRole('dialog', { name: 'HDF5 file' })
    const alert = await within(dialog).findByRole('alert')
    expect(
      within(alert).getByText('Zip directory or entry too large'),
    ).toBeInTheDocument()
    expect(alert).toHaveTextContent(
      /^Zip directory or entry too largeXenium_outs\.zip: outs\/cell_feature_matrix\.h5 is compressed in the zip, so browsing it means downloading and inflating all of it, and at \d+ MiB uncompressed it is over the 1 MiB limit for that\. Zip the folder without compression \(zip -0 -r\), or host the file unzipped, to browse it in parts\./,
    )
    // Nothing of the entry was shown, and the zip's files are a click away.
    expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Back to Store' }),
    ).toBeInTheDocument()
  })

  it('does not offer a compressed entry over the limit', () => {
    const onBrowseH5File = vi.fn()
    render(
      <StoreStructureView
        state={{
          status: 'ready',
          target: ZIP_URL,
          value: zipTree([
            { path: '', kind: 'folder' },
            {
              path: 'outs/big.h5',
              kind: 'file',
              storedBytes: 400_000_000,
              deflated: true,
            },
            {
              path: 'outs/small.h5',
              kind: 'file',
              storedBytes: 5_000_000,
              deflated: true,
            },
            { path: 'outs/stored.h5ad', kind: 'file', storedBytes: 9_000_000_000 },
          ]),
        }}
        readValues={() => Promise.reject(new Error('Not read in this test.'))}
        listFolder={() => Promise.resolve(null)}
        onRetry={() => undefined}
        onBrowseFile={() => undefined}
        onBrowseH5File={onBrowseH5File}
      />,
    )

    fireEvent.click(screen.getByTitle('Show details of outs/big.h5'))
    expect(screen.getByRole('button', { name: 'Browse File' })).toBeDisabled()
    expect(
      screen.getByText(
        'The zip compresses this file, and at 400 MB uncompressed it is over the 315 MB limit for reading a compressed file whole, so it cannot be browsed. Zip the folder without compression (zip -0 -r), or host the file unzipped, to browse it in parts.',
      ),
    ).toBeInTheDocument()

    // Within the limit it is read whole, and the note says so.
    fireEvent.click(screen.getByTitle('Show details of outs/small.h5'))
    expect(
      screen.getByText(
        'The zip compresses this file, so browsing it means downloading all of it (5 MB uncompressed).',
      ),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))
    expect(onBrowseH5File).toHaveBeenCalledWith({
      url: ZIP_URL,
      zipPath: 'outs/small.h5',
    })

    // Stored, a file of any size is read in parts.
    fireEvent.click(screen.getByTitle('Show details of outs/stored.h5ad'))
    expect(screen.getByRole('button', { name: 'Browse File' })).toBeEnabled()
    expect(screen.queryByText(/The zip compresses this file/)).toBeNull()
  })

  // A zipped run's directory names every file, so there is nothing for a
  // listing to add, and no request to make.
  it('does not list the folders of a zipped run', () => {
    const listFolder = vi.fn<ListStoreFolder>(async () => null)
    render(
      <StoreStructureView
        state={{
          status: 'ready',
          target: ZIP_URL,
          value: zipTree([
            { path: '', kind: 'folder' },
            { path: 'outs/cell_feature_matrix.h5', kind: 'file', storedBytes: 9 },
          ]),
        }}
        readValues={() => Promise.reject(new Error('Not read in this test.'))}
        listFolder={listFolder}
        onRetry={() => undefined}
        onBrowseFile={() => undefined}
        onBrowseH5File={() => undefined}
      />,
    )

    fireEvent.click(screen.getByTitle('Show details of /'))
    fireEvent.click(screen.getByTitle('Show details of outs/cell_feature_matrix.h5'))

    expect(listFolder).not.toHaveBeenCalled()
    expect(screen.queryByText(/Consolidated metadata lists Zarr nodes only/)).toBeNull()
    // Its HDF5 file is still browsable.
    expect(screen.getByRole('button', { name: 'Browse File' })).toBeEnabled()
  })

  it('opens an HDF5 file a listed folder holds by its address, and goes back', async () => {
    const bytes = await createH5Bytes(writeBrowsableH5ad)
    const storeUrl = 'https://bucket.test/run.zarr'
    const read = vi.fn<Reader>(async () =>
      structureFromFlatNodes({
        url: storeUrl,
        source: 'walked',
        zarrFormat: 2,
        listing: 'S3 listing',
        truncated: false,
        flat: [
          { path: '', kind: 'group' },
          { path: 'sample.h5ad', kind: 'file', storedBytes: bytes.byteLength },
        ],
      }),
    )
    const readH5 = vi.fn<H5Reader>((file, options) =>
      readH5Structure(file, { ...options, open: () => openH5WorkerFile(bytes.slice()) }),
    )
    render(<Harness url={storeUrl} read={read} readH5={readH5} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    await within(drawer()).findByText('Contents')

    fireEvent.click(screen.getByTitle('Show details of sample.h5ad'))
    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))

    const dialog = screen.getByRole('dialog', { name: 'HDF5 file' })
    expect(readH5).toHaveBeenCalledWith(
      { url: `${storeUrl}/sample.h5ad` },
      expect.anything(),
    )
    expect(
      await within(dialog).findByText('AnnData (encoding 0.1.0)'),
    ).toBeInTheDocument()
    // It has an address of its own to copy.
    expect(within(dialog).getByRole('button', { name: 'Copy' })).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Back to Store' }))
    expect(screen.getByTitle('Show details of sample.h5ad')).toBeVisible()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('browses a picked local file in place, with no store to go back to', async () => {
    const bytes = await createH5Bytes(writeBrowsableH5ad)
    const file = new File([bytes.slice()], 'sample.h5ad')
    const closes: (() => void)[] = []
    const readH5 = vi.fn<H5Reader>(async (target, options) => {
      const structure = await readH5Structure(target, {
        ...options,
        open: () => openH5WorkerFile(bytes.slice()),
      })
      const close = vi.fn(structure.close)
      closes.push(close)
      return { ...structure, close }
    })
    const { unmount } = render(<Harness localFile={file} readH5={readH5} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse Local' }))

    const dialog = screen.getByRole('dialog', { name: 'HDF5 file' })
    expect(readH5).toHaveBeenCalledWith({ file }, expect.anything())
    expect(within(dialog).getByTitle('sample.h5ad')).toBeInTheDocument()
    expect(
      await within(dialog).findByText('AnnData (encoding 0.1.0)'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('On this computer, read in place; nothing is uploaded.'),
    ).toBeInTheDocument()
    // Opened on its own: no store, and no address to copy.
    expect(within(dialog).queryByRole('button', { name: 'Back to Store' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Copy' })).toBeNull()

    fireEvent.click(screen.getByTitle('Show details of obs/_index'))
    const index = screen.getByRole('region', { name: '_index' })
    const table = await within(index).findByRole('table', { name: 'Values' })
    expect(within(table).getByText('cell-99')).toBeInTheDocument()

    unmount()
    expect(closes[0]).toHaveBeenCalledTimes(1)
  })

  it('reports a local file that is not HDF5, and reads it again on Retry', async () => {
    const bytes = await createH5Bytes(writeBrowsableH5ad)
    const file = new File([bytes.slice()], 'notes.h5')
    const readH5 = vi
      .fn<H5Reader>()
      .mockRejectedValueOnce(new NotH5FileError('notes.h5'))
      .mockImplementation((target, options) =>
        readH5Structure(target, {
          ...options,
          open: () => openH5WorkerFile(bytes.slice()),
        }),
      )
    render(<Harness localFile={file} readH5={readH5} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse Local' }))

    const dialog = screen.getByRole('dialog', { name: 'HDF5 file' })
    const alert = await within(dialog).findByRole('alert')
    expect(within(alert).getByText('Not an HDF5 file')).toBeInTheDocument()
    expect(alert).toHaveTextContent('notes.h5 is not an HDF5 file h5wasm can open.')
    expect(within(dialog).getByTitle('notes.h5')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }))

    expect(
      await within(dialog).findByText('AnnData (encoding 0.1.0)'),
    ).toBeInTheDocument()
    expect(readH5).toHaveBeenCalledTimes(2)
    expect(readH5.mock.calls[1]?.[0]).toEqual({ file })
  })
})

describe('Zarr Read Values', () => {
  // A 100,000 × 30,000 float32 matrix in 2,000 × 1,000 chunks: its first
  // block's chunk decodes to 8 MB, so its values wait for Read Values.
  const store = flatStore([
    { path: '', kind: 'group' },
    {
      path: 'X',
      kind: 'array',
      zarrFormat: 2,
      metadata: {
        zarr_format: 2,
        shape: [100_000, 30_000],
        chunks: [2_000, 1_000],
        dtype: '<f4',
        compressor: null,
        filters: null,
        fill_value: 0,
        order: 'C',
      },
    },
  ])

  it('asks before reading an array whose first chunk is large', async () => {
    const readValues = vi.fn<ReadZarrValues>(async () => ({
      shape: [1, 2],
      values: [1.5, 2],
    }))
    renderStoreView(store, readValues)
    fireEvent.click(screen.getByTitle('Show details of X'))
    const details = screen.getByRole('region', { name: 'X' })

    expect(
      within(details).getByText(
        'Reading the first values may read up to about 8 MB of the store.',
      ),
    ).toBeInTheDocument()
    expect(readValues).not.toHaveBeenCalled()

    fireEvent.click(within(details).getByRole('button', { name: 'Read Values' }))

    expect(
      await within(details).findByRole('table', { name: 'Values' }),
    ).toBeInTheDocument()
    expect(
      within(details).getByText('The first 1 × 2, of 100,000 × 30,000.'),
    ).toBeInTheDocument()
    expect(within(details).getByText('1.5')).toBeInTheDocument()
    expect(readValues).toHaveBeenCalledTimes(1)
    expect(readValues).toHaveBeenCalledWith(
      store,
      expect.objectContaining({ path: 'X' }),
      expect.any(AbortSignal),
    )
  })

  it('says which index of a third dimension it shows', async () => {
    const cube = flatStore([
      { path: '', kind: 'group' },
      {
        path: 'cube',
        kind: 'array',
        zarrFormat: 2,
        metadata: {
          zarr_format: 2,
          shape: [500, 50, 3],
          chunks: [500, 50, 3],
          dtype: '|u1',
          compressor: null,
          filters: null,
          fill_value: 0,
          order: 'C',
        },
      },
    ])
    renderStoreView(cube, async () => ({
      shape: [100, 20, 1],
      values: Array.from({ length: 2_000 }, () => 1),
    }))
    fireEvent.click(screen.getByTitle('Show details of cube'))

    expect(
      await screen.findByText(
        'The first 100 × 20 at index 0 of dimension 3, of 500 × 50 × 3.',
      ),
    ).toBeInTheDocument()
  })

  it('reports a failed read and retries it', async () => {
    let fail = true
    const readValues = vi.fn<ReadZarrValues>(async (): Promise<ZarrValuePreview> => {
      if (fail) throw new Error('Zarr chunk X/0.0 could not be read (HTTP 403).')
      return { shape: [1, 1], values: [3] }
    })
    renderStoreView(store, readValues)
    fireEvent.click(screen.getByTitle('Show details of X'))
    const details = screen.getByRole('region', { name: 'X' })
    fireEvent.click(within(details).getByRole('button', { name: 'Read Values' }))

    const alert = await within(details).findByRole('alert')
    expect(within(alert).getByRole('button', { name: 'Retry' })).toHaveFocus()

    fail = false
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(
      await within(details).findByRole('table', { name: 'Values' }),
    ).toBeInTheDocument()
    expect(within(details).getByRole('heading', { name: 'Values' })).toHaveFocus()
  })
})

describe('HDF5 Read Values', () => {
  // A 1,000 × 30,000 float32 matrix stored contiguously: its first block
  // spans 12 MB, so its values wait for Read Values.
  function matrixFile(readValues: H5Structure['readValues']): H5Structure {
    return {
      root: {
        path: '',
        name: 'm.h5',
        kind: 'group',
        attributes: {},
        skippedAttributes: [],
        children: [
          {
            path: 'matrix',
            name: 'matrix',
            kind: 'dataset',
            attributes: {},
            skippedAttributes: [],
            dataset: {
              shape: [1000, 30_000],
              maxShape: [1000, 30_000],
              chunks: null,
              dtype: {
                typeClass: H5T_CLASS.FLOAT,
                size: 4,
                signed: false,
                littleEndian: true,
                vlen: false,
              },
              filters: [],
            },
            children: [],
          },
        ],
      },
      groupCount: 1,
      datasetCount: 1,
      otherCount: 0,
      truncated: false,
      ref: { url: 'https://bucket.test/m.h5' },
      range: { size: 120_000_000, requests: 1, fetchedBytes: 1_000_000 },
      readValues,
      close: () => undefined,
    }
  }

  it('moves focus to "Reading…", then to the values, or to Retry', async () => {
    const reads: {
      resolve: (preview: H5ValuePreview) => void
      reject: (error: Error) => void
    }[] = []
    const structure = matrixFile(
      () =>
        new Promise<H5ValuePreview>((resolve, reject) => {
          reads.push({ resolve, reject })
        }),
    )
    render(
      <H5FileView
        state={{ status: 'ready', target: structure.ref, value: structure }}
        onRetry={() => undefined}
      />,
    )
    fireEvent.click(screen.getByTitle('Show details of matrix'))
    const details = screen.getByRole('region', { name: 'matrix' })
    const readValues = within(details).getByRole('button', { name: 'Read Values' })
    readValues.focus()

    fireEvent.click(readValues)
    expect(within(details).getByRole('status')).toHaveFocus()

    await act(async () => {
      reads[0]?.reject(
        new Error('https://bucket.test/m.h5 could not be read (HTTP 503).'),
      )
      await Promise.resolve()
    })
    const retry = within(details).getByRole('button', { name: 'Retry' })
    expect(retry).toHaveFocus()

    fireEvent.click(retry)
    expect(within(details).getByRole('status')).toHaveFocus()
    await act(async () => {
      reads[1]?.resolve({ shape: [1, 2], values: [1, 2] })
      await Promise.resolve()
    })
    expect(within(details).getByRole('heading', { name: 'Values' })).toHaveFocus()
    expect(within(details).getByRole('table', { name: 'Values' })).toBeInTheDocument()
  })
})
