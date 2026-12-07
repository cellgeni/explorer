import { useCallback, useEffect, useRef, useState } from 'react'
import {
  readH5Structure,
  type H5FileRef,
  type H5Structure,
  type ReadH5StructureOptions,
} from '../../data/h5Structure'
import {
  readParquetRows,
  type ParquetRowPreview,
  type ReadParquetRowsOptions,
} from '../../data/parquetRows'
import {
  readParquetStructure,
  type ParquetFileRef,
  type ParquetStructure,
  type ReadParquetStructureOptions,
} from '../../data/parquetStructure'
import {
  listStoreFolder,
  type ListStoreFolderOptions,
  type StoreFolderListing,
} from '../../zarr/zarrStoreFiles'
import {
  readZarrStructure,
  type ReadZarrStructureOptions,
  type ZarrStructure,
  type ZarrStructureNode,
} from '../../zarr/zarrStructure'
import {
  readZarrValues,
  type ReadZarrValuesOptions,
  type ZarrValuePreview,
} from '../../zarr/zarrValuePreview'
import {
  listStorageFolder,
  openStorageFolder,
  type OpenStorageFolderOptions,
  type StorageFolder,
  type StorageListing,
  type StorageListingOptions,
  type StorageSource,
} from '../../data/storageListing'
import type { S3Settings } from '../../utils/s3Address'
import { isZarrStoreRoot } from '../../zarr/zarrStoreProbe'
import {
  createStructuredLoadError,
  type LoadErrorSource,
  type StructuredLoadError,
} from '../errors/loadErrorModel'
import { isH5Url, sameH5File } from './h5StructureModel'
import { isParquetUrl, sameParquetFile } from './parquetStructureModel'
import type { ParquetRowsReader } from './useParquetRows'
import type { ListStoreFolder } from './useStoreFolderListing'

export type StructureReadState<Target, Value> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly target: Target; readonly progress: number }
  | { readonly status: 'ready'; readonly target: Target; readonly value: Value }
  | {
      readonly status: 'error'
      readonly target: Target
      readonly error: StructuredLoadError
    }

// A Zarr store by address; progress counts the nodes read.
export type StoreStructureState = StructureReadState<string, ZarrStructure>
// A Parquet file or table of parts; progress counts the parts whose footers
// are read.
export type ParquetFileState = StructureReadState<ParquetFileRef, ParquetStructure>
// An HDF5 file by address, zip entry or picked File; progress counts the
// objects read.
export type H5FileState = StructureReadState<H5FileRef, H5Structure>
// A folder by the address in the dataset field, or by its path in a source
// that has listed one.
export type StorageFolderTarget =
  | { readonly address: string; readonly s3?: S3Settings }
  | { readonly source: StorageSource; readonly path: string }
export type StorageFolderState = StructureReadState<StorageFolderTarget, StorageListing>

export type StructureView = 'store' | 'file' | 'h5' | 'folder'

// Reads the first values of an array in a store that has been read.
export type ReadZarrValues = (
  structure: ZarrStructure,
  node: ZarrStructureNode,
  signal: AbortSignal,
) => Promise<ZarrValuePreview>

