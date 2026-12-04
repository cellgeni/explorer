// An HDF5 file read by byte ranges: groups, attributes and small datasets
// for metadata, and where each chunk of a chunked dataset is, so that the
// chunks themselves can be fetched and decoded elsewhere (a decode worker).
// Metadata is read in aligned blocks, kept in memory, so that the structures
// HDF5 writes next to each other (a group's heap, B-tree and symbol nodes) come
// in one request. The formats are in hdf5Format.ts.
import {
  FILTER_DEFLATE,
  FILTER_FLETCHER32,
  FILTER_SCALEOFFSET,
  FILTER_SHUFFLE,
  FILTER_ZSTD,
  MESSAGE_ATTRIBUTE,
  MESSAGE_DATASPACE,
  MESSAGE_DATATYPE,
  MESSAGE_FILL_VALUE,
  MESSAGE_FILL_VALUE_OLD,
  MESSAGE_FILTER_PIPELINE,
  MESSAGE_FLAG_SHARED,
  MESSAGE_LAYOUT,
  MESSAGE_LINK,
  MESSAGE_LINK_INFO,
  MESSAGE_SYMBOL_TABLE,
  OBJECT_HEADER_PREFIX_BYTES,
  btreeV1NodeByteLength,
  btreeV1NodeHeaderByteLength,
  compareBytes,
  findSuperblockOffset,
  fixedArrayHeaderByteLength,
  fixedArrayLayout,
  fixedArrayPageInitialized,
  globalHeapCollectionSize,
  heapName,
  linkInfoIsDense,
  localHeapByteLength,
  parseAttribute,
  parseBtreeV1Node,
  parseBtreeV1NodeEntries,
  parseDataspace,
  parseDatatype,
  parseFillValue,
  parseFilterPipeline,
  parseFixedArrayEntry,
  parseFixedArrayHeader,
  parseGlobalHeapObject,
  parseLayout,
  parseLinkMessage,
  parseLocalHeap,
  parseObjectHeaderMessages,
  parseObjectHeaderPrefix,
  parseSharedMessageAddress,
  parseSuperblock,
  parseSymbolNode,
  parseSymbolNodeCount,
  parseSymbolTableMessage,
  parseVlenReference,
  superblockByteLength,
  symbolNodeByteLength,
  type Hdf5Attribute,
  type Hdf5BtreeV1Node,
  type Hdf5ChunkEntry,
  type Hdf5Dataspace,
  type Hdf5Datatype,
  type Hdf5Filter,
  type Hdf5FixedArrayHeader,
  type Hdf5Layout,
  type Hdf5Link,
  type Hdf5Message,
  type Hdf5Superblock,
  type Hdf5SymbolTable,
} from './hdf5Format'
import { decodeHdf5Chunk } from './hdf5Filters'

// What the file is read through: bytes [start, end) of it, fewer when the
// file ends first.
export interface Hdf5ByteSource {
  readonly url: string
  read(start: number, end: number, signal?: AbortSignal): Promise<Uint8Array>
  // Reads several ranges, as few requests as the source makes of them.
  readRanges?(
    ranges: readonly { readonly start: number; readonly end: number }[],
    signal?: AbortSignal,
  ): Promise<readonly Uint8Array[]>
}

// A file structure this reader does not read, as opposed to a damaged file.
export class Hdf5UnsupportedError extends Error {
  override readonly name = 'Hdf5UnsupportedError'
}

// The bytes are not an HDF5 file.
export class Hdf5SignatureError extends Error {
  override readonly name = 'Hdf5SignatureError'
}

export const HDF5_METADATA_BLOCK_BYTES = 64 * 1024
// The superblock, root group and the first objects written are near the start.
export const HDF5_FIRST_READ_BYTES = 256 * 1024
const METADATA_CACHE_BYTES = 32 * 1024 * 1024
// Block runs asked for together this close are read in one request, with the
// blocks between: a B-tree's nodes, read a level at a time, are often a
// block apart, between the chunks written before them.
const MAX_BLOCK_RUN_GAP = 1
// A request for metadata blocks stops growing at this size.
const MAX_BLOCK_RUN_BYTES = 8 * 1024 * 1024
const BTREE_NODE_CACHE_ENTRIES = 8192
const OBJECT_CACHE_ENTRIES = 4096
// More continuation blocks than this is a loop in a damaged file.
const MAX_CONTINUATION_BLOCKS = 256
// Small datasets (BDV's resolutions and subdivisions) are read whole.
const MAX_SMALL_DATASET_BYTES = 16 * 1024 * 1024

export interface Hdf5Dataset {
  readonly path: string
  readonly address: number
  readonly shape: readonly number[]
  readonly maxShape: readonly number[]
  readonly datatype: Hdf5Datatype
  readonly layout: Hdf5Layout
  readonly filters: readonly Hdf5Filter[]
  readonly fillValue?: Uint8Array
}

