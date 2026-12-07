import { describe, expect, it, vi } from 'vitest'
import { isZarrStoreRoot } from './zarrStoreProbe'

const ROOT = 'https://bucket.test/SE_ISS/mouse.sdata'

// A host holding `files` at their addresses; any other path is refused with
// a 403, as Sanger's buckets refuse missing keys.
function host(files: Readonly<Record<string, string>>) {
  return vi.fn<typeof fetch>((input) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const body = files[url]

    return Promise.resolve(
      body === undefined
        ? new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })
        : new Response(body, { status: 200 }),
    )
  })
}

describe('isZarrStoreRoot', () => {
  it('finds a v2 store by its root .zgroup, whatever the folder is named', async () => {
    const fetcher = host({ [`${ROOT}/.zgroup`]: '{\n    "zarr_format": 2\n}' })

    await expect(isZarrStoreRoot(`${ROOT}/#view=1`, { fetcher })).resolves.toBe(true)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `${ROOT}/zarr.json`,
      `${ROOT}/.zgroup`,
    ])
  })

  it('finds a v3 store by its root zarr.json', async () => {
    const fetcher = host({
      [`${ROOT}/zarr.json`]: '{"zarr_format":3,"node_type":"group","attributes":{}}',
    })

    await expect(isZarrStoreRoot(ROOT, { fetcher })).resolves.toBe(true)
  })

  it('finds no store where the files are refused, are pages, or name another format', async () => {
    await expect(isZarrStoreRoot(ROOT, { fetcher: host({}) })).resolves.toBe(false)

    const page = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('<!doctype html><title>App</title>', { status: 200 })),
    )
    await expect(isZarrStoreRoot(ROOT, { fetcher: page })).resolves.toBe(false)

    const swapped = host({
      [`${ROOT}/zarr.json`]: '{"zarr_format":2}',
      [`${ROOT}/.zgroup`]: '{"zarr_format":3}',
    })
    await expect(isZarrStoreRoot(ROOT, { fetcher: swapped })).resolves.toBe(false)
  })

  it('finds no store on a host that cannot be reached', async () => {
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError('Failed to fetch')),
    )

    await expect(isZarrStoreRoot(ROOT, { fetcher })).resolves.toBe(false)
  })

  it('passes the signal to each read', async () => {
    const fetcher = host({})
    const controller = new AbortController()

    await isZarrStoreRoot(ROOT, { fetcher, signal: controller.signal })

    for (const [, init] of fetcher.mock.calls) {
      expect(init?.signal).toBe(controller.signal)
    }
  })
})
