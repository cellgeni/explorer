import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button, Disclosure, Drawer } from '../../components/ui'
import type { H5FileRef } from '../../data/h5Structure'
import type { ParquetFileRef } from '../../data/parquetStructure'
import type {
  ZarrArraySummary,
  ZarrStructure,
  ZarrStructureNode,
  ZarrStructureNodeKind,
} from '../../zarr/zarrStructure'
import type { S3Settings } from '../../utils/s3Address'
import type { ZarrValuePreview } from '../../zarr/zarrValuePreview'
import { h5FileOf, h5ZipEntryNote } from './h5StructureModel'
import { H5FileView } from './H5StructureView'
import { ParquetFileView } from './ParquetStructureView'
import {
  STORE_STRUCTURE_DRAWER_TITLES,
  formatBytes,
  formatCount,
  formatShape,
  formatZarrValue,
  initiallyExpanded,
  nodeRole,
  nodeSummary,
  nodeUrl,
  parquetDeflatedBytes,
  parquetFileOf,
  parquetNote,
  structureContentsLabel,
  structureFormatLabel,
  structureNotes,
  structureSourceLabel,
  zarrPreviewReadBound,
  zarrPreviewUnavailable,
} from './storeStructureModel'
import { StorageFolderView } from './StorageFolderView'
import {
  BackButton,
  Fact,
  JsonBlock,
  NodeAddress,
  StructureAddress,
  StructureBrowser,
  type StructureNodeLabel,
} from './StructureBrowser'
import { findNode } from './structureTree'
import {
  useStoreFolderListing,
  type FolderListingStatus,
  type ListStoreFolder,
} from './useStoreFolderListing'
import type {
  ReadZarrValues,
  StoreStructureState,
  StoreStructureStore,
  StructureView,
} from './useStoreStructure'
import { ValuesPanel, ValuesTable } from './ValuesPanel'

// The drawer of Browse Store, Browse File and Browse Folder: the groups and
// arrays of the Zarr store, the columns of the Parquet file, the groups and
// datasets of the HDF5 file, or the folder the address is in, at the address
// in the dataset field, read without opening it as a dataset. A Parquet or
// HDF5 file in the store, or a store or file in the folder, opens in its
// place, with a way back. It sits over the right of the canvas and is not
// modal. `onLoad` loads an entry of the folder as a dataset.
export function StoreStructureDrawer({
  store,
  onLoad,
}: {
  readonly store: StoreStructureStore
  readonly onLoad?: (address: string, s3?: S3Settings) => void
}) {
  const storeViewRef = useRef<HTMLDivElement>(null)
  const fileViewRef = useRef<HTMLDivElement>(null)
  const h5ViewRef = useRef<HTMLDivElement>(null)
  const folderViewRef = useRef<HTMLDivElement>(null)
  const shownViewRef = useRef(store.view)
  // Where focus was in each view when it was left, to go back to.
  const lastFocusRef = useRef<Partial<Record<StructureView, HTMLElement>>>({})

  // Browse File and Back to Store hide the view their button is in, which
  // would drop focus to the page (and Esc would no longer reach the drawer):
  // focus moves to the view shown, where it was when that view was left.
  useLayoutEffect(() => {
    const viewElement = (view: StructureView) =>
      (
        ({
          store: storeViewRef,
          file: fileViewRef,
          h5: h5ViewRef,
          folder: folderViewRef,
        }) as const
      )[view].current
    const left = shownViewRef.current
    shownViewRef.current = store.view
    if (left === store.view) return
    const active = document.activeElement
    if (
      !(active instanceof HTMLElement) ||
      viewElement(left)?.contains(active) !== true
    ) {
      return
    }

    lastFocusRef.current[left] = active
    const view = viewElement(store.view)
    const previous = lastFocusRef.current[store.view]
    ;(previous !== undefined && view?.contains(previous) === true
      ? previous
      : view
    )?.focus()
  }, [store.view])

  const backProps = (view: 'file' | 'h5') => {
    const to = store.backTo[view]
    return to === 'store' || to === 'folder' ? { onBack: store.back, backTo: to } : {}
  }

  return (
    <Drawer
      title={STORE_STRUCTURE_DRAWER_TITLES[store.view]}
      side="right"
      open={store.open}
      onClose={store.close}
      className="store-structure-drawer"
    >
      {/* All stay mounted, so going back keeps the store's open groups. */}
      <div
        ref={folderViewRef}
        className="store-structure-view"
        hidden={store.view !== 'folder'}
        tabIndex={-1}
      >
        <StorageFolderView
          state={store.folder}
          onOpenFolder={store.openFolder}
          onBrowse={store.browseFromFolder}
          isZarrStore={store.isZarrStore}
          onRetry={store.retry}
          {...(onLoad === undefined ? {} : { onLoad })}
        />
      </div>
      <div
        ref={storeViewRef}
        className="store-structure-view"
        hidden={store.view !== 'store'}
        tabIndex={-1}
      >
        <StoreStructureView
          state={store.store}
          readValues={store.readValues}
          listFolder={store.listFolder}
          onRetry={store.retry}
          onBrowseFile={store.browseFile}
          onBrowseH5File={store.browseH5File}
          {...(store.backTo.store === 'folder' ? { onBack: store.back } : {})}
        />
      </div>
      <div
        ref={fileViewRef}
        className="store-structure-view"
        hidden={store.view !== 'file'}
        tabIndex={-1}
      >
        <ParquetFileView
          state={store.file}
          readRows={store.readRows}
          active={store.open && store.view === 'file'}
          onRetry={store.retry}
          {...backProps('file')}
        />
      </div>
      <div
        ref={h5ViewRef}
        className="store-structure-view"
        hidden={store.view !== 'h5'}
        tabIndex={-1}
      >
        <H5FileView state={store.h5} onRetry={store.retry} {...backProps('h5')} />
      </div>
    </Drawer>
  )
}