// Where a chunk is stored: its address in the file, size, and the filters it
// skipped (bit i set: filter i of the pipeline was not applied).
export interface Hdf5ChunkLocation {
  readonly address: number
  readonly size: number
  readonly filterMask: number
}

export class Hdf5File {
  readonly url: string
  readonly superblock: Hdf5Superblock
  private readonly source: Hdf5ByteSource
  private readonly blocks = new Map<number, Promise<Uint8Array>>()
  private readonly blockBytes = new Map<number, number>()
  private cachedBytes = 0
  private readonly objects = new Map<number, Promise<readonly Hdf5Message[]>>()
  private readonly nodes = new Map<number, Promise<Hdf5BtreeV1Node>>()
  private readonly heaps = new Map<number, Promise<Uint8Array>>()
  private readonly fixedArrays = new Map<number, Promise<Hdf5FixedArrayHeader>>()
  private readonly paths = new Map<string, Promise<number | undefined>>()
  // Block runs asked for in this turn of the event loop, read together.
  private queuedRuns: QueuedBlockRun[] = []

  private constructor(
    source: Hdf5ByteSource,
    superblock: Hdf5Superblock,
    first: Uint8Array,
  ) {
    this.url = source.url
    this.source = source
    this.superblock = superblock

    // The first read is kept as the blocks it covers.
    for (let start = 0; start < first.byteLength; start += HDF5_METADATA_BLOCK_BYTES) {
      const block = first.slice(start, start + HDF5_METADATA_BLOCK_BYTES)
      this.storeBlock(
        start / HDF5_METADATA_BLOCK_BYTES,
        Promise.resolve(block),
        block.byteLength,
      )
    }
  }

  static async open(source: Hdf5ByteSource, signal?: AbortSignal): Promise<Hdf5File> {
    const first = await source.read(0, HDF5_FIRST_READ_BYTES, signal)
    const offset = findSuperblockOffset(first)

    if (offset === undefined) {
      throw new Hdf5SignatureError(
        `${source.url} is not an HDF5 file: it has no HDF5 signature.`,
      )
    }

    const version = first[offset + 8] ?? 0
    const sizes = {
      offsets: first[offset + (version < 2 ? 13 : 9)] ?? 8,
      lengths: first[offset + (version < 2 ? 14 : 10)] ?? 8,
    }

    if (first.byteLength < offset + superblockByteLength(version, sizes)) {
      throw new Error(`${source.url} ends inside its HDF5 superblock.`)
    }

    const superblock = parseSuperblock(first, offset)
    // Only whole blocks are kept, so a short first read of a small file is
    // still all of it.
    return new Hdf5File(source, superblock, first)
  }

  // --- Paths --------------------------------------------------------------

  // The object header address of a path from the root, or undefined when a
  // part of it does not exist. External links are not followed.
  async resolve(path: string): Promise<number | undefined> {
    const parts = path.split('/').filter((part) => part !== '')
    const key = parts.join('/')
    const known = this.paths.get(key)

    if (known !== undefined) {
      return known
    }

    const promise = (async () => {
      if (parts.length === 0) {
        return this.superblock.rootObjectHeader
      }

      const parentPath = parts.slice(0, -1).join('/')
      const parent = await this.resolve(parentPath)

      if (parent === undefined) {
        return undefined
      }

      return this.child(parent, parts.at(-1) ?? '', parentPath)
    })()

    this.paths.set(key, promise)
    promise.catch(() => this.paths.delete(key))
    return promise
  }

  // The names of a group's members, or undefined when the path does not
  // exist. Groups in dense storage throw Hdf5UnsupportedError.
  async members(path: string): Promise<readonly string[] | undefined> {
    const group = await this.resolve(path)

    if (group === undefined) {
      return undefined
    }

    const rootTable =
      group === this.superblock.rootObjectHeader
        ? this.superblock.rootSymbolTable
        : undefined

    if (rootTable !== undefined) {
      return this.symbolNames(rootTable)
    }

    const messages = await this.objectHeader(group)
    const symbolTable = messages.find((message) => message.type === MESSAGE_SYMBOL_TABLE)

    if (symbolTable !== undefined) {
      return this.symbolNames(
        parseSymbolTableMessage(symbolTable.data, this.superblock.sizes),
      )
    }

    const linkInfo = messages.find((message) => message.type === MESSAGE_LINK_INFO)

    if (linkInfo !== undefined && linkInfoIsDense(linkInfo.data, this.superblock.sizes)) {
      throw new Hdf5UnsupportedError(
        `The HDF5 group /${path.replace(/^\/+/, '')} keeps its links in dense storage, which is not read yet.`,
      )
    }

    return messages
      .filter((message) => message.type === MESSAGE_LINK)
      .map((message) => parseLinkMessage(message.data, this.superblock.sizes).name)
  }

