import { useCallback, useEffect, useRef, useState } from 'react'
import {
  canListStoreFiles,
  withListedFolder,
  type StoreFolderListing,
} from '../../zarr/zarrStoreFiles'
import type { ZarrStructure } from '../../zarr/zarrStructure'

// Reads a folder of the store for its files; null when the host offers no
// listing (or none of this folder).
export type ListStoreFolder = (
  structure: ZarrStructure,
  path: string,
  signal: AbortSignal,
) => Promise<StoreFolderListing | null>

export type FolderListingStatus = 'listing' | 'unavailable'

interface ListingState {
  // The structure the listings below belong to.
  readonly base: ZarrStructure
  // `base` with the listings read so far merged in.
  readonly structure: ZarrStructure
  readonly status: ReadonlyMap<string, FolderListingStatus>
}

export interface StoreFolderListings {
  readonly structure: ZarrStructure
  // Lists a group or folder's files the first time it is asked for. A host
  // found to offer no listing is not asked again.
  readonly request: (path: string) => void
  // Where a folder's listing stands: undefined before it is asked for, and
  // once it is read (its node says so).
  readonly status: (path: string) => FolderListingStatus | undefined
}

// What has been asked of the host for one structure.
interface ListingSession {
  readonly base: ZarrStructure
  readonly controller: AbortController
  // Paths asked for, so each is read once.
  readonly asked: Set<string>
  // Whether any folder has been listed: the first listing settles the kind,
  // and a host that gave none for the first folder gives none for the rest.
  listed: boolean
  hostLists: boolean
}

// A consolidated store's files, listed as its folders are selected or opened.
export function useStoreFolderListing(
  base: ZarrStructure,
  list: ListStoreFolder,
): StoreFolderListings {
  const [state, setState] = useState<ListingState>(() => initialState(base))
  const current = state.base === base ? state : initialState(base)
  const sessionRef = useRef<ListingSession | null>(null)

  useEffect(() => {
    return () => {
      sessionRef.current?.controller.abort()
    }
  }, [])

  const request = useCallback(
    (path: string) => {
      if (!canListStoreFiles(base)) return

      if (sessionRef.current?.base !== base) {
        sessionRef.current?.controller.abort()
        sessionRef.current = {
          base,
          controller: new AbortController(),
          asked: new Set(),
          listed: false,
          hostLists: true,
        }
      }

      const session = sessionRef.current
      if (session.asked.has(path)) return
      session.asked.add(path)

      const update = (change: (from: ListingState) => ListingState) => {
        setState((previous) =>
          change(previous.base === base ? previous : initialState(base)),
        )
      }
      const mark = (status: FolderListingStatus) => {
        update((from) => ({ ...from, status: new Map(from.status).set(path, status) }))
      }

      if (!session.hostLists) {
        mark('unavailable')
        return
      }

      mark('listing')
      list(base, path, session.controller.signal).then(
        (listing) => {
          if (session.controller.signal.aborted) return

          if (listing === null) {
            session.hostLists = session.listed
            mark('unavailable')
            return
          }

          session.listed = true
          update((from) => {
            const status = new Map(from.status)
            status.delete(path)
            return {
              base,
              structure: withListedFolder(from.structure, path, listing),
              status,
            }
          })
        },
        () => {
          if (!session.controller.signal.aborted) mark('unavailable')
        },
      )
    },
    [base, list],
  )

  const status = useCallback((path: string) => current.status.get(path), [current])

  return { structure: current.structure, request, status }
}

function initialState(base: ZarrStructure): ListingState {
  return { base, structure: base, status: new Map() }
}
