import { abortable } from '../utils/abortable'
import {
  createZarrFolderLister,
  type FolderEntries,
  type FolderListingKind,
  type ZarrFolderLister,
} from './zarrFolderLister'
import {
  compareStructureNodes,
  DEFAULT_MAX_STRUCTURE_NODES,
  isHiddenStoreFile,
  type ZarrStructure,
  type ZarrStructureNode,
} from './zarrStructure'

// Consolidated metadata lists Zarr nodes only, so the other files of a store
// read over HTTP (a SpatialData element's shapes.parquet, the parts of a
// points folder) are not in the tree it gives. Where the host lists folders
// (S3 ListObjectsV2 or index pages), they are read one folder at a time, when
// the folder is asked for, and merged into the tree. Nothing is requested
// until then, and a host without a listing is asked once.

export interface StoreFolderListing {
  readonly entries: FolderEntries
  readonly kind: FolderListingKind
}

export interface ListStoreFolderOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
}

// Whether the tree's files come from a listing read when a folder is asked
// for. A walked store has its listing already, and a zip or an Icechunk
// repository names every file or none.
export function canListStoreFiles(structure: ZarrStructure): boolean {
  return structure.source === 'consolidated'
}

// A lister keeps the kind of listing it settled on, so a host that offers
// none is probed once for the store, not once for each folder.
const listers = new WeakMap<ZarrStructure, ZarrFolderLister>()

// The entries of the folder at `path` (from the store root, without a leading
// or trailing '/'), or null when the host offers no listing or this folder
// could not be listed.
export async function listStoreFolder(
  structure: ZarrStructure,
  path: string,
  options: ListStoreFolderOptions = {},
): Promise<StoreFolderListing | null> {
  let lister = listers.get(structure)

  if (lister === undefined) {
    lister = createZarrFolderLister(structure.url, options.fetcher)
    listers.set(structure, lister)
  }

  const entries = await abortable(lister.list(path), options.signal)
  const kind = lister.kind()
  return entries === null || kind === null ? null : { entries, kind }
}

// The structure with the folder's files and folders added to its node, in the
// tree's order. What the tree already holds under the same name stays as it
// is, and Zarr's own files are left out, as in a walked store. Past the
// node limit the rest of the folder is left out and the structure is
// marked truncated.
export function withListedFolder(
  structure: ZarrStructure,
  path: string,
  listing: StoreFolderListing,
): ZarrStructure {
  let added = 0
  let files = 0
  let cut = false
  let found = false

  const update = (node: ZarrStructureNode): ZarrStructureNode => {
    if (node.path !== path) {
      return {
        ...node,
        children: node.children.map((child) =>
          path === child.path || path.startsWith(`${child.path}/`)
            ? update(child)
            : child,
        ),
      }
    }

    found = true
    const known = new Set(node.children.map((child) => child.name))
    const fresh: ZarrStructureNode[] = []
    const add = (child: ZarrStructureNode) => {
      if (added >= DEFAULT_MAX_STRUCTURE_NODES) {
        cut = true
        return
      }

      added += 1
      if (child.kind === 'file') files += 1
      fresh.push(child)
    }
    const childPath = (name: string) => (path === '' ? name : `${path}/${name}`)

    for (const name of listing.entries.folders) {
      if (!known.has(name)) {
        add({
          path: childPath(name),
          name,
          kind: 'folder',
          attributes: {},
          children: [],
        })
      }
    }

    for (const file of listing.entries.files) {
      if (!known.has(file.name) && !isHiddenStoreFile(file.name)) {
        add({
          path: childPath(file.name),
          name: file.name,
          kind: 'file',
          attributes: {},
          children: [],
          ...(file.size === undefined ? {} : { storedBytes: file.size }),
        })
      }
    }

    return {
      ...node,
      listed: true,
      children: [...node.children, ...fresh].sort(compareStructureNodes),
    }
  }
  const root = update(structure.root)

  if (!found) {
    return structure
  }

  return {
    ...structure,
    root,
    listing: listing.kind,
    fileCount: structure.fileCount + files,
    truncated: structure.truncated || cut,
  }
}
