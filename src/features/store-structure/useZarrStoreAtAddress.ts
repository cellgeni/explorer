import { useEffect, useState } from 'react'
import { isZarrStoreRoot, type ZarrStoreProbeOptions } from '../../zarr/zarrStoreProbe'
import { isH5Url } from './h5StructureModel'
import { isParquetUrl } from './parquetStructureModel'
import { isZarrStoreUrl } from './storeStructureModel'

// How long an address stays the same before its host is asked, so an address
// being typed is asked about once it is whole.
export const ZARR_STORE_PROBE_DELAY_MS = 400

// Files a store's root is never named as: images, tables, archives and pages
// the app reads as files, whose addresses are not asked about.
const FILE_NAME =
  /\.(?:tiff?|qptiff?|svs|ndpi|nd2|czi|lif|xml|png|jpe?g|json|geojson|csv|tsv|txt|mtx|npy|gz|tgz|tar|html?)$/i

export type ZarrStoreProbe = (
  url: string,
  options: ZarrStoreProbeOptions,
) => Promise<boolean>

// Whether a web address whose name does not say it is a Zarr store is one, as
// its host answers (isZarrStoreRoot), so Browse Store is offered for it. Each
// address is asked about once, after ZARR_STORE_PROBE_DELAY_MS unchanged; until
// it is answered, and for an address named as a store or a file, false.
export function useZarrStoreAtAddress(
  value: string,
  probe: ZarrStoreProbe = isZarrStoreRoot,
): boolean {
  const address = probedAddress(value)
  const [answers, setAnswers] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const answered = address === null || answers.has(address)

  useEffect(() => {
    if (address === null || answered) return

    const controller = new AbortController()
    const timer = setTimeout(() => {
      void probe(address, { signal: controller.signal })
        .catch(() => false)
        .then((isStore) => {
          if (controller.signal.aborted) return
          setAnswers((current) => new Map(current).set(address, isStore))
        })
    }, ZARR_STORE_PROBE_DELAY_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [address, answered, probe])

  return address !== null && answers.get(address) === true
}

// The address to ask about, without its hash, or null for one that is not a
// web address or is named as a store or a file.
function probedAddress(value: string): string | null {
  const address = value.trim()

  if (isZarrStoreUrl(address) || isParquetUrl(address) || isH5Url(address)) return null

  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (FILE_NAME.test(url.pathname.replace(/\/+$/, ''))) return null
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}