  // Every name in a symbol table, its B-tree read a level at a time.
  private async symbolNames(table: Hdf5SymbolTable): Promise<string[]> {
    const names = await this.localHeapData(table.heap)
    const decoder = new TextDecoder()
    const result: string[] = []
    let level = [table.btree]

    for (let depth = 0; level.length > 0; depth += 1) {
      if (depth >= 64) {
        throw new Error('HDF5 group B-tree is too deep.')
      }

      const nodes = await Promise.all(
        level.map((address) => this.btreeNode(address, 0, 0)),
      )
      const leaves: number[] = []
      level = []

      for (const node of nodes) {
        if (node.type !== 0) {
          throw new Error('HDF5 group B-tree holds chunk nodes.')
        }

        if (node.level > 0) {
          level.push(...node.children)
        } else {
          leaves.push(...node.children)
        }
      }

      for (const entries of await Promise.all(
        leaves.map((address) => this.symbolNode(address)),
      )) {
        for (const entry of entries) {
          result.push(decoder.decode(heapName(names, entry.nameOffset)))
        }
      }
    }

    return result
  }

  private async child(
    group: number,
    name: string,
    groupPath: string,
  ): Promise<number | undefined> {
    const rootTable =
      group === this.superblock.rootObjectHeader
        ? this.superblock.rootSymbolTable
        : undefined

    if (rootTable !== undefined) {
      return this.lookupSymbol(rootTable, name)
    }

    const messages = await this.objectHeader(group)
    const symbolTable = messages.find((message) => message.type === MESSAGE_SYMBOL_TABLE)

    if (symbolTable !== undefined) {
      return this.lookupSymbol(
        parseSymbolTableMessage(symbolTable.data, this.superblock.sizes),
        name,
      )
    }

    const link = messages
      .filter((message) => message.type === MESSAGE_LINK)
      .map((message) => parseLinkMessage(message.data, this.superblock.sizes))
      .find((candidate) => candidate.name === name)

    if (link !== undefined) {
      return this.followLink(link, groupPath)
    }

    const linkInfo = messages.find((message) => message.type === MESSAGE_LINK_INFO)

    if (linkInfo !== undefined && linkInfoIsDense(linkInfo.data, this.superblock.sizes)) {
      throw new Hdf5UnsupportedError(
        `The HDF5 group /${groupPath} keeps its links in dense storage, which is not read yet.`,
      )
    }

    return undefined
  }

  private async followLink(
    link: Hdf5Link,
    groupPath: string,
  ): Promise<number | undefined> {
    if (link.kind === 'hard') {
      return link.address
    }

    if (link.kind === 'soft') {
      const target = link.path.startsWith('/') ? link.path : `${groupPath}/${link.path}`
      return this.resolve(target)
    }

    throw new Hdf5UnsupportedError(
      `/${groupPath}/${link.name} is an external link to ${link.file}, which is not followed.`,
    )
  }

  private async lookupSymbol(
    table: Hdf5SymbolTable,
    name: string,
  ): Promise<number | undefined> {
    const names = await this.localHeapData(table.heap)
    const target = new TextEncoder().encode(name)
    let node = await this.btreeNode(table.btree, 0, 0)

    for (let depth = 0; depth < 64; depth += 1) {
      if (node.type !== 0) {
        throw new Error('HDF5 group B-tree holds chunk nodes.')
      }

      let child: number | undefined

      // Child i holds the names after key i, up to and including key i + 1.
      for (let index = 0; index < node.children.length; index += 1) {
        if (compareBytes(target, heapName(names, node.keys[index + 1] ?? 0)) <= 0) {
          child = node.children[index]
          break
        }
      }

      if (child === undefined) {
        return undefined
      }

      if (node.level > 0) {
        node = await this.btreeNode(child, 0, 0)
        continue
      }

      for (const entry of await this.symbolNode(child)) {
        if (compareBytes(heapName(names, entry.nameOffset), target) === 0) {
          return entry.objectHeader
        }
      }

      return undefined
    }

    throw new Error('HDF5 group B-tree is too deep.')
  }

  // --- Objects ------------------------------------------------------------

  private objectHeader(address: number): Promise<readonly Hdf5Message[]> {
    const known = this.objects.get(address)

    if (known !== undefined) {
      this.objects.delete(address)
      this.objects.set(address, known)
      return known
    }

    const promise = this.readObjectHeader(address)
    this.objects.set(address, promise)
    promise.catch(() => this.objects.delete(address))
    trimMap(this.objects, OBJECT_CACHE_ENTRIES)
    return promise
  }

  private async readObjectHeader(address: number): Promise<readonly Hdf5Message[]> {
    const { sizes } = this.superblock
    const prefix = parseObjectHeaderPrefix(
      await this.readMetadata(address, OBJECT_HEADER_PREFIX_BYTES),
    )
    const first = await this.readMetadata(
      address + prefix.messagesStart,
      prefix.messagesLength,
    )
    const parsed = parseObjectHeaderMessages(first, prefix, sizes, false)
    const messages = [...parsed.messages]
    const pending = [...parsed.continuations]

    for (let blocks = 0; pending.length > 0; blocks += 1) {
      if (blocks >= MAX_CONTINUATION_BLOCKS) {
        throw new Error('HDF5 object header has too many continuation blocks.')
      }

      const next = pending.shift()

      if (next === undefined) {
        break
      }

      const block = await this.readMetadata(next.address, next.length)
      const more = parseObjectHeaderMessages(block, prefix, sizes, true)
      messages.push(...more.messages)
      pending.push(...more.continuations)
    }

    return messages
  }

