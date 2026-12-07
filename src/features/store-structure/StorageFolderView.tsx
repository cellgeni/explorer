import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '../../components/ui'
import {
  storageAddress,
  storageRootLabel,
  storageUrl,
  type StorageFolder,
  type StorageSource,
} from '../../data/storageListing'
import type { S3Settings } from '../../utils/s3Address'
import { isH5Url } from './h5StructureModel'
import { isParquetUrl } from './parquetStructureModel'
import { formatBytes, formatCount, isZarrStoreUrl } from './storeStructureModel'
import {
  useFolderStoreChecks,
  type FolderStoreChecks,
  type ZarrStoreCheck,
} from './folderStoreChecks'
import { StructureAddress } from './StructureBrowser'
import type { StorageFolderState, StorageFolderTarget } from './useStoreStructure'

// Rows shown at first, and added by Show More.
const ENTRY_PAGE = 500
// A filter field shows for folders with more entries than this.
const FILTER_FROM = 20

// Browse Folder's view: the folder an address names or is in, as its host
// lists it, with the way up to the bucket's root, into its folders, and to
// load or browse what it holds. When the host lists nothing, it says whether
// the host is a bucket that refuses to list or offers no listing at all.
export function StorageFolderView({
  state,
  onOpenFolder,
  onBrowse,
  isZarrStore,
  onLoad,
  onRetry,
}: {
  readonly state: StorageFolderState
  readonly onOpenFolder: (source: StorageSource, path: string) => void
  // Opens a store or file in the drawer by its HTTPS address.
  readonly onBrowse: (url: string) => void
  // Whether a listed folder whose name does not say so is a Zarr store.
  readonly isZarrStore: ZarrStoreCheck
  // Loads an entry as a dataset, by the address the dataset field takes.
  readonly onLoad?: (address: string, s3?: S3Settings) => void
  readonly onRetry: () => void
}) {
  const storeChecks = useFolderStoreChecks(isZarrStore)

  switch (state.status) {
    case 'idle':
      return <p className="shell-drawer-empty">No folder is open.</p>
    case 'loading':
      return (
        <div className="store-structure-status">
          <StructureAddress url={targetAddress(state.target)} />
          <p role="status">Listing the folder…</p>
        </div>
      )
    case 'error':
      return (
        <div className="store-structure-status">
          <StructureAddress url={targetAddress(state.target)} />
          <div className="store-structure-error" role="alert">
            <strong>{state.error.title}</strong>
            <p>{state.error.message}</p>
            <p>{state.error.action}</p>
            <Button title="List the folder again" onClick={onRetry}>
              Retry
            </Button>
          </div>
        </div>
      )
    case 'ready': {
      const listing = state.value

      if (listing.status === 'listed') {
        return (
          <FolderListing
            key={`${listing.folder.source.root}\n${listing.folder.path}`}
            folder={listing.folder}
            selected={listing.selected}
            storeChecks={storeChecks}
            onOpenFolder={onOpenFolder}
            onBrowse={onBrowse}
            onLoad={onLoad}
          />
        )
      }

      return (
        <div className="store-structure-status">
          <StructureAddress url={targetAddress(state.target)} />
          <div className="store-structure-note storage-unlisted" role="status">
            {listing.status === 'denied' ? (
              <>
                <strong>This bucket does not allow listing</strong>
                <p>
                  {listing.bucket === null
                    ? 'The host is an S3 bucket'
                    : `${listing.bucket} is an S3 bucket`}
                  , but it refused to list its files. Its policy lets anyone read a file
                  by its address without showing which files there are.
                </p>
                <p>
                  Files in it still load by address. To browse it, its owner can allow
                  public listing (s3:ListBucket); a private bucket lists with credentials
                  that allow it.
                </p>
              </>
            ) : (
              <>
                <strong>This host offers no folder listing</strong>
                <p>
                  It answered neither as an S3 bucket that lists its files nor with an
                  index page the browser could read.
                </p>
                <p>Files on it still load by address.</p>
              </>
            )}
            <Button title="List the folder again" onClick={onRetry}>
              Retry
            </Button>
          </div>
        </div>
      )
    }
  }
}