export function StoreStructureView({
  state,
  readValues,
  listFolder,
  onRetry,
  onBrowseFile,
  onBrowseH5File,
  onBack,
}: {
  readonly state: StoreStructureState
  readonly readValues: ReadZarrValues
  readonly listFolder: ListStoreFolder
  readonly onRetry: () => void
  readonly onBrowseFile: (file: ParquetFileRef) => void
  readonly onBrowseH5File: (file: H5FileRef) => void
  // Set when the store was opened from a folder listing.
  readonly onBack?: () => void
}) {
  const back = onBack === undefined ? null : <BackButton to="folder" onBack={onBack} />

  switch (state.status) {
    case 'idle':
      return <p className="shell-drawer-empty">No store is open.</p>
    case 'loading':
      return (
        <div className="store-structure-status">
          {back}
          <StructureAddress url={state.target} />
          <p role="status">
            {state.progress === 0
              ? 'Reading the store…'
              : `Reading the store… ${formatCount(state.progress, 'node')} read`}
          </p>
        </div>
      )
    case 'error':
      return (
        <div className="store-structure-status">
          {back}
          <StructureAddress url={state.target} />
          <div className="store-structure-error" role="alert">
            <strong>{state.error.title}</strong>
            <p>{state.error.message}</p>
            <p>{state.error.action}</p>
            <Button title="Read the store again" onClick={onRetry}>
              Retry
            </Button>
          </div>
        </div>
      )
    case 'ready':
      return (
        <ZarrStructureBrowser
          key={state.target}
          structure={state.value}
          readValues={readValues}
          listFolder={listFolder}
          onBrowseFile={onBrowseFile}
          onBrowseH5File={onBrowseH5File}
          back={back}
        />
      )
  }
}

function ZarrStructureBrowser({
  structure: read,
  readValues,
  listFolder,
  onBrowseFile,
  onBrowseH5File,
  back,
}: {
  readonly structure: ZarrStructure
  readonly readValues: ReadZarrValues
  readonly listFolder: ListStoreFolder
  readonly onBrowseFile: (file: ParquetFileRef) => void
  readonly onBrowseH5File: (file: H5FileRef) => void
  readonly back: ReactNode
}) {
  // A consolidated store's files are listed as its folders are asked for.
  const listing = useStoreFolderListing(read, listFolder)
  const structure = listing.structure
  const notes = structureNotes(structure)

  return (
    <StructureBrowser
      root={structure.root}
      initialExpanded={initiallyExpanded(structure)}
      treeLabel="Store contents"
      filterTitle="Show the groups, arrays and files whose name contains this text, or whose path does when the text has a /"
      describe={describeZarrNode}
      onOpenNode={(path) => {
        const node = findNode(structure.root, path)

        if (
          node !== undefined &&
          (node.kind === 'group' || node.kind === 'folder') &&
          node.listed !== true
        ) {
          listing.request(path)
        }
      }}
      renderDetails={(node) => (
        <NodeDetails
          key={node.path}
          structure={structure}
          node={node}
          listingStatus={listing.status(node.path)}
          readValues={readValues}
          onBrowseFile={onBrowseFile}
          onBrowseH5File={onBrowseH5File}
        />
      )}
      header={
        <>
          {back}
          <StructureAddress url={structure.url} />
          <dl className="store-structure-summary">
            <Fact label="Format">{structureFormatLabel(structure)}</Fact>
            <Fact label="Listed from">{structureSourceLabel(structure)}</Fact>
            {structure.conventions.length === 0 ? null : (
              <Fact label="Written as">{structure.conventions.join(', ')}</Fact>
            )}
            <Fact label="Contents">{structureContentsLabel(structure)}</Fact>
            {structure.zip === undefined ? null : (
              <Fact label="Zip">
                {formatCount(structure.zip.fileCount, 'file')},{' '}
                {formatBytes(structure.zip.bytes)}
                {structure.zip.root === '' ? null : (
                  <>
                    {' '}
                    in <code>{structure.zip.root}</code>
                  </>
                )}
              </Fact>
            )}
          </dl>
          {notes.map((note) => (
            <p key={note} className="store-structure-note">
              {note}
            </p>
          ))}
        </>
      }
    />
  )
}