  // A message's datatype, following a committed (shared) datatype.
  private async datatypeOf(message: Hdf5Message): Promise<Hdf5Datatype> {
    if ((message.flags & MESSAGE_FLAG_SHARED) === 0) {
      return parseDatatype(message.data)
    }

    const address = parseSharedMessageAddress(message.data, this.superblock.sizes)
    const committed = (await this.objectHeader(address)).find(
      (candidate) => candidate.type === MESSAGE_DATATYPE,
    )

    if (committed === undefined) {
      throw new Error('HDF5 committed datatype has no datatype message.')
    }

    return this.datatypeOf(committed)
  }

  async dataset(path: string): Promise<Hdf5Dataset | undefined> {
    const address = await this.resolve(path)

    if (address === undefined) {
      return undefined
    }

    const messages = await this.objectHeader(address)
    const find = (type: number) => messages.find((message) => message.type === type)
    const dataspaceMessage = find(MESSAGE_DATASPACE)
    const datatypeMessage = find(MESSAGE_DATATYPE)
    const layoutMessage = find(MESSAGE_LAYOUT)

    if (
      dataspaceMessage === undefined ||
      datatypeMessage === undefined ||
      layoutMessage === undefined
    ) {
      return undefined
    }

    const { sizes } = this.superblock
    const dataspace: Hdf5Dataspace = parseDataspace(dataspaceMessage.data, sizes)
    const filterMessage = find(MESSAGE_FILTER_PIPELINE)
    const fillMessage = find(MESSAGE_FILL_VALUE) ?? find(MESSAGE_FILL_VALUE_OLD)
    const fillValue =
      fillMessage === undefined
        ? undefined
        : parseFillValue(fillMessage.type, fillMessage.data)

    return {
      path,
      address,
      shape: dataspace.dims,
      maxShape: dataspace.maxDims ?? dataspace.dims,
      datatype: await this.datatypeOf(datatypeMessage),
      layout: parseLayout(layoutMessage.data, sizes),
      filters: filterMessage === undefined ? [] : parseFilterPipeline(filterMessage.data),
      ...(fillValue === undefined ? {} : { fillValue }),
    }
  }

  async attribute(path: string, name: string): Promise<Hdf5Attribute | undefined> {
    const address = await this.resolve(path)

    if (address === undefined) {
      return undefined
    }

    for (const message of await this.objectHeader(address)) {
      if (message.type !== MESSAGE_ATTRIBUTE) {
        continue
      }

      const attribute = parseAttribute(message.data, this.superblock.sizes)

      if (attribute.name === name) {
        return attribute
      }
    }

    return undefined
  }

  // A string attribute, fixed-length or variable-length, without padding.
  async stringAttribute(path: string, name: string): Promise<string | undefined> {
    const attribute = await this.attribute(path, name)

    if (attribute === undefined) {
      return undefined
    }

    const { datatype } = attribute

    if (datatype.kind === 'string') {
      return decodeText(attribute.data.subarray(0, datatype.size))
    }

    if (datatype.kind === 'vlen-string') {
      const reference = parseVlenReference(attribute.data, this.superblock.sizes)
      const object = await this.globalHeapObject(reference.collection, reference.index)
      return object === undefined
        ? undefined
        : decodeText(object.subarray(0, reference.length))
    }

    return undefined
  }

  private async globalHeapObject(
    collection: number,
    index: number,
  ): Promise<Uint8Array | undefined> {
    const { sizes } = this.superblock
    const header = await this.readMetadata(collection, 8 + sizes.lengths)
    const size = globalHeapCollectionSize(header, sizes)
    return parseGlobalHeapObject(await this.readMetadata(collection, size), sizes, index)
  }

  // The values of a small numeric dataset, row by row.
  async readNumbers(dataset: Hdf5Dataset): Promise<number[]> {
    const { datatype } = dataset

    if (datatype.kind !== 'integer' && datatype.kind !== 'float') {
      throw new Hdf5UnsupportedError(`${dataset.path} is not numeric.`)
    }

    const count = dataset.shape.reduce((product, size) => product * size, 1)
    const byteLength = count * datatype.size

    if (byteLength > MAX_SMALL_DATASET_BYTES) {
      throw new Hdf5UnsupportedError(`${dataset.path} is too large to read whole.`)
    }

    const bytes = await this.readWhole(dataset, byteLength)
    return decodeNumbers(bytes, datatype, count)
  }