function FolderListing({
  folder,
  selected,
  storeChecks,
  onOpenFolder,
  onBrowse,
  onLoad,
}: {
  readonly folder: StorageFolder
  readonly selected: string | undefined
  readonly storeChecks: FolderStoreChecks
  readonly onOpenFolder: (source: StorageSource, path: string) => void
  readonly onBrowse: (url: string) => void
  readonly onLoad: ((address: string, s3?: S3Settings) => void) | undefined
}) {
  const { source, path, entries } = folder
  const filterId = useId()
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(ENTRY_PAGE)
  const selectedRef = useRef<HTMLLIElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const { stores, setVisible } = storeChecks
  const needle = query.trim().toLowerCase()
  const matching =
    needle === ''
      ? entries
      : entries.filter((entry) => entry.name.toLowerCase().includes(needle))
  const folderCount = entries.filter((entry) => entry.name.endsWith('/')).length
  const segments = path === '' ? [] : path.slice(0, -1).split('/')
  const s3 = source.kind === 'S3 listing' ? source.s3 : undefined

  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])

  // The folders shown that may be stores are asked about as they come into
  // view (useFolderStoreChecks): rows change with the filter and Show More.
  useEffect(() => {
    const list = listRef.current
    if (list === null || typeof IntersectionObserver === 'undefined') return

    const rows = [...list.querySelectorAll<HTMLElement>('[data-store-check]')]
    const urlOf = (row: Element) => (row as HTMLElement).dataset.storeCheck ?? ''
    const observer = new IntersectionObserver((records) => {
      for (const record of records) {
        setVisible(urlOf(record.target), record.isIntersecting)
      }
    })

    for (const row of rows) observer.observe(row)

    return () => {
      observer.disconnect()
      for (const row of rows) setVisible(urlOf(row), false)
    }
  }, [entries, needle, setVisible, shown])

  return (
    <div className="storage-folder">
      <div className="store-structure-header">
        <nav aria-label="Folder path">
          <ol className="storage-crumbs">
            <li>
              {segments.length === 0 ? (
                <span aria-current="page">{storageRootLabel(source)}</span>
              ) : (
                <button
                  type="button"
                  className="storage-crumb"
                  title="List the top folder"
                  onClick={() => {
                    onOpenFolder(source, '')
                  }}
                >
                  {storageRootLabel(source)}
                </button>
              )}
            </li>
            {segments.map((segment, index) => {
              const segmentPath = `${segments.slice(0, index + 1).join('/')}/`
              return (
                <li key={segmentPath}>
                  {index === segments.length - 1 ? (
                    <span aria-current="page">{segment}</span>
                  ) : (
                    <button
                      type="button"
                      className="storage-crumb"
                      title={`List ${segment}`}
                      onClick={() => {
                        onOpenFolder(source, segmentPath)
                      }}
                    >
                      {segment}
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
        </nav>
        <StructureAddress url={storageAddress(source, path)} />
        <p className="storage-summary">
          {formatCount(folderCount, 'folder')},{' '}
          {formatCount(entries.length - folderCount, 'file')}, from{' '}
          {source.kind === 'S3 listing' ? 'the bucket’s listing' : 'an index page'}
          {folder.truncated
            ? `; only the first ${formatCount(entries.length, 'entry', 'entries')} are listed`
            : ''}
          .
        </p>
        {entries.length > FILTER_FROM ? (
          <div className="store-structure-tools">
            <label className="visually-hidden" htmlFor={filterId}>
              Filter by name
            </label>
            <input
              id={filterId}
              type="search"
              className="store-structure-filter"
              placeholder="Filter by name"
              title="Show the folders and files whose name contains this text"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value)
                setShown(ENTRY_PAGE)
              }}
            />
          </div>
        ) : null}
      </div>
      {matching.length === 0 ? (
        <p className="shell-drawer-empty">
          {entries.length === 0
            ? 'This folder is empty.'
            : 'No entry matches the filter.'}
        </p>
      ) : (
        <ul ref={listRef} className="storage-entries" aria-label="Folder contents">
          {matching.slice(0, shown).map((entry) => {
            const isFolder = entry.name.endsWith('/')
            const name = isFolder ? entry.name.slice(0, -1) : entry.name
            const entryPath = `${path}${entry.name}`
            const url = storageUrl(source, entryPath)
            const isSelected =
              selected !== undefined && (entry.name === selected || name === selected)
            const browse =
              isZarrStoreUrl(url) || stores.has(url)
                ? 'store'
                : isParquetUrl(url) || isH5Url(url)
                  ? 'file'
                  : null

            return (
              <li
                key={entry.name}
                ref={isSelected ? selectedRef : undefined}
                className={`storage-entry${isSelected ? ' is-selected' : ''}`}
                {...(isSelected ? { 'aria-current': 'true' as const } : {})}
                {...(isFolder && browse === null ? { 'data-store-check': url } : {})}
              >
                <FolderEntryIcon folder={isFolder} />
                {isFolder ? (
                  <button
                    type="button"
                    className="storage-entry-name"
                    title={`List ${name}`}
                    onClick={() => {
                      onOpenFolder(source, entryPath)
                    }}
                  >
                    {name}/
                  </button>
                ) : (
                  <span className="storage-entry-name" title={name}>
                    {name}
                  </span>
                )}
                {entry.size === undefined ? null : (
                  <span className="storage-entry-size">{formatBytes(entry.size)}</span>
                )}
                <span className="storage-entry-actions">
                  {browse === null ? null : (
                    <Button
                      variant="ghost"
                      title={
                        browse === 'store'
                          ? `Browse the groups and arrays of ${name} without loading it`
                          : `Browse the structure of ${name} without loading it`
                      }
                      onClick={() => {
                        onBrowse(url)
                      }}
                    >
                      Browse
                    </Button>
                  )}
                  {onLoad === undefined ? null : (
                    <Button
                      variant="ghost"
                      title={`Load ${name} as a dataset`}
                      onClick={() => {
                        onLoad(storageAddress(source, entryPath), s3)
                      }}
                    >
                      Load
                    </Button>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {matching.length > shown ? (
        <Button
          variant="ghost"
          className="storage-show-more"
          title="Show more of the folder's entries"
          onClick={() => {
            setShown((count) => count + ENTRY_PAGE)
          }}
        >
          Show More ({formatCount(matching.length - shown, 'entry', 'entries')} left)
        </Button>
      ) : null}
    </div>
  )
}

function FolderEntryIcon({ folder }: { readonly folder: boolean }) {
  return (
    <>
      <svg
        className={`ui-icon store-structure-kind is-${folder ? 'folder' : 'file'}`}
        viewBox="0 0 16 16"
        aria-hidden="true"
        focusable="false"
      >
        {folder ? (
          <path d="M1.8 4.2v8.6h12.4V5.6H8L6.6 3.6H1.8z" />
        ) : (
          <path d="M4 1.8h5l3 3v9.4H4zM9 1.8v3h3" />
        )}
      </svg>
      <span className="visually-hidden">{folder ? 'Folder' : 'File'}: </span>
    </>
  )
}

function targetAddress(target: StorageFolderTarget): string {
  return 'address' in target ? target.address : storageAddress(target.source, target.path)
}