// The structure drawer: Browse Store or Browse File opens it on an address,
// Browse File in the store's tree opens a Parquet or HDF5 file the store
// holds, and a picked local HDF5 file opens it too. Browse Folder opens it on
// the folder an address is in, from which a store or file opens in turn. It
// keeps what it read while closed, so reopening it on the same address shows
// the same tree; an HDF5 file's worker stays open for its values until
// another file replaces it.
export interface StoreStructureStore {
  readonly store: StoreStructureState
  readonly file: ParquetFileState
  readonly h5: H5FileState
  readonly folder: StorageFolderState
  // What the drawer shows.
  readonly view: StructureView
  // The view Back returns to from each view, as it was last opened: the
  // store's tree a file was opened from, or the folder a store or file was
  // opened from. A view opened by address has none.
  readonly backTo: Readonly<Partial<Record<StructureView, StructureView>>>
  readonly open: boolean
  // Opens the drawer on a Zarr store, a Parquet file or an HDF5 file, and
  // reads it unless the drawer holds it already.
  readonly browse: (url: string) => void
  // Opens the drawer on the folder an address names or is in, with the
  // endpoint settings of an S3 address, and lists it unless the drawer holds
  // that listing already.
  readonly browseFolder: (address: string, s3?: S3Settings) => void
  // Lists another folder of the listed source.
  readonly openFolder: (source: StorageSource, path: string) => void
  // Opens a store or file listed in the folder, with a way back to it.
  readonly browseFromFolder: (url: string) => void
  // Whether a listed folder is a Zarr store, by its root metadata.
  readonly isZarrStore: (url: string) => Promise<boolean>
  // Opens a Parquet file from the store's tree.
  readonly browseFile: (file: ParquetFileRef) => void
  // Opens an HDF5 file from the store's tree, in a zip or a listed folder.
  readonly browseH5File: (file: H5FileRef) => void
  // Opens an HDF5 file picked from disk. It is read in place, not uploaded.
  readonly browseLocalFile: (file: File) => void
  readonly back: () => void
  // Reads rows of a file that has been read: the first page of its first
  // columns unless the request says otherwise.
  readonly readRows: ParquetRowsReader
  readonly readValues: ReadZarrValues
  // Lists a folder of a consolidated store for the files its metadata leaves
  // out.
  readonly listFolder: ListStoreFolder
  // Closes the drawer; a read under way stops.
  readonly close: () => void
  readonly retry: () => void
}

interface UseStoreStructureOptions {
  readonly read?: (
    url: string,
    options: ReadZarrStructureOptions,
  ) => Promise<ZarrStructure>
  readonly readParquet?: (
    file: ParquetFileRef,
    options: ReadParquetStructureOptions,
  ) => Promise<ParquetStructure>
  readonly readParquetRows?: (
    structure: ParquetStructure,
    options: ReadParquetRowsOptions,
  ) => Promise<ParquetRowPreview>
  readonly readZarrValues?: (
    structure: ZarrStructure,
    node: ZarrStructureNode,
    options: ReadZarrValuesOptions,
  ) => Promise<ZarrValuePreview>
  readonly readH5?: (
    file: H5FileRef,
    options: ReadH5StructureOptions,
  ) => Promise<H5Structure>
  readonly listFolder?: (
    structure: ZarrStructure,
    path: string,
    options: ListStoreFolderOptions,
  ) => Promise<StoreFolderListing | null>
  readonly openStorage?: (
    address: string,
    options: OpenStorageFolderOptions,
  ) => Promise<StorageListing>
  readonly listStorage?: (
    source: StorageSource,
    path: string,
    options: StorageListingOptions,
  ) => Promise<StorageFolder>
  readonly fetcher?: typeof fetch
}