  private async readWhole(dataset: Hdf5Dataset, byteLength: number): Promise<Uint8Array> {
    const { layout } = dataset

    if (layout.kind === 'compact') {
      return layout.data
    }

    if (layout.kind === 'contiguous') {
      return layout.address === undefined
        ? new Uint8Array(byteLength)
        : this.readMetadata(layout.address, byteLength)
    }

    if (layout.kind === 'chunked') {
      return this.readChunkedWhole(dataset, layout, byteLength)
    }

    throw new Hdf5UnsupportedError(`${dataset.path} has a ${layout.name} layout.`)
  }

  private async readChunkedWhole(
    dataset: Hdf5Dataset,
    layout: Extract<Hdf5Layout, { kind: 'chunked' }>,
    byteLength: number,
  ): Promise<Uint8Array> {
    const elementSize = dataset.datatype.size
    const grid = dataset.shape.map((size, axis) =>
      Math.ceil(size / (layout.chunkDims[axis] ?? 1)),
    )
    const coords = gridCoordinates(grid)
    const locations = await this.chunkLocations(dataset, coords)
    const output = new Uint8Array(byteLength)
    const chunkElements = layout.chunkDims.reduce((product, size) => product * size, 1)

    await Promise.all(
      locations.map(async (location, index) => {
        if (location === undefined) {
          return
        }

        const stored = await this.readMetadata(location.address, location.size)
        const chunk = decodeHdf5Chunk(stored, {
          filters: dataset.filters,
          filterMask: location.filterMask,
          elementSize,
          elements: chunkElements,
        })
        copyChunk(
          chunk,
          layout.chunkDims,
          coords[index] ?? [],
          dataset.shape,
          elementSize,
          output,
        )
      }),
    )

    return output
  }

  // --- Chunks ---------------------------------------------------------------

  // Where each chunk is stored, by chunk coordinates (element offset divided by
  // the chunk size on each axis); undefined for chunks never written.
  async chunkLocations(
    dataset: Hdf5Dataset,
    coords: readonly (readonly number[])[],
  ): Promise<(Hdf5ChunkLocation | undefined)[]> {
    const { layout } = dataset

    if (layout.kind !== 'chunked') {
      throw new Hdf5UnsupportedError(`${dataset.path} is not chunked.`)
    }

    const { index } = layout
    const results: (Hdf5ChunkLocation | undefined)[] = coords.map(() => undefined)

    if (index === undefined || coords.length === 0) {
      return results
    }

    const chunkBytes =
      layout.chunkDims.reduce((product, size) => product * size, 1) *
      dataset.datatype.size

    if (index.kind === 'btree-v1') {
      const rank = layout.chunkDims.length
      const wanted = coords.map((chunk, position) => ({
        offsets: chunk.map((value, axis) => value * (layout.chunkDims[axis] ?? 1)),
        position,
      }))
      await this.findChunksInBtree(index.address, rank, wanted, results)
      return results
    }

    if (index.kind === 'single') {
      return coords.map((chunk) =>
        chunk.every((value) => value === 0)
          ? {
              address: index.address,
              size: index.filteredSize ?? chunkBytes,
              filterMask: index.filterMask ?? 0,
            }
          : undefined,
      )
    }

    const linear = linearChunkIndex(dataset.maxShape, layout.chunkDims)

    if (index.kind === 'implicit') {
      return coords.map((chunk) => ({
        address: index.address + linear(chunk) * chunkBytes,
        size: chunkBytes,
        filterMask: 0,
      }))
    }

    if (index.kind === 'fixed-array') {
      return Promise.all(
        coords.map((chunk) =>
          this.fixedArrayEntry(index.address, linear(chunk), chunkBytes),
        ),
      )
    }

    throw new Hdf5UnsupportedError(
      `${dataset.path} indexes its chunks with a ${index.name}, which is not read yet.`,
    )
  }

  private async findChunksInBtree(
    address: number,
    rank: number,
    wanted: readonly { readonly offsets: readonly number[]; readonly position: number }[],
    results: (Hdf5ChunkLocation | undefined)[],
  ): Promise<void> {
    const node = await this.btreeNode(address, 1, rank)

    if (node.type !== 1) {
      throw new Error('HDF5 chunk B-tree holds group nodes.')
    }

    if (node.level === 0) {
      const byOffsets = new Map<string, number>()
      node.keys.slice(0, node.children.length).forEach((key, index) => {
        byOffsets.set(key.offsets.join(','), index)
      })

      for (const chunk of wanted) {
        const index = byOffsets.get(chunk.offsets.join(','))
        const key = index === undefined ? undefined : node.keys[index]
        const child = index === undefined ? undefined : node.children[index]

        if (key !== undefined && child !== undefined) {
          results[chunk.position] = {
            address: child,
            size: key.size,
            filterMask: key.filterMask,
          }
        }
      }

      return
    }

    // Child i holds the chunks from key i up to key i + 1; a chunk that is
    // not in the child found is not in the leaf's keys either.
    const byChild = new Map<number, (typeof wanted)[number][]>()

    for (const chunk of wanted) {
      let found: number | undefined

      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        const key = node.keys[index]

        if (key !== undefined && compareOffsets(key.offsets, chunk.offsets) <= 0) {
          found = index
          break
        }
      }

      if (found === undefined) {
        continue
      }

      const list = byChild.get(found) ?? []
      list.push(chunk)
      byChild.set(found, list)
    }

