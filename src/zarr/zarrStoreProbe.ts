import { datasetFetch } from '../data/datasetFetch'

// Root metadata that makes a folder a Zarr store: a v3 `zarr.json` or a v2
// `.zgroup`, each with the format it names.
const ROOT_METADATA = [
  { file: 'zarr.json', format: 3 },
  { file: '.zgroup', format: 2 },
] as const

export interface ZarrStoreProbeOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
}

// Whether an address is the root of a Zarr store, asked of its host: Browse
// Store is offered by name for a `.zarr` address, and a store named
// otherwise, such as a SpatialData `.sdata` folder, is known only by its root
// metadata. Each file is read for its `zarr_format`, so a host that answers
// every path with a page is not taken for a store. A host that cannot be
// reached, or refuses the files, has no store there.
export async function isZarrStoreRoot(
  url: string,
  { fetcher = datasetFetch, signal }: ZarrStoreProbeOptions = {},
): Promise<boolean> {
  const root = new URL(url)
  root.hash = ''
  root.pathname = root.pathname.replace(/\/+$/, '')

  const answers = await Promise.all(
    ROOT_METADATA.map(async ({ file, format }) => {
      const metadataUrl = new URL(root)
      metadataUrl.pathname = `${root.pathname}/${file}`

      try {
        const response = await fetcher(
          metadataUrl.href,
          signal === undefined ? {} : { signal },
        )

        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined)
          return false
        }

        const metadata: unknown = await response.json()
        return (
          typeof metadata === 'object' &&
          metadata !== null &&
          (metadata as { readonly zarr_format?: unknown }).zarr_format === format
        )
      } catch {
        return false
      }
    }),
  )

  return answers.some(Boolean)
}