export function useStoreStructure({
  read = readZarrStructure,
  readParquet = readParquetStructure,
  readParquetRows: readRowsOf = readParquetRows,
  readZarrValues: readValuesOf = readZarrValues,
  readH5 = readH5Structure,
  listFolder: listFolderOf = listStoreFolder,
  openStorage = openStorageFolder,
  listStorage = listStorageFolder,
  fetcher,
}: UseStoreStructureOptions = {}): StoreStructureStore {
  const [open, setOpen] = useState(false)
  const [{ view, backTo }, setShown] = useState<{
    readonly view: StructureView
    readonly backTo: Readonly<Partial<Record<StructureView, StructureView>>>
  }>({ view: 'store', backTo: {} })
  // Shows `next`, which Back leaves for `from` (or nothing). Where Back goes
  // from a view stays once it is left, so its Back button stays in the hidden
  // view, and keeps focus until the view it returns to takes it.
  const showView = useCallback((next: StructureView, from?: StructureView) => {
    setShown((shown) => {
      const backTo = { ...shown.backTo }
      if (from === undefined) delete backTo[next]
      else backTo[next] = from
      return { view: next, backTo }
    })
  }, [])
  const readStore = useCallback(
    (url: string, signal: AbortSignal, onProgress: (count: number) => void) =>
      read(url, { signal, onProgress, ...(fetcher === undefined ? {} : { fetcher }) }),
    [fetcher, read],
  )
  const readFile = useCallback(
    (file: ParquetFileRef, signal: AbortSignal, onProgress: (count: number) => void) =>
      readParquet(file, {
        signal,
        onProgress,
        ...(fetcher === undefined ? {} : { fetcher }),
      }),
    [fetcher, readParquet],
  )
  const readRows = useCallback<ParquetRowsReader>(
    (structure, signal, request = {}) =>
      readRowsOf(structure, {
        signal,
        ...request,
        ...(fetcher === undefined ? {} : { fetcher }),
      }),
    [fetcher, readRowsOf],
  )
  const readValues = useCallback<ReadZarrValues>(
    (structure, node, signal) =>
      readValuesOf(structure, node, {
        signal,
        ...(fetcher === undefined ? {} : { fetcher }),
      }),
    [fetcher, readValuesOf],
  )
  const listFolder = useCallback<ListStoreFolder>(
    (structure, path, signal) =>
      listFolderOf(structure, path, {
        signal,
        ...(fetcher === undefined ? {} : { fetcher }),
      }),
    [fetcher, listFolderOf],
  )
  // The worker reads the file itself, so `fetcher` applies only to the zip
  // directory a zipped file is looked up in.
  const readH5File = useCallback(
    (file: H5FileRef, signal: AbortSignal, onProgress: (count: number) => void) =>
      readH5(file, {
        signal,
        onProgress,
        ...(fetcher === undefined ? {} : { fetcher }),
      }),
    [fetcher, readH5],
  )
  const readFolder = useCallback(
    async (target: StorageFolderTarget, signal: AbortSignal): Promise<StorageListing> => {
      const options = { signal, ...(fetcher === undefined ? {} : { fetcher }) }

      if ('address' in target) {
        return openStorage(target.address, {
          ...options,
          ...(target.s3 === undefined ? {} : { s3: target.s3 }),
        })
      }

      return {
        status: 'listed',
        folder: await listStorage(target.source, target.path, options),
      }
    },
    [fetcher, listStorage, openStorage],
  )
  const store = useStructureRead(readStore, sameStore)
  const file = useStructureRead(readFile, sameParquetFile)
  const h5 = useStructureRead(readH5File, sameH5File)
  const folder = useStructureRead(readFolder, sameFolder, 'Folder listing')
  const { ensure: ensureStore, retry: retryStore, stop: stopStore } = store
  const { ensure: ensureFile, retry: retryFile, stop: stopFile } = file
  const { ensure: ensureH5, retry: retryH5, stop: stopH5 } = h5
  const { ensure: ensureFolder, retry: retryFolder, stop: stopFolder } = folder
  useCloseReplaced(h5.state)

  // Opens the store or file at `url` in the view that reads it.
  const show = useCallback(
    (url: string): StructureView => {
      setOpen(true)

      if (isParquetUrl(url)) {
        ensureFile({ url })
        return 'file'
      }

      if (isH5Url(url)) {
        ensureH5({ url })
        return 'h5'
      }

      ensureStore(url)
      return 'store'
    },
    [ensureFile, ensureH5, ensureStore],
  )

  const browse = useCallback(
    (url: string) => {
      showView(show(url))
    },
    [show, showView],
  )

  const browseFolder = useCallback(
    (address: string, s3?: S3Settings) => {
      setOpen(true)
      showView('folder')
      ensureFolder(s3 === undefined ? { address } : { address, s3 })
    },
    [ensureFolder, showView],
  )

  const openFolder = useCallback(
    (source: StorageSource, path: string) => {
      ensureFolder({ source, path })
    },
    [ensureFolder],
  )

  const browseFromFolder = useCallback(
    (url: string) => {
      showView(show(url), 'folder')
    },
    [show, showView],
  )

  const browseFile = useCallback(
    (target: ParquetFileRef) => {
      setOpen(true)
      showView('file', 'store')
      ensureFile(target)
    },
    [ensureFile, showView],
  )

  const browseH5File = useCallback(
    (target: H5FileRef) => {
      setOpen(true)
      showView('h5', 'store')
      ensureH5(target)
    },
    [ensureH5, showView],
  )

  const isZarrStore = useCallback(
    (url: string) => isZarrStoreRoot(url, fetcher === undefined ? {} : { fetcher }),
    [fetcher],
  )

  const browseLocalFile = useCallback(
    (file: File) => {
      setOpen(true)
      showView('h5')
      ensureH5({ file })
    },
    [ensureH5, showView],
  )

  const back = useCallback(() => {
    setShown((shown) => {
      const to = shown.backTo[shown.view]
      return to === undefined ? shown : { ...shown, view: to }
    })
  }, [])

  const close = useCallback(() => {
    setOpen(false)
    stopStore()
    stopFile()
    stopH5()
    stopFolder()
  }, [stopFile, stopFolder, stopH5, stopStore])

  const retry = useCallback(() => {
    if (view === 'file') retryFile()
    else if (view === 'h5') retryH5()
    else if (view === 'folder') retryFolder()
    else retryStore()
  }, [retryFile, retryFolder, retryH5, retryStore, view])

  return {
    store: store.state,
    file: file.state,
    h5: h5.state,
    folder: folder.state,
    view,
    backTo,
    open,
    browse,
    browseFolder,
    openFolder,
    browseFromFolder,
    isZarrStore,
    browseFile,
    browseH5File,
    browseLocalFile,
    back,
    readRows,
    readValues,
    listFolder,
    close,
    retry,
  }
}