const KIND_LABELS: Readonly<Record<ZarrStructureNodeKind, string>> = {
  group: 'Group',
  array: 'Array',
  folder: 'Folder',
  file: 'File',
}

function describeZarrNode(node: ZarrStructureNode): StructureNodeLabel {
  const role = nodeRole(node)

  return {
    icon: node.kind,
    kind: KIND_LABELS[node.kind],
    badges: [
      ...(role === null ? [] : [{ text: role }]),
      ...(node.unlisted === true ? [{ text: 'not listed', warning: true }] : []),
    ],
    meta: nodeSummary(node),
  }
}

function NodeDetails({
  structure,
  node,
  listingStatus,
  readValues,
  onBrowseFile,
  onBrowseH5File,
}: {
  readonly structure: ZarrStructure
  readonly node: ZarrStructureNode
  readonly listingStatus: FolderListingStatus | undefined
  readonly readValues: ReadZarrValues
  readonly onBrowseFile: (file: ParquetFileRef) => void
  readonly onBrowseH5File: (file: H5FileRef) => void
}) {
  const headingId = useId()
  const role = nodeRole(node)
  const url = nodeUrl(structure, node)
  const note = parquetNote(node)
  const parquetFile = parquetFileOf(structure, node)
  const h5File = h5FileOf(structure, node)
  const attributes = Object.keys(node.attributes).length === 0 ? null : node.attributes
  const array = node.array

  return (
    <section className="store-structure-details" aria-labelledby={headingId}>
      <h3 id={headingId}>{node.path === '' ? 'Root' : node.name}</h3>
      <dl className="store-structure-facts">
        <Fact label="Path">
          <code>/{node.path}</code>
        </Fact>
        <Fact label="Kind">{kindDescription(node)}</Fact>
        {role === null ? null : <Fact label="Role">{role}</Fact>}
        {array === undefined ? null : (
          <>
            <Fact label="Shape">
              {formatShape(array.shape)}
              {array.dimensionNames === undefined
                ? null
                : ` (${array.dimensionNames.map((name) => name ?? '–').join(', ')})`}
            </Fact>
            <Fact label="Data type">{array.dtype}</Fact>
            {array.innerChunks === undefined ? (
              <Fact label="Chunks">
                {formatShape(array.chunks)} · {formatCount(array.chunkCount, 'chunk')}
              </Fact>
            ) : (
              <>
                <Fact label="Shards">
                  {formatShape(array.chunks)} · {formatCount(array.chunkCount, 'shard')}
                </Fact>
                <Fact label="Chunks">{formatShape(array.innerChunks)} in each shard</Fact>
              </>
            )}
            <Fact label="Codecs">
              {array.codecs.length === 0 ? 'None' : array.codecs.join(' → ')}
            </Fact>
            {array.innerCodecs === undefined ? null : (
              <Fact label="In each shard">
                {array.innerCodecs.length === 0 ? 'None' : array.innerCodecs.join(' → ')}
              </Fact>
            )}
            <Fact label="Fill value">{JSON.stringify(array.fillValue)}</Fact>
            {array.order === undefined ? null : <Fact label="Order">{array.order}</Fact>}
            {array.decodedBytes === undefined ? null : (
              <Fact label="Decoded">{formatBytes(array.decodedBytes)}</Fact>
            )}
          </>
        )}
        {node.storedBytes === undefined ? null : (
          <Fact label={node.kind === 'array' ? 'Stored' : 'Size'}>
            {formatBytes(node.storedBytes)}
            {node.storedChunks === undefined
              ? null
              : ` in ${formatCount(node.storedChunks, 'chunk file')}`}
          </Fact>
        )}
        {node.kind === 'group' || node.kind === 'folder' ? (
          <Fact label="Holds">
            {childCounts(node)}
            {node.unlisted === true ? ' listed; there may be more' : null}
          </Fact>
        ) : null}
      </dl>
      {note === null ? null : <p className="store-structure-empty">{note}</p>}
      {listingStatus === undefined ? null : (
        <p
          className="store-structure-empty"
          role={listingStatus === 'listing' ? 'status' : undefined}
        >
          {listingStatus === 'listing'
            ? 'Listing the files in this folder…'
            : structure.listing === null
              ? 'The host does not list folders, so the files beside this node’s Zarr children are not shown.'
              : 'The host could not list this folder, so the files beside this node’s Zarr children are not shown.'}
        </p>
      )}
      {parquetFile === null ? null : (
        <BrowseParquetFile node={node} file={parquetFile} onBrowseFile={onBrowseFile} />
      )}
      {h5File === null ? null : (
        <BrowseH5File node={node} file={h5File} onBrowseFile={onBrowseH5File} />
      )}
      {url === null ? null : <NodeAddress url={url} />}
      {array === undefined ? null : (
        <ZarrValuesPanel
          structure={structure}
          node={node}
          array={array}
          readValues={readValues}
        />
      )}
      {attributes === null ? (
        <p className="store-structure-empty">No attributes.</p>
      ) : (
        <JsonBlock title="Attributes" value={attributes} />
      )}
      {node.metadata === undefined ? null : (
        <Disclosure
          title="Show the node's Zarr metadata document"
          summary="Zarr metadata"
          className="store-structure-metadata"
        >
          <JsonBlock value={node.metadata} />
        </Disclosure>
      )}
    </section>
  )
}

