import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { S3Settings } from '../../utils/s3Address'
import {
  structureFromFlatNodes,
  type ReadZarrStructureOptions,
  type ZarrStructure,
} from '../../zarr/zarrStructure'
import { StoreStructureDrawer } from './StoreStructureDrawer'
import { formatBytes } from './storeStructureModel'
import { useStoreStructure } from './useStoreStructure'

type Reader = (url: string, options: ReadZarrStructureOptions) => Promise<ZarrStructure>

const xml = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/xml' } })

// A virtual-hosted bucket with a top folder, a run folder and a store in it.
const BUCKET: Readonly<Record<string, string>> = {
  '': '<CommonPrefixes><Prefix>runs/</Prefix></CommonPrefixes><Contents><Key>README.md</Key><Size>2048</Size></Contents>',
  'runs/':
    '<CommonPrefixes><Prefix>runs/sample.zarr/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>runs/xenium/</Prefix></CommonPrefixes><Contents><Key>runs/table.h5ad</Key><Size>3145728</Size></Contents>',
  'runs/xenium/':
    '<Contents><Key>runs/xenium/experiment.xenium</Key><Size>900</Size></Contents>',
}

function bucketFetch(requests: string[] = []): typeof fetch {
  return (async (input: string) => {
    requests.push(input)
    const url = new URL(input)
    const entries =
      url.pathname === '/' && url.searchParams.get('list-type') === '2'
        ? BUCKET[url.searchParams.get('prefix') ?? '']
        : undefined

    return entries === undefined
      ? new Response('Not found', { status: 404 })
      : xml(
          `<ListBucketResult><IsTruncated>false</IsTruncated>${entries}</ListBucketResult>`,
        )
  }) as typeof fetch
}

function Harness({
  address,
  s3,
  fetcher,
  read,
  onLoad,
}: {
  readonly address: string
  readonly s3?: S3Settings
  readonly fetcher: typeof fetch
  readonly read?: Reader
  readonly onLoad?: (address: string, s3?: S3Settings) => void
}) {
  const store = useStoreStructure({ fetcher, ...(read === undefined ? {} : { read }) })

  return (
    <>
      <button
        type="button"
        title="Browse Folder"
        onClick={() => {
          store.browseFolder(address, s3)
        }}
      >
        Browse Folder
      </button>
      <StoreStructureDrawer store={store} {...(onLoad === undefined ? {} : { onLoad })} />
    </>
  )
}

function folderDrawer() {
  return screen.getByRole('dialog', { name: 'Folder listing' })
}