function sameStore(a: string, b: string): boolean {
  return a === b
}

function sameFolder(a: StorageFolderTarget, b: StorageFolderTarget): boolean {
  if ('address' in a || 'address' in b) {
    return (
      'address' in a &&
      'address' in b &&
      a.address === b.address &&
      JSON.stringify(a.s3 ?? {}) === JSON.stringify(b.s3 ?? {})
    )
  }

  return a.source === b.source && a.path === b.path
}

// Closes an HDF5 file's worker once the drawer no longer holds its structure:
// another file or a retry replaced it, or the drawer went away.
function useCloseReplaced(state: H5FileState): void {
  const heldRef = useRef<H5Structure | null>(null)
  const current = state.status === 'ready' ? state.value : null

  useEffect(() => {
    const held = heldRef.current
    if (held !== null && held !== current) held.close()
    heldRef.current = current
  }, [current])

  useEffect(() => {
    return () => {
      heldRef.current?.close()
      heldRef.current = null
    }
  }, [])
}

// Progress is shown at most this often, so a walk of thousands of nodes does
// not re-render for each.
const PROGRESS_INTERVAL_MS = 100

interface StructureRead<Target, Value> {
  readonly state: StructureReadState<Target, Value>
  // Reads `target`, stopping any read under way, unless it is being read or
  // has been read already.
  readonly ensure: (target: Target) => void
  // Stops a read under way, forgetting it.
  readonly stop: () => void
  // Reads the last target again.
  readonly retry: () => void
}

function useStructureRead<Target, Value>(
  read: (
    target: Target,
    signal: AbortSignal,
    onProgress: (count: number) => void,
  ) => Promise<Value>,
  same: (a: Target, b: Target) => boolean,
  errorSource: LoadErrorSource = 'Store structure',
): StructureRead<Target, Value> {
  const [state, setState] = useState<StructureReadState<Target, Value>>({
    status: 'idle',
  })
  const stateRef = useRef(state)
  const controllerRef = useRef<AbortController | null>(null)

  const update = useCallback((next: StructureReadState<Target, Value>) => {
    stateRef.current = next
    setState(next)
  }, [])

  useEffect(() => {
    return () => {
      controllerRef.current?.abort()
    }
  }, [])

  const start = useCallback(
    (target: Target) => {
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      update({ status: 'loading', target, progress: 0 })
      let shownAt = 0

      read(target, controller.signal, (progress) => {
        const now = performance.now()
        if (controller.signal.aborted || now - shownAt < PROGRESS_INTERVAL_MS) return
        shownAt = now
        update({ status: 'loading', target, progress })
      }).then(
        (value) => {
          if (controller.signal.aborted) return
          update({ status: 'ready', target, value })
        },
        (error: unknown) => {
          if (controller.signal.aborted) return
          update({
            status: 'error',
            target,
            error: createStructuredLoadError(errorSource, error),
          })
        },
      )
    },
    [errorSource, read, update],
  )

  const ensure = useCallback(
    (target: Target) => {
      const current = stateRef.current
      const held =
        (current.status === 'loading' || current.status === 'ready') &&
        same(current.target, target)
      if (!held) start(target)
    },
    [same, start],
  )

  const stop = useCallback(() => {
    if (stateRef.current.status === 'loading') {
      controllerRef.current?.abort()
      update({ status: 'idle' })
    }
  }, [update])

  const retry = useCallback(() => {
    const current = stateRef.current
    if (current.status !== 'idle') start(current.target)
  }, [start])

  return { state, ensure, stop, retry }
}