    await Promise.all(
      [...byChild].map(([index, chunks]) => {
        const child = node.children[index]
        return child === undefined
          ? undefined
          : this.findChunksInBtree(child, rank, chunks, results)
      }),
    )
  }

  private async fixedArrayEntry(
    headerAddress: number,
    index: number,
    chunkBytes: number,
  ): Promise<Hdf5ChunkLocation | undefined> {
    const { sizes } = this.superblock
    const header = await this.fixedArrayHeader(headerAddress)

    if (header.dataBlock === undefined || index >= header.entries) {
      return undefined
    }

    const layout = fixedArrayLayout(header, sizes)
    let entryAddress: number

    if (layout.pageEntries === undefined) {
      entryAddress = header.dataBlock + layout.entriesStart + index * header.entryBytes
    } else {
      const page = Math.floor(index / layout.pageEntries)
      const bitmapStart = header.dataBlock + 4 + 2 + sizes.offsets
      const bitmap = await this.readMetadata(bitmapStart, Math.ceil(layout.pages / 8))

      if (!fixedArrayPageInitialized(bitmap, page)) {
        return undefined
      }

      entryAddress =
        header.dataBlock +
        layout.entriesStart +
        page * layout.pageBytes +
        (index % layout.pageEntries) * header.entryBytes
    }

    const entry: Hdf5ChunkEntry = parseFixedArrayEntry(
      await this.readMetadata(entryAddress, header.entryBytes),
      header,
      sizes,
    )

    return entry.address === undefined
      ? undefined
      : {
          address: entry.address,
          size: entry.size ?? chunkBytes,
          filterMask: entry.filterMask ?? 0,
        }
  }

  private fixedArrayHeader(address: number): Promise<Hdf5FixedArrayHeader> {
    const known = this.fixedArrays.get(address)

    if (known !== undefined) {
      return known
    }

    const promise = this.readMetadata(
      address,
      fixedArrayHeaderByteLength(this.superblock.sizes),
    ).then((bytes) => parseFixedArrayHeader(bytes, this.superblock.sizes))
    this.fixedArrays.set(address, promise)
    promise.catch(() => this.fixedArrays.delete(address))
    return promise
  }

  // The stored bytes of chunks, in the order asked for.
  async readChunks(
    locations: readonly Hdf5ChunkLocation[],
    signal?: AbortSignal,
  ): Promise<readonly Uint8Array[]> {
    const base = this.superblock.baseAddress
    const ranges = locations.map((location) => ({
      start: base + location.address,
      end: base + location.address + location.size,
    }))

    if (this.source.readRanges !== undefined) {
      return this.source.readRanges(ranges, signal)
    }

    return Promise.all(
      ranges.map((range) => this.source.read(range.start, range.end, signal)),
    )
  }

  // --- Metadata nodes and heaps ---------------------------------------------

  private btreeNode(
    address: number,
    type: 0 | 1,
    rank: number,
  ): Promise<Hdf5BtreeV1Node> {
    const known = this.nodes.get(address)

    if (known !== undefined) {
      this.nodes.delete(address)
      this.nodes.set(address, known)
      return known
    }

    const { sizes } = this.superblock
    const promise = (async () => {
      const header = await this.readMetadata(address, btreeV1NodeHeaderByteLength(sizes))
      const entries = parseBtreeV1NodeEntries(header)
      const bytes = await this.readMetadata(
        address,
        btreeV1NodeByteLength(type, entries, sizes, rank),
      )
      return parseBtreeV1Node(bytes, sizes, rank)
    })()

    this.nodes.set(address, promise)
    promise.catch(() => this.nodes.delete(address))
    trimMap(this.nodes, BTREE_NODE_CACHE_ENTRIES)
    return promise
  }

  private async symbolNode(address: number) {
    const { sizes } = this.superblock
    const count = parseSymbolNodeCount(await this.readMetadata(address, 8))
    return parseSymbolNode(
      await this.readMetadata(address, symbolNodeByteLength(count, sizes)),
      sizes,
    )
  }

  private localHeapData(address: number): Promise<Uint8Array> {
    const known = this.heaps.get(address)

    if (known !== undefined) {
      return known
    }

    const { sizes } = this.superblock
    const promise = (async () => {
      const heap = parseLocalHeap(
        await this.readMetadata(address, localHeapByteLength(sizes)),
        sizes,
      )
      return this.readMetadata(heap.dataAddress, heap.dataSize)
    })()

    this.heaps.set(address, promise)
    promise.catch(() => this.heaps.delete(address))
    trimMap(this.heaps, OBJECT_CACHE_ENTRIES)
    return promise
  }

  // --- Block cache ------------------------------------------------------------

  // Bytes at a file address (relative to the superblock's base), through the
  // block cache. Shared by every caller, so it is not aborted.
  private async readMetadata(address: number, length: number): Promise<Uint8Array> {
    const start = this.superblock.baseAddress + address
    const end = start + length

    if (length <= 0) {
      return new Uint8Array()
    }

    const firstBlock = Math.floor(start / HDF5_METADATA_BLOCK_BYTES)
    const lastBlock = Math.floor((end - 1) / HDF5_METADATA_BLOCK_BYTES)
    let run: number | undefined

    // Missing blocks are fetched in runs, one request each.
    for (let block = firstBlock; block <= lastBlock + 1; block += 1) {
      const missing = block <= lastBlock && !this.blocks.has(block)

      if (missing && run === undefined) {
        run = block
      } else if (!missing && run !== undefined) {
        this.fetchBlocks(run, block)
        run = undefined
      }
    }

    const blocks = await Promise.all(
      Array.from({ length: lastBlock - firstBlock + 1 }, (_value, index) => {
        const block = firstBlock + index
        const promise = this.blocks.get(block)

        if (promise === undefined) {
          throw new Error('HDF5 metadata block was evicted while read.')
        }

        // Most recently used last.
        this.blocks.delete(block)
        this.blocks.set(block, promise)
        return promise
      }),
    )

    if (blocks.length === 1) {
      const only = blocks[0] ?? new Uint8Array()
      const from = start - firstBlock * HDF5_METADATA_BLOCK_BYTES
      return only.subarray(from, Math.min(only.byteLength, from + length))
    }

    const joined = new Uint8Array(length)
    let written = 0

    for (const [index, bytes] of blocks.entries()) {
      const blockStart = (firstBlock + index) * HDF5_METADATA_BLOCK_BYTES
      const from = Math.max(0, start - blockStart)
      const to = Math.min(bytes.byteLength, end - blockStart)

      if (to > from) {
        joined.set(bytes.subarray(from, to), written)
        written += to - from
      }
    }

    return written === length ? joined : joined.subarray(0, written)
  }

  private fetchBlocks(firstBlock: number, endBlock: number): void {
    if (this.queuedRuns.length === 0) {
      queueMicrotask(() => {
        this.readQueuedRuns()
      })
    }

    const read = new Promise<Uint8Array>((resolve, reject) => {
      this.queuedRuns.push({ firstBlock, endBlock, resolve, reject })
    })

    for (let block = firstBlock; block < endBlock; block += 1) {
      const offset = (block - firstBlock) * HDF5_METADATA_BLOCK_BYTES
      const promise = read.then((bytes) =>
        bytes.slice(offset, offset + HDF5_METADATA_BLOCK_BYTES),
      )
      // A failed read is asked for again by the next reader.
      promise.catch(() => {
        if (this.blocks.get(block) === promise) {
          this.dropBlock(block)
        }
      })
      this.storeBlock(block, promise, HDF5_METADATA_BLOCK_BYTES)
    }
  }

  // Reads the block runs asked for since the last call, those close together
  // in one request.
  private readQueuedRuns(): void {
    const runs = this.queuedRuns.sort((left, right) => left.firstBlock - right.firstBlock)
    const groups: QueuedBlockRun[][] = []
    this.queuedRuns = []

    for (const run of runs) {
      const group = groups.at(-1)
      const first = group?.[0]
      const last = group?.at(-1)

      if (
        group !== undefined &&
        first !== undefined &&
        last !== undefined &&
        run.firstBlock - last.endBlock <= MAX_BLOCK_RUN_GAP &&
        (run.endBlock - first.firstBlock) * HDF5_METADATA_BLOCK_BYTES <=
          MAX_BLOCK_RUN_BYTES
      ) {
        group.push(run)
      } else {
        groups.push([run])
      }
    }

    for (const group of groups) {
      const firstBlock = group[0]?.firstBlock ?? 0
      const endBlock = group.at(-1)?.endBlock ?? firstBlock
      const read = this.source.read(
        firstBlock * HDF5_METADATA_BLOCK_BYTES,
        endBlock * HDF5_METADATA_BLOCK_BYTES,
      )

      read.then(
        (bytes) => {
          for (const run of group) {
            run.resolve(
              bytes.subarray(
                (run.firstBlock - firstBlock) * HDF5_METADATA_BLOCK_BYTES,
                (run.endBlock - firstBlock) * HDF5_METADATA_BLOCK_BYTES,
              ),
            )
          }
        },
        (error: unknown) => {
          for (const run of group) {
            run.reject(error)
          }
        },
      )
    }
  }

  private storeBlock(block: number, promise: Promise<Uint8Array>, bytes: number): void {
    this.blocks.set(block, promise)
    this.blockBytes.set(block, bytes)
    this.cachedBytes += bytes

    for (const oldest of this.blocks.keys()) {
      if (this.cachedBytes <= METADATA_CACHE_BYTES || this.blocks.size <= 1) {
        break
      }

      this.dropBlock(oldest)
    }
  }

  private dropBlock(block: number): void {
    this.blocks.delete(block)
    this.cachedBytes -= this.blockBytes.get(block) ?? 0
    this.blockBytes.delete(block)
  }
}

