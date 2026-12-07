import { useMemo, useState } from 'react'
import { createAsyncLimiter } from '../../utils/asyncLimiter'

// Folders asked about at once: each is two reads (isZarrStoreRoot), so four
// of the browser's six connections to the host, leaving room for the user's
// own clicks.
export const FOLDER_STORE_CHECKS_AT_ONCE = 2

// Whether a folder is a Zarr store, asked of its host.
export type ZarrStoreCheck = (url: string) => Promise<boolean>

export interface FolderStoreChecks {
  // The folders found to be stores, by address.
  readonly stores: ReadonlySet<string>
  // A folder's row came into view or left it. A folder is asked about once,
  // when its turn comes while its row is in view; one that has left the view
  // by then is asked about when it is seen again.
  readonly setVisible: (url: string, visible: boolean) => void
}

// Browse for the listed folders that are Zarr stores their names do not show,
// such as a SpatialData `.sdata` folder, asked of the host as their rows come
// into view. Answers are kept while the folder view is open, so listing a
// folder again asks nothing.
export function useFolderStoreChecks(check: ZarrStoreCheck): FolderStoreChecks {
  const [stores, setStores] = useState<ReadonlySet<string>>(() => new Set())
  const setVisible = useMemo(
    () =>
      folderStoreChecker(check, (url) => {
        setStores((current) => new Set(current).add(url))
      }),
    [check],
  )

  return { stores, setVisible }
}

function folderStoreChecker(
  check: ZarrStoreCheck,
  onStore: (url: string) => void,
): FolderStoreChecks['setVisible'] {
  const limit = createAsyncLimiter(FOLDER_STORE_CHECKS_AT_ONCE)
  const asked = new Set<string>()
  // Rows in view. A check under way is not stopped when its row leaves: there
  // are at most FOLDER_STORE_CHECKS_AT_ONCE.
  const visible = new Set<string>()

  return (url, isVisible) => {
    if (!isVisible) {
      visible.delete(url)
      return
    }

    visible.add(url)
    if (asked.has(url)) return
    asked.add(url)

    void limit(async () => {
      if (!visible.has(url)) {
        asked.delete(url)
        return
      }

      if (await check(url).catch(() => false)) onStore(url)
    })
  }
}