async function entryRow(name: string) {
  const list = await within(folderDrawer()).findByRole('list', {
    name: 'Folder contents',
  })
  const row = within(list)
    .getAllByRole('listitem')
    .find((item) => item.textContent?.includes(name))
  if (row === undefined) throw new Error(`No entry ${name}`)
  return row
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Browse Folder', () => {
  it('lists the folder an address is in, marks its entry, and moves down and up', async () => {
    const requests: string[] = []
    render(
      <Harness
        address="https://bucket.s3.test/runs/table.h5ad"
        fetcher={bucketFetch(requests)}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))

    const selected = await entryRow('table.h5ad')
    expect(selected).toHaveAttribute('aria-current', 'true')
    expect(within(selected).getByText(formatBytes(3_145_728))).toBeInTheDocument()
    const drawer = folderDrawer()
    expect(
      within(drawer).getByText('2 folders, 1 file, from the bucket’s listing.'),
    ).toBeInTheDocument()
    expect(within(drawer).getByText('https://bucket.s3.test/runs/')).toBeInTheDocument()
    const path = within(drawer).getByRole('navigation', { name: 'Folder path' })
    expect(within(path).getByText('runs')).toHaveAttribute('aria-current', 'page')

    fireEvent.click(within(drawer).getByRole('button', { name: 'xenium/' }))
    expect(await entryRow('experiment.xenium')).not.toHaveAttribute('aria-current')

    fireEvent.click(within(drawer).getByRole('button', { name: 'bucket' }))
    expect(await entryRow('README.md')).toBeInTheDocument()
    expect(
      within(drawer).getByText('1 folder, 1 file, from the bucket’s listing.'),
    ).toBeInTheDocument()
    expect(requests).toEqual([
      'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=runs%2F',
      'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=runs%2Fxenium%2F',
      'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=',
    ])
  })

  it('loads an entry by the address the dataset field takes', async () => {
    const onLoad = vi.fn()
    render(
      <Harness
        address="s3://bucket/runs/"
        s3={{ endpoint: 'https://s3.test', style: 'virtual' }}
        fetcher={bucketFetch()}
        onLoad={onLoad}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))

    fireEvent.click(
      within(await entryRow('xenium')).getByRole('button', { name: 'Load' }),
    )
    expect(onLoad).toHaveBeenCalledWith('s3://bucket/runs/xenium/', {
      endpoint: 'https://s3.test',
      style: 'virtual',
    })
  })

  it('browses a store it lists, with a way back to the folder', async () => {
    const read = vi.fn<Reader>(async (url) =>
      structureFromFlatNodes({
        url,
        source: 'consolidated',
        zarrFormat: 2,
        listing: null,
        truncated: false,
        flat: [{ path: '', kind: 'group' }],
      }),
    )
    render(
      <Harness
        address="https://bucket.s3.test/runs/"
        fetcher={bucketFetch()}
        read={read}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))

    const row = await entryRow('sample.zarr')
    // Only stores and files the drawer reads offer Browse.
    expect(
      within(await entryRow('xenium')).queryByRole('button', { name: 'Browse' }),
    ).toBeNull()
    const browse = within(row).getByRole('button', { name: 'Browse' })
    browse.focus()
    fireEvent.click(browse)

    const storeDrawer = screen.getByRole('dialog', { name: 'Store structure' })
    expect(read).toHaveBeenCalledWith(
      'https://bucket.s3.test/runs/sample.zarr/',
      expect.anything(),
    )
    await within(storeDrawer).findByText('Contents')
    const back = within(storeDrawer).getByRole('button', { name: 'Back to Folder' })
    back.focus()
    fireEvent.click(back)

    expect(folderDrawer()).toBeVisible()
    // Back where it was in the folder.
    expect(
      within(await entryRow('sample.zarr')).getByRole('button', { name: 'Browse' }),
    ).toHaveFocus()
  })

  it('browses a listed folder its host says is a Zarr store, whatever its name', async () => {
    // Every row observed is in view at once.
    class InViewObserver {
      constructor(readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        queueMicrotask(() => {
          this.callback(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          )
        })
      }
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', InViewObserver)
    const requests: string[] = []
    const fetcher = (async (input: string) => {
      requests.push(input)
      if (input === 'https://bucket.s3.test/runs/mouse.sdata/.zgroup') {
        return new Response('{"zarr_format": 2}')
      }
      return input.includes('list-type=2')
        ? xml(
            '<ListBucketResult><IsTruncated>false</IsTruncated><CommonPrefixes><Prefix>runs/mouse.sdata/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>runs/sample.zarr/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>runs/xenium/</Prefix></CommonPrefixes></ListBucketResult>',
          )
        : new Response('Not found', { status: 404 })
    }) as typeof fetch
    const read = vi.fn<Reader>(async (url) =>
      structureFromFlatNodes({
        url,
        source: 'consolidated',
        zarrFormat: 2,
        listing: null,
        truncated: false,
        flat: [{ path: '', kind: 'group' }],
      }),
    )
    render(
      <Harness address="https://bucket.s3.test/runs/" fetcher={fetcher} read={read} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))

    const browse = await within(await entryRow('mouse.sdata')).findByRole('button', {
      name: 'Browse',
    })
    await vi.waitFor(() => {
      expect(requests).toContain('https://bucket.s3.test/runs/xenium/.zgroup')
    })
    expect(
      within(await entryRow('xenium')).queryByRole('button', { name: 'Browse' }),
    ).toBeNull()
    // A store named as one is not asked about.
    expect(requests.filter((url) => url.includes('sample.zarr'))).toEqual([])

    fireEvent.click(browse)
    expect(read).toHaveBeenCalledWith(
      'https://bucket.s3.test/runs/mouse.sdata/',
      expect.anything(),
    )
  })

  it('says when the bucket refuses to list', async () => {
    const fetcher = (async () =>
      xml(
        '<Error><Code>AccessDenied</Code><BucketName>webatlasdata1</BucketName></Error>',
        403,
      )) as unknown as typeof fetch
    render(
      <Harness
        address="https://webatlasdata1.cog.test/SE_ISS/mouse.sdata/"
        fetcher={fetcher}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))

    expect(
      await within(folderDrawer()).findByText('This bucket does not allow listing'),
    ).toBeInTheDocument()
    expect(
      within(folderDrawer()).getByText(
        /webatlasdata1 is an S3 bucket, but it refused to list/,
      ),
    ).toBeInTheDocument()
  })

  it('says when the host lists nothing', async () => {
    const fetcher = (async () =>
      new Response('<!doctype html><title>Home</title>', {
        headers: { 'Content-Type': 'text/html' },
      })) as unknown as typeof fetch
    render(<Harness address="https://example.test/data/file.h5ad" fetcher={fetcher} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))

    expect(
      await within(folderDrawer()).findByText('This host offers no folder listing'),
    ).toBeInTheDocument()
  })

  it('filters a long folder and shows it a page at a time', async () => {
    const files = Array.from(
      { length: 1_200 },
      (_, index) =>
        `<Contents><Key>part-${String(index).padStart(4, '0')}.parquet</Key><Size>10</Size></Contents>`,
    ).join('')
    const fetcher = (async () =>
      xml(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${files}</ListBucketResult>`,
      )) as unknown as typeof fetch
    render(<Harness address="https://bucket.s3.test/" fetcher={fetcher} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))

    const list = await within(folderDrawer()).findByRole('list', {
      name: 'Folder contents',
    })
    expect(within(list).getAllByRole('listitem')).toHaveLength(500)
    fireEvent.click(screen.getByRole('button', { name: 'Show More (700 entries left)' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(1_000)

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter by name' }), {
      target: { value: 'part-119' },
    })
    expect(within(list).getAllByRole('listitem')).toHaveLength(10)
    expect(screen.queryByRole('button', { name: /Show More/ })).toBeNull()
  })
})