// --- Helpers ---------------------------------------------------------------------

interface QueuedBlockRun {
  readonly firstBlock: number
  readonly endBlock: number
  readonly resolve: (bytes: Uint8Array) => void
  readonly reject: (error: unknown) => void
}

function trimMap<K, V>(map: Map<K, V>, limit: number): void {
  for (const oldest of map.keys()) {
    if (map.size <= limit) {
      break
    }

    map.delete(oldest)
  }
}

function compareOffsets(left: readonly number[], right: readonly number[]): number {
  for (let axis = 0; axis < left.length; axis += 1) {
    const difference = (left[axis] ?? 0) - (right[axis] ?? 0)

    if (difference !== 0) {
      return difference
    }
  }

  return 0
}

// A chunk's place among a dataset's chunks in row-major order, as fixed
// arrays and implicit indexes number them: by the largest shape the
// dataspace allows.
function linearChunkIndex(
  maxShape: readonly number[],
  chunkDims: readonly number[],
): (chunk: readonly number[]) => number {
  const counts = maxShape.map((size, axis) => Math.ceil(size / (chunkDims[axis] ?? 1)))

  return (chunk) => {
    let index = 0

    for (let axis = 0; axis < counts.length; axis += 1) {
      index = index * (counts[axis] ?? 1) + (chunk[axis] ?? 0)
    }

    return index
  }
}