// The array's first values: read at once when cheap, else on request.
function ZarrValuesPanel({
  structure,
  node,
  array,
  readValues,
}: {
  readonly structure: ZarrStructure
  readonly node: ZarrStructureNode
  readonly array: ZarrArraySummary
  readonly readValues: ReadZarrValues
}) {
  return (
    <ValuesPanel<ZarrValuePreview>
      unavailable={zarrPreviewUnavailable(array)}
      bound={zarrPreviewReadBound(array)}
      noun="array"
      source="store"
      read={(signal) => readValues(structure, node, signal)}
      renderValues={(preview, labelledBy) => (
        <ValuesTable
          shape={array.shape}
          preview={preview}
          labelledBy={labelledBy}
          noun="array"
          format={(value) => formatZarrValue(value, array.dtype)}
        />
      )}
    />
  )
}

function BrowseParquetFile({
  node,
  file,
  onBrowseFile,
}: {
  readonly node: ZarrStructureNode
  readonly file: ParquetFileRef
  readonly onBrowseFile: (file: ParquetFileRef) => void
}) {
  const name = file.zipPath ?? file.url
  const fileName = name.slice(name.lastIndexOf('/') + 1)
  const deflated = parquetDeflatedBytes(node)

  return (
    <div className="store-structure-browse-file">
      <Button
        title={
          file.parts === undefined
            ? `Show the columns, row groups and metadata of ${fileName}`
            : `Show the columns, row groups and metadata of the ${formatCount(file.parts.length, 'part')} of ${fileName}, read as one table`
        }
        onClick={() => {
          onBrowseFile(file)
        }}
      >
        Browse File
      </Button>
      {deflated === null ? null : (
        <p className="store-structure-empty">
          {file.parts === undefined
            ? 'The zip compresses this file, so reading its footer means downloading all of it'
            : `The zip compresses ${deflated.files.toLocaleString()} of these parts, so reading their footers means downloading all of ${deflated.files === 1 ? 'it' : 'them'}`}{' '}
          ({formatBytes(deflated.bytes)} uncompressed).
        </p>
      )}
    </div>
  )
}

function BrowseH5File({
  node,
  file,
  onBrowseFile,
}: {
  readonly node: ZarrStructureNode
  readonly file: H5FileRef
  readonly onBrowseFile: (file: H5FileRef) => void
}) {
  const note = h5ZipEntryNote(node)

  return (
    <div className="store-structure-browse-file">
      <Button
        title={`Show the groups, datasets and attributes of ${node.name}`}
        disabled={note?.blocked === true}
        onClick={() => {
          onBrowseFile(file)
        }}
      >
        Browse File
      </Button>
      {note === null ? null : <p className="store-structure-empty">{note.text}</p>}
    </div>
  )
}

function kindDescription(node: ZarrStructureNode): string {
  switch (node.kind) {
    case 'array':
      return node.metadata?.zarr_format === 3 ? 'Array (Zarr v3)' : 'Array (Zarr v2)'
    case 'group':
      return node.implicit === true ? 'Group (no metadata of its own)' : 'Group'
    case 'folder':
      return 'Folder (not Zarr)'
    case 'file':
      return 'File (not Zarr)'
  }
}

function childCounts(node: ZarrStructureNode): string {
  if (node.children.length === 0) {
    return 'Nothing'
  }

  const counts = new Map<ZarrStructureNodeKind, number>()

  for (const child of node.children) {
    counts.set(child.kind, (counts.get(child.kind) ?? 0) + 1)
  }

  return Array.from(counts, ([kind, count]) =>
    formatCount(count, KIND_LABELS[kind].toLowerCase()),
  ).join(' · ')
}