function gridCoordinates(grid: readonly number[]): number[][] {
  let coords: number[][] = [[]]

  for (const count of grid) {
    coords = coords.flatMap((prefix) =>
      Array.from({ length: count }, (_value, index) => [...prefix, index]),
    )
  }

  return coords
}

// Copies a decoded chunk into a whole dataset's bytes, both row-major.
function copyChunk(
  chunk: Uint8Array,
  chunkDims: readonly number[],
  chunkCoords: readonly number[],
  shape: readonly number[],
  elementSize: number,
  output: Uint8Array,
): void {
  const rank = shape.length
  const origin = chunkDims.map((size, axis) => size * (chunkCoords[axis] ?? 0))
  const extent = chunkDims.map((size, axis) =>
    Math.max(0, Math.min(size, (shape[axis] ?? 0) - (origin[axis] ?? 0))),
  )

  if (extent.some((size) => size === 0)) {
    return
  }

  const rowBytes = (extent[rank - 1] ?? 0) * elementSize
  const position = new Array<number>(Math.max(0, rank - 1)).fill(0)

  for (;;) {
    let source = 0
    let target = 0

    for (let axis = 0; axis < rank; axis += 1) {
      const index = axis < rank - 1 ? (position[axis] ?? 0) : 0
      source = source * (chunkDims[axis] ?? 1) + index
      target = target * (shape[axis] ?? 1) + (origin[axis] ?? 0) + index
    }

    output.set(
      chunk.subarray(source * elementSize, source * elementSize + rowBytes),
      target * elementSize,
    )

    let axis = rank - 2

    while (axis >= 0) {
      position[axis] = (position[axis] ?? 0) + 1

      if ((position[axis] ?? 0) < (extent[axis] ?? 0)) {
        break
      }

      position[axis] = 0
      axis -= 1
    }

    if (axis < 0) {
      return
    }
  }
}

function decodeNumbers(
  bytes: Uint8Array,
  datatype: Extract<Hdf5Datatype, { kind: 'integer' | 'float' }>,
  count: number,
): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const little = !datatype.bigEndian
  const values: number[] = []

  for (let index = 0; index < count; index += 1) {
    const offset = index * datatype.size

    if (datatype.kind === 'float') {
      values.push(
        datatype.size === 4
          ? view.getFloat32(offset, little)
          : view.getFloat64(offset, little),
      )
      continue
    }

    switch (datatype.size) {
      case 1:
        values.push(datatype.signed ? view.getInt8(offset) : view.getUint8(offset))
        break
      case 2:
        values.push(
          datatype.signed
            ? view.getInt16(offset, little)
            : view.getUint16(offset, little),
        )
        break
      case 4:
        values.push(
          datatype.signed
            ? view.getInt32(offset, little)
            : view.getUint32(offset, little),
        )
        break
      case 8:
        values.push(
          Number(
            datatype.signed
              ? view.getBigInt64(offset, little)
              : view.getBigUint64(offset, little),
          ),
        )
        break
      default:
        throw new Hdf5UnsupportedError(
          `${datatype.size.toString()}-byte integers are not read.`,
        )
    }
  }

  return values
}

function decodeText(bytes: Uint8Array): string {
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end)).trim()
}

// Filters this reader decodes, for callers that check a dataset first.
export const SUPPORTED_HDF5_FILTERS: ReadonlySet<number> = new Set([
  FILTER_DEFLATE,
  FILTER_SHUFFLE,
  FILTER_FLETCHER32,
  FILTER_SCALEOFFSET,
  FILTER_ZSTD,
])
