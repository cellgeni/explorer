// The parts of the HDF5 file format (https://support.hdfgroup.org/documentation/hdf5/latest/_f_m_t3.html)
// that locating a dataset's chunks needs: superblocks 0 to 3, object headers
// 1 and 2 with the messages for dataspaces, datatypes, fill values, layouts,
// filter pipelines, attributes, links and symbol tables, version 1 B-trees,
// symbol table nodes, local and global heaps, and fixed array chunk indexes.
// These parse bytes already read; hdf5File.ts reads them by range. Groups in
// dense storage (fractal heaps), version 2 B-trees and extensible arrays are
// not read.

export class Hdf5FormatError extends Error {
  override readonly name = 'Hdf5FormatError'
}

// Field widths a file declares in its superblock.
export interface Hdf5Sizes {
  readonly offsets: number
  readonly lengths: number
}

const SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]
// Where a superblock may be: 0, then 512 and each power of two after it, past
// a user block.
export const SUPERBLOCK_SEARCH_OFFSETS = [0, 512, 1024, 2048, 4096, 8192, 16384, 32768]

export class ByteCursor {
  private readonly view: DataView
  position: number

  constructor(
    readonly bytes: Uint8Array,
    readonly sizes: Hdf5Sizes = { offsets: 8, lengths: 8 },
    position = 0,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.position = position
  }

  get remaining(): number {
    return this.bytes.byteLength - this.position
  }

  private need(count: number): void {
    if (this.position + count > this.bytes.byteLength) {
      throw new Hdf5FormatError(
        `HDF5 structure ends early: ${count.toString()} bytes needed at ${this.position.toString()} of ${this.bytes.byteLength.toString()}.`,
      )
    }
  }

  u8(): number {
    this.need(1)
    const value = this.view.getUint8(this.position)
    this.position += 1
    return value
  }

  u16(): number {
    this.need(2)
    const value = this.view.getUint16(this.position, true)
    this.position += 2
    return value
  }

  u32(): number {
    this.need(4)
    const value = this.view.getUint32(this.position, true)
    this.position += 4
    return value
  }

  // An unsigned little-endian integer of 1 to 8 bytes. Values past 2^53 are
  // refused rather than rounded.
  uint(byteCount: number): number {
    this.need(byteCount)
    let value = 0
    let scale = 1

    for (let index = 0; index < byteCount; index += 1) {
      const byte = this.view.getUint8(this.position + index)
      value += byte * scale
      scale *= 256
    }

    this.position += byteCount

    if (!Number.isSafeInteger(value)) {
      throw new Hdf5FormatError('HDF5 value is too large to read.')
    }

    return value
  }

  // An address, or undefined for the undefined address (all bits set).
  offset(): number | undefined {
    const width = this.sizes.offsets
    this.need(width)
    let allSet = true

    for (let index = 0; index < width; index += 1) {
      if (this.view.getUint8(this.position + index) !== 0xff) {
        allSet = false
        break
      }
    }

    if (allSet) {
      this.position += width
      return undefined
    }

    return this.uint(width)
  }

  requiredOffset(what: string): number {
    const address = this.offset()

    if (address === undefined) {
      throw new Hdf5FormatError(`HDF5 ${what} has no address.`)
    }

    return address
  }

  length(): number {
    return this.uint(this.sizes.lengths)
  }

  skip(count: number): void {
    this.need(count)
    this.position += count
  }

  take(count: number): Uint8Array {
    this.need(count)
    const slice = this.bytes.subarray(this.position, this.position + count)
    this.position += count
    return slice
  }

  ascii(count: number): string {
    return String.fromCharCode(...this.take(count))
  }

  signature(expected: string, what: string): void {
    const found = this.ascii(expected.length)

    if (found !== expected) {
      throw new Hdf5FormatError(`Not an HDF5 ${what}: expected "${expected}".`)
    }
  }
}

export interface Hdf5Superblock {
  readonly version: number
  readonly sizes: Hdf5Sizes
  // Addresses in the file are relative to this.
  readonly baseAddress: number
  readonly rootObjectHeader: number
  // Superblocks 0 and 1 also give the root group's symbol table.
  readonly rootSymbolTable?: Hdf5SymbolTable
  // Half the entries a group B-tree leaf (symbol node) and internal node
  // hold, and half the entries of a chunk B-tree node.
  readonly groupLeafK: number
  readonly groupInternalK: number
  readonly chunkK: number
}

export interface Hdf5SymbolTable {
  readonly btree: number
  readonly heap: number
}

export function findSuperblockOffset(bytes: Uint8Array): number | undefined {
  return SUPERBLOCK_SEARCH_OFFSETS.find((offset) =>
    SIGNATURE.every((byte, index) => bytes[offset + index] === byte),
  )
}

export function parseSuperblock(bytes: Uint8Array, offset: number): Hdf5Superblock {
  const head = new ByteCursor(bytes, undefined, offset + SIGNATURE.length)
  const version = head.u8()

  if (version === 0 || version === 1) {
    head.skip(3) // free space, root symbol table entry and reserved versions
    head.skip(1) // shared header message format version
    const sizes = { offsets: head.u8(), lengths: head.u8() }
    assertSizes(sizes)
    head.skip(1)
    const groupLeafK = head.u16()
    const groupInternalK = head.u16()
    head.skip(4) // file consistency flags
    const chunkK = version === 1 ? head.u16() : 32

    if (version === 1) {
      head.skip(2)
    }

    const cursor = new ByteCursor(bytes, sizes, head.position)
    const baseAddress = cursor.offset() ?? 0
    cursor.offset() // free space info
    cursor.offset() // end of file
    cursor.offset() // driver information block
    const entry = parseSymbolTableEntry(cursor)

    return {
      version,
      sizes,
      baseAddress,
      rootObjectHeader: entry.objectHeader,
      ...(entry.symbolTable === undefined ? {} : { rootSymbolTable: entry.symbolTable }),
      groupLeafK,
      groupInternalK,
      chunkK,
    }
  }

  if (version === 2 || version === 3) {
    const sizes = { offsets: head.u8(), lengths: head.u8() }
    assertSizes(sizes)
    head.skip(1) // file consistency flags
    const cursor = new ByteCursor(bytes, sizes, head.position)
    const baseAddress = cursor.offset() ?? 0
    cursor.offset() // superblock extension
    cursor.offset() // end of file
    const rootObjectHeader = cursor.requiredOffset('root group')

    return {
      version,
      sizes,
      baseAddress,
      rootObjectHeader,
      groupLeafK: 4,
      groupInternalK: 16,
      chunkK: 32,
    }
  }

  throw new Hdf5FormatError(
    `HDF5 superblock version ${version.toString()} is not supported.`,
  )
}

// Bytes a superblock of this version takes, so a first read can be checked.
export function superblockByteLength(version: number, sizes: Hdf5Sizes): number {
  if (version === 0) {
    return 24 + 4 * sizes.offsets + symbolTableEntryLength(sizes)
  }

  if (version === 1) {
    return 28 + 4 * sizes.offsets + symbolTableEntryLength(sizes)
  }

  return 12 + 4 * sizes.offsets + 4
}

function assertSizes(sizes: Hdf5Sizes): void {
  for (const size of [sizes.offsets, sizes.lengths]) {
    if (![2, 4, 8].includes(size)) {
      throw new Hdf5FormatError(`HDF5 field size ${size.toString()} is not supported.`)
    }
  }
}

interface SymbolTableEntry {
  readonly nameOffset: number
  readonly objectHeader: number
  readonly symbolTable?: Hdf5SymbolTable
}

function symbolTableEntryLength(sizes: Hdf5Sizes): number {
  return sizes.lengths + sizes.offsets + 24
}

function parseSymbolTableEntry(cursor: ByteCursor): SymbolTableEntry {
  const nameOffset = cursor.length()
  const objectHeader = cursor.requiredOffset('object')
  const cacheType = cursor.u32()
  cursor.skip(4)
  const scratch = cursor.position

  if (cacheType === 1) {
    const btree = cursor.requiredOffset('group B-tree')
    const heap = cursor.requiredOffset('group heap')
    cursor.position = scratch + 16
    return { nameOffset, objectHeader, symbolTable: { btree, heap } }
  }

  cursor.position = scratch + 16
  return { nameOffset, objectHeader }
}

// --- Object headers -------------------------------------------------------

export const MESSAGE_DATASPACE = 0x0001
export const MESSAGE_LINK_INFO = 0x0002
export const MESSAGE_DATATYPE = 0x0003
export const MESSAGE_FILL_VALUE_OLD = 0x0004
export const MESSAGE_FILL_VALUE = 0x0005
export const MESSAGE_LINK = 0x0006
export const MESSAGE_LAYOUT = 0x0008
export const MESSAGE_FILTER_PIPELINE = 0x000b
export const MESSAGE_ATTRIBUTE = 0x000c
export const MESSAGE_CONTINUATION = 0x0010
export const MESSAGE_SYMBOL_TABLE = 0x0011
export const MESSAGE_ATTRIBUTE_INFO = 0x0015

export interface Hdf5Message {
  readonly type: number
  readonly flags: number
  readonly data: Uint8Array
}

// The start of an object header, before its messages.
export interface Hdf5ObjectHeaderPrefix {
  readonly version: 1 | 2
  // From the header's address to its first message.
  readonly messagesStart: number
  // Bytes of messages in the first block (with any gap, without the
  // checksum of version 2).
  readonly messagesLength: number
  // Version 2: whether each message carries a creation order.
  readonly creationOrder: boolean
}

// Enough bytes for any object header prefix.
export const OBJECT_HEADER_PREFIX_BYTES = 40

export function parseObjectHeaderPrefix(bytes: Uint8Array): Hdf5ObjectHeaderPrefix {
  if (bytes[0] === 0x4f && bytes[1] === 0x48 && bytes[2] === 0x44 && bytes[3] === 0x52) {
    const cursor = new ByteCursor(bytes, undefined, 4)
    const version = cursor.u8()

    if (version !== 2) {
      throw new Hdf5FormatError(
        `HDF5 object header version ${version.toString()} is not supported.`,
      )
    }

    const flags = cursor.u8()

    if ((flags & 0x20) !== 0) {
      cursor.skip(16) // access, modification, change and birth times
    }

    if ((flags & 0x10) !== 0) {
      cursor.skip(4) // attribute storage phase change values
    }

    const chunkSize = cursor.uint(1 << (flags & 0x03))

    return {
      version: 2,
      messagesStart: cursor.position,
      messagesLength: chunkSize,
      creationOrder: (flags & 0x04) !== 0,
    }
  }

  const cursor = new ByteCursor(bytes)
  const version = cursor.u8()

  if (version !== 1) {
    throw new Hdf5FormatError(
      `HDF5 object header version ${version.toString()} is not supported.`,
    )
  }

  cursor.skip(1)
  cursor.u16() // message count
  cursor.u32() // reference count
  const headerSize = cursor.u32()

  // Version 1 messages start 8-byte aligned, after 4 bytes of padding.
  return {
    version: 1,
    messagesStart: 16,
    messagesLength: headerSize,
    creationOrder: false,
  }
}

export interface Hdf5Continuation {
  readonly address: number
  readonly length: number
}

// The messages of one block of an object header: the first block's messages
// or a continuation block's (which in version 2 starts with "OCHK" and ends
// with a checksum).
export function parseObjectHeaderMessages(
  block: Uint8Array,
  prefix: Hdf5ObjectHeaderPrefix,
  sizes: Hdf5Sizes,
  continuation: boolean,
): {
  readonly messages: readonly Hdf5Message[]
  readonly continuations: readonly Hdf5Continuation[]
} {
  const messages: Hdf5Message[] = []
  const continuations: Hdf5Continuation[] = []
  let cursor: ByteCursor
  let end: number

  if (prefix.version === 1) {
    cursor = new ByteCursor(block, sizes)
    end = block.byteLength
  } else if (continuation) {
    cursor = new ByteCursor(block, sizes)
    cursor.signature('OCHK', 'object header continuation block')
    end = block.byteLength - 4
  } else {
    cursor = new ByteCursor(block, sizes)
    end = block.byteLength
  }

  const messageHeaderBytes = prefix.version === 1 ? 8 : prefix.creationOrder ? 6 : 4

  while (end - cursor.position >= messageHeaderBytes) {
    let type: number
    let size: number
    let flags: number

    if (prefix.version === 1) {
      type = cursor.u16()
      size = cursor.u16()
      flags = cursor.u8()
      cursor.skip(3)
    } else {
      type = cursor.u8()
      size = cursor.u16()
      flags = cursor.u8()

      if (prefix.creationOrder) {
        cursor.skip(2)
      }
    }

    if (cursor.position + size > end) {
      break
    }

    const data = cursor.take(size)

    if (type === MESSAGE_CONTINUATION) {
      const reader = new ByteCursor(data, sizes)
      continuations.push({
        address: reader.requiredOffset('object header continuation'),
        length: reader.length(),
      })
    } else if (type !== 0) {
      messages.push({ type, flags, data })
    }
  }

  return { messages, continuations }
}

// A message stored elsewhere and shared (a committed datatype): the address of
// the object header that holds it. Messages in the file's shared message heap
// are not read.
export function parseSharedMessageAddress(data: Uint8Array, sizes: Hdf5Sizes): number {
  const cursor = new ByteCursor(data, sizes)
  const version = cursor.u8()
  const type = cursor.u8()

  if (version === 1) {
    cursor.skip(6)
    return cursor.requiredOffset('shared message')
  }

  if (version === 2 || (version === 3 && type === 2)) {
    return cursor.requiredOffset('shared message')
  }

  throw new Hdf5FormatError('HDF5 messages in a shared message heap are not supported.')
}

export const MESSAGE_FLAG_SHARED = 0x02

// --- Dataspace ----------------------------------------------------------------

export interface Hdf5Dataspace {
  readonly dims: readonly number[]
  readonly maxDims?: readonly number[]
}

export function parseDataspace(data: Uint8Array, sizes: Hdf5Sizes): Hdf5Dataspace {
  const cursor = new ByteCursor(data, sizes)
  const version = cursor.u8()
  const rank = cursor.u8()
  const flags = cursor.u8()

  if (version === 1) {
    cursor.skip(5)
  } else if (version === 2) {
    const type = cursor.u8()

    if (type === 2) {
      return { dims: [] }
    }
  } else {
    throw new Hdf5FormatError(
      `HDF5 dataspace version ${version.toString()} is not supported.`,
    )
  }

  const dims = Array.from({ length: rank }, () => cursor.length())

  if ((flags & 0x01) === 0) {
    return { dims }
  }

  // Unlimited dimensions are all bits set, which reads as too large.
  const maxDims = Array.from({ length: rank }, () => {
    try {
      return cursor.length()
    } catch {
      return Number.POSITIVE_INFINITY
    }
  })

  return { dims, maxDims }
}

// --- Datatype -----------------------------------------------------------------

export type Hdf5Datatype =
  | {
      readonly kind: 'integer'
      readonly size: number
      readonly signed: boolean
      readonly bigEndian: boolean
    }
  | { readonly kind: 'float'; readonly size: number; readonly bigEndian: boolean }
  | { readonly kind: 'string'; readonly size: number; readonly utf8: boolean }
  | { readonly kind: 'vlen-string'; readonly size: number; readonly utf8: boolean }
  | { readonly kind: 'other'; readonly size: number; readonly typeClass: number }

export function parseDatatype(data: Uint8Array): Hdf5Datatype {
  const cursor = new ByteCursor(data)
  const classAndVersion = cursor.u8()
  const typeClass = classAndVersion & 0x0f
  const bits0 = cursor.u8()
  const bits1 = cursor.u8()
  cursor.u8()
  const size = cursor.u32()

  if (typeClass === 0) {
    return {
      kind: 'integer',
      size,
      signed: (bits0 & 0x08) !== 0,
      bigEndian: (bits0 & 0x01) !== 0,
    }
  }

  if (typeClass === 1) {
    // Bits 0 and 6 give the byte order; VAX order is not read.
    if ((bits0 & 0x40) !== 0) {
      return { kind: 'other', size, typeClass }
    }

    return { kind: 'float', size, bigEndian: (bits0 & 0x01) !== 0 }
  }

  if (typeClass === 3) {
    return { kind: 'string', size, utf8: (bits0 >> 4) % 16 === 1 }
  }

  if (typeClass === 9 && (bits0 & 0x0f) === 1) {
    return { kind: 'vlen-string', size, utf8: (bits1 & 0x0f) === 1 }
  }

  return { kind: 'other', size, typeClass }
}

// --- Fill value -----------------------------------------------------------------

// The fill value's bytes, or undefined when the dataset leaves it to the
// library's default (zero).
export function parseFillValue(type: number, data: Uint8Array): Uint8Array | undefined {
  const cursor = new ByteCursor(data)

  if (type === MESSAGE_FILL_VALUE_OLD) {
    const size = cursor.u32()
    return size === 0 ? undefined : cursor.take(size)
  }

  const version = cursor.u8()

  if (version === 1 || version === 2) {
    cursor.skip(2) // allocation and write times
    const defined = cursor.u8()

    if (version === 2 && defined === 0) {
      return undefined
    }

    const size = cursor.u32()
    return size === 0 ? undefined : cursor.take(size)
  }

  if (version === 3) {
    const flags = cursor.u8()

    if ((flags & 0x20) === 0) {
      return undefined
    }

    const size = cursor.u32()
    return size === 0 ? undefined : cursor.take(size)
  }

  return undefined
}

// --- Layout -------------------------------------------------------------------

export type Hdf5ChunkIndex =
  | { readonly kind: 'btree-v1'; readonly address: number }
  | {
      readonly kind: 'single'
      readonly address: number
      // Set when the chunk is filtered.
      readonly filteredSize?: number
      readonly filterMask?: number
    }
  | { readonly kind: 'implicit'; readonly address: number }
  | { readonly kind: 'fixed-array'; readonly address: number }
  | { readonly kind: 'unsupported'; readonly name: string }

export type Hdf5Layout =
  | { readonly kind: 'compact'; readonly data: Uint8Array }
  | {
      readonly kind: 'contiguous'
      readonly address: number | undefined
      readonly size: number
    }
  | {
      readonly kind: 'chunked'
      // Chunk dimensions, without the element size the message adds.
      readonly chunkDims: readonly number[]
      // Undefined until a chunk is written.
      readonly index: Hdf5ChunkIndex | undefined
      // Chunks that reach past the dataset's edge are stored unfiltered.
      readonly unfilteredEdgeChunks?: boolean
    }
  | { readonly kind: 'unsupported'; readonly name: string }

export function parseLayout(data: Uint8Array, sizes: Hdf5Sizes): Hdf5Layout {
  const cursor = new ByteCursor(data, sizes)
  const version = cursor.u8()

  if (version < 3 || version > 4) {
    throw new Hdf5FormatError(
      `HDF5 layout message version ${version.toString()} is not supported.`,
    )
  }

  const layoutClass = cursor.u8()

  if (layoutClass === 0) {
    return { kind: 'compact', data: cursor.take(cursor.u16()) }
  }

  if (layoutClass === 1) {
    const address = cursor.offset()
    return { kind: 'contiguous', address, size: cursor.length() }
  }

  if (layoutClass !== 2) {
    return {
      kind: 'unsupported',
      name: layoutClass === 3 ? 'virtual' : `class ${layoutClass.toString()}`,
    }
  }

  if (version === 3) {
    const dimensionality = cursor.u8()
    const address = cursor.offset()
    const dims = Array.from({ length: dimensionality }, () => cursor.u32())

    return {
      kind: 'chunked',
      chunkDims: dims.slice(0, -1),
      index: address === undefined ? undefined : { kind: 'btree-v1', address },
    }
  }

  const flags = cursor.u8()
  const dimensionality = cursor.u8()
  const dimBytes = cursor.u8()
  const dims = Array.from({ length: dimensionality }, () => cursor.uint(dimBytes))
  const indexType = cursor.u8()
  let index: Hdf5ChunkIndex | undefined

  if (indexType === 1) {
    let filteredSize: number | undefined
    let filterMask: number | undefined

    if ((flags & 0x02) !== 0) {
      filteredSize = cursor.length()
      filterMask = cursor.u32()
    }

    const address = cursor.offset()
    index =
      address === undefined
        ? undefined
        : {
            kind: 'single',
            address,
            ...(filteredSize === undefined ? {} : { filteredSize }),
            ...(filterMask === undefined ? {} : { filterMask }),
          }
  } else if (indexType === 2) {
    const address = cursor.offset()
    index = address === undefined ? undefined : { kind: 'implicit', address }
  } else if (indexType === 3) {
    cursor.skip(1) // page bits, which the header repeats
    const address = cursor.offset()
    index = address === undefined ? undefined : { kind: 'fixed-array', address }
  } else {
    index = {
      kind: 'unsupported',
      name:
        indexType === 4
          ? 'extensible array'
          : indexType === 5
            ? 'version 2 B-tree'
            : `type ${indexType.toString()}`,
    }
  }

  return {
    kind: 'chunked',
    chunkDims: dims.slice(0, -1),
    index,
    ...((flags & 0x01) === 0 ? {} : { unfilteredEdgeChunks: true }),
  }
}

// --- Filter pipeline ----------------------------------------------------------

export interface Hdf5Filter {
  readonly id: number
  readonly name?: string
  readonly flags: number
  readonly clientData: readonly number[]
}

export const FILTER_DEFLATE = 1
export const FILTER_SHUFFLE = 2
export const FILTER_FLETCHER32 = 3
export const FILTER_SZIP = 4
export const FILTER_NBIT = 5
export const FILTER_SCALEOFFSET = 6
// A plugin filter in the HDF Group's registry (H5Zzstd, hdf5plugin.Zstd):
// each chunk one or more Zstandard frames.
export const FILTER_ZSTD = 32015

export function parseFilterPipeline(data: Uint8Array): readonly Hdf5Filter[] {
  const cursor = new ByteCursor(data)
  const version = cursor.u8()
  const count = cursor.u8()

  if (version === 1) {
    cursor.skip(6)
  } else if (version !== 2) {
    throw new Hdf5FormatError(
      `HDF5 filter pipeline version ${version.toString()} is not supported.`,
    )
  }

  return Array.from({ length: count }, () => {
    const id = cursor.u16()
    const nameLength = version === 1 || id >= 256 ? cursor.u16() : 0
    const flags = cursor.u16()
    const valueCount = cursor.u16()
    let name: string | undefined

    if (nameLength > 0) {
      const raw = cursor.take(version === 1 ? Math.ceil(nameLength / 8) * 8 : nameLength)
      const end = raw.indexOf(0)
      name = String.fromCharCode(...raw.subarray(0, end < 0 ? raw.length : end))
    }

    const clientData = Array.from({ length: valueCount }, () => cursor.u32())

    if (version === 1 && valueCount % 2 === 1) {
      cursor.skip(4)
    }

    return { id, ...(name === undefined ? {} : { name }), flags, clientData }
  })
}

// --- Groups ---------------------------------------------------------------------

export function parseSymbolTableMessage(
  data: Uint8Array,
  sizes: Hdf5Sizes,
): Hdf5SymbolTable {
  const cursor = new ByteCursor(data, sizes)
  return {
    btree: cursor.requiredOffset('group B-tree'),
    heap: cursor.requiredOffset('group heap'),
  }
}

export type Hdf5Link =
  | { readonly kind: 'hard'; readonly name: string; readonly address: number }
  | { readonly kind: 'soft'; readonly name: string; readonly path: string }
  | {
      readonly kind: 'external'
      readonly name: string
      readonly file: string
      readonly path: string
    }

export function parseLinkMessage(data: Uint8Array, sizes: Hdf5Sizes): Hdf5Link {
  const cursor = new ByteCursor(data, sizes)
  const version = cursor.u8()

  if (version !== 1) {
    throw new Hdf5FormatError(
      `HDF5 link message version ${version.toString()} is not supported.`,
    )
  }

  const flags = cursor.u8()
  const linkType = (flags & 0x08) !== 0 ? cursor.u8() : 0

  if ((flags & 0x04) !== 0) {
    cursor.skip(8) // creation order
  }

  if ((flags & 0x10) !== 0) {
    cursor.skip(1) // name character set
  }

  const nameLength = cursor.uint(1 << (flags & 0x03))
  const name = utf8(cursor.take(nameLength))

  if (linkType === 0) {
    return { kind: 'hard', name, address: cursor.requiredOffset('link') }
  }

  if (linkType === 1) {
    return { kind: 'soft', name, path: utf8(cursor.take(cursor.u16())) }
  }

  if (linkType === 64) {
    const value = cursor.take(cursor.u16())
    const parts = value.subarray(1)
    const split = parts.indexOf(0)
    const file = utf8(parts.subarray(0, split < 0 ? parts.length : split))
    const rest = split < 0 ? new Uint8Array() : parts.subarray(split + 1)
    const end = rest.indexOf(0)
    return {
      kind: 'external',
      name,
      file,
      path: utf8(rest.subarray(0, end < 0 ? rest.length : end)),
    }
  }

  throw new Hdf5FormatError(`HDF5 link type ${linkType.toString()} is not supported.`)
}

// Whether a link info message puts the group's links in dense storage.
export function linkInfoIsDense(data: Uint8Array, sizes: Hdf5Sizes): boolean {
  const cursor = new ByteCursor(data, sizes)
  cursor.u8() // version
  const flags = cursor.u8()

  if ((flags & 0x01) !== 0) {
    cursor.skip(8) // maximum creation index
  }

  return cursor.offset() !== undefined
}

// --- Version 1 B-trees ----------------------------------------------------------

export interface Hdf5BtreeV1ChunkKey {
  readonly size: number
  readonly filterMask: number
  // Element offsets of the chunk, one per dataset dimension.
  readonly offsets: readonly number[]
}

export type Hdf5BtreeV1Node =
  | {
      readonly type: 0
      readonly level: number
      // Local heap offsets of names; entries + 1 of them.
      readonly keys: readonly number[]
      readonly children: readonly number[]
    }
  | {
      readonly type: 1
      readonly level: number
      readonly keys: readonly Hdf5BtreeV1ChunkKey[]
      readonly children: readonly number[]
    }

// Bytes a node with `entries` entries takes; `rank` is the chunked dataset's
// rank, for chunk nodes.
export function btreeV1NodeByteLength(
  type: 0 | 1,
  entries: number,
  sizes: Hdf5Sizes,
  rank: number,
): number {
  const keyBytes = type === 0 ? sizes.lengths : 8 + 8 * (rank + 1)
  return 8 + 2 * sizes.offsets + entries * (keyBytes + sizes.offsets) + keyBytes
}

export function btreeV1NodeHeaderByteLength(sizes: Hdf5Sizes): number {
  return 8 + 2 * sizes.offsets
}

export function parseBtreeV1NodeEntries(bytes: Uint8Array): number {
  const cursor = new ByteCursor(bytes)
  cursor.signature('TREE', 'B-tree node')
  cursor.skip(2)
  return cursor.u16()
}

export function parseBtreeV1Node(
  bytes: Uint8Array,
  sizes: Hdf5Sizes,
  rank: number,
): Hdf5BtreeV1Node {
  const cursor = new ByteCursor(bytes, sizes)
  cursor.signature('TREE', 'B-tree node')
  const type = cursor.u8()
  const level = cursor.u8()
  const entries = cursor.u16()
  cursor.offset() // left sibling
  cursor.offset() // right sibling

  if (type === 0) {
    const keys: number[] = []
    const children: number[] = []

    for (let index = 0; index < entries; index += 1) {
      keys.push(cursor.length())
      children.push(cursor.requiredOffset('B-tree child'))
    }

    keys.push(cursor.length())
    return { type, level, keys, children }
  }

  if (type === 1) {
    const readKey = (): Hdf5BtreeV1ChunkKey => {
      const size = cursor.u32()
      const filterMask = cursor.u32()
      const offsets = Array.from({ length: rank + 1 }, () => cursor.uint(8))
      return { size, filterMask, offsets: offsets.slice(0, rank) }
    }
    const keys: Hdf5BtreeV1ChunkKey[] = []
    const children: number[] = []

    for (let index = 0; index < entries; index += 1) {
      keys.push(readKey())
      children.push(cursor.requiredOffset('B-tree child'))
    }

    keys.push(readKey())
    return { type, level, keys, children }
  }

  throw new Hdf5FormatError(`HDF5 B-tree node type ${type.toString()} is not supported.`)
}

export interface Hdf5SymbolNodeEntry {
  readonly nameOffset: number
  readonly objectHeader: number
}

export function symbolNodeByteLength(entries: number, sizes: Hdf5Sizes): number {
  return 8 + entries * symbolTableEntryLength(sizes)
}

export function parseSymbolNode(
  bytes: Uint8Array,
  sizes: Hdf5Sizes,
): readonly Hdf5SymbolNodeEntry[] {
  const cursor = new ByteCursor(bytes, sizes)
  cursor.signature('SNOD', 'symbol table node')
  cursor.skip(2)
  const count = cursor.u16()

  return Array.from({ length: count }, () => {
    const entry = parseSymbolTableEntry(cursor)
    return { nameOffset: entry.nameOffset, objectHeader: entry.objectHeader }
  })
}

export function parseSymbolNodeCount(bytes: Uint8Array): number {
  const cursor = new ByteCursor(bytes)
  cursor.signature('SNOD', 'symbol table node')
  cursor.skip(2)
  return cursor.u16()
}

// --- Heaps ------------------------------------------------------------------------

export interface Hdf5LocalHeap {
  readonly dataSize: number
  readonly dataAddress: number
}

export function localHeapByteLength(sizes: Hdf5Sizes): number {
  return 8 + 2 * sizes.lengths + sizes.offsets
}

export function parseLocalHeap(bytes: Uint8Array, sizes: Hdf5Sizes): Hdf5LocalHeap {
  const cursor = new ByteCursor(bytes, sizes)
  cursor.signature('HEAP', 'local heap')
  cursor.skip(4)
  const dataSize = cursor.length()
  cursor.length() // free list
  return { dataSize, dataAddress: cursor.requiredOffset('local heap data') }
}

// The null-terminated name at `offset` of a local heap's data segment.
export function heapName(data: Uint8Array, offset: number): Uint8Array {
  const end = data.indexOf(0, offset)
  return data.subarray(offset, end < 0 ? data.length : end)
}

export interface Hdf5GlobalHeapId {
  readonly collection: number
  readonly index: number
}

export function parseVlenReference(
  data: Uint8Array,
  sizes: Hdf5Sizes,
): Hdf5GlobalHeapId & { readonly length: number } {
  const cursor = new ByteCursor(data, sizes)
  const length = cursor.u32()
  return { length, collection: cursor.requiredOffset('global heap'), index: cursor.u32() }
}

export function globalHeapCollectionSize(bytes: Uint8Array, sizes: Hdf5Sizes): number {
  const cursor = new ByteCursor(bytes, sizes)
  cursor.signature('GCOL', 'global heap')
  cursor.skip(4)
  return cursor.length()
}

export function parseGlobalHeapObject(
  collection: Uint8Array,
  sizes: Hdf5Sizes,
  index: number,
): Uint8Array | undefined {
  const cursor = new ByteCursor(collection, sizes)
  cursor.signature('GCOL', 'global heap')
  cursor.skip(4)
  cursor.length()

  while (cursor.remaining >= 8 + sizes.lengths) {
    const objectIndex = cursor.u16()
    cursor.skip(6)
    const size = cursor.length()

    if (objectIndex === 0) {
      return undefined
    }

    if (objectIndex === index) {
      return cursor.take(size)
    }

    cursor.skip(Math.min(cursor.remaining, Math.ceil(size / 8) * 8))
  }

  return undefined
}

// --- Attributes -------------------------------------------------------------------

export interface Hdf5Attribute {
  readonly name: string
  readonly datatype: Hdf5Datatype
  readonly datatypeShared: boolean
  readonly dataspace: Hdf5Dataspace
  readonly data: Uint8Array
}

export function parseAttribute(data: Uint8Array, sizes: Hdf5Sizes): Hdf5Attribute {
  const cursor = new ByteCursor(data, sizes)
  const version = cursor.u8()
  const flags = version === 1 ? (cursor.skip(1), 0) : cursor.u8()
  const nameSize = cursor.u16()
  const datatypeSize = cursor.u16()
  const dataspaceSize = cursor.u16()

  if (version === 3) {
    cursor.skip(1) // name character set
  } else if (version !== 1 && version !== 2) {
    throw new Hdf5FormatError(
      `HDF5 attribute message version ${version.toString()} is not supported.`,
    )
  }

  const padded = (size: number) => (version === 1 ? Math.ceil(size / 8) * 8 : size)
  const nameBytes = cursor.take(padded(nameSize))
  const nameEnd = nameBytes.indexOf(0)
  const name = utf8(nameBytes.subarray(0, nameEnd < 0 ? nameSize : nameEnd))
  const datatypeShared = (flags & 0x01) !== 0
  const datatypeBytes = cursor.take(padded(datatypeSize))
  const dataspace = parseDataspace(cursor.take(padded(dataspaceSize)), sizes)

  return {
    name,
    datatype: datatypeShared
      ? { kind: 'other', size: 0, typeClass: -1 }
      : parseDatatype(datatypeBytes),
    datatypeShared,
    dataspace,
    data: cursor.bytes.subarray(cursor.position),
  }
}

// --- Fixed arrays -------------------------------------------------------------------

export interface Hdf5FixedArrayHeader {
  readonly filtered: boolean
  readonly entryBytes: number
  readonly pageBits: number
  readonly entries: number
  readonly dataBlock: number | undefined
}

export function fixedArrayHeaderByteLength(sizes: Hdf5Sizes): number {
  return 4 + 4 + sizes.lengths + sizes.offsets + 4
}

export function parseFixedArrayHeader(
  bytes: Uint8Array,
  sizes: Hdf5Sizes,
): Hdf5FixedArrayHeader {
  const cursor = new ByteCursor(bytes, sizes)
  cursor.signature('FAHD', 'fixed array header')
  cursor.u8() // version
  const clientId = cursor.u8()
  const entryBytes = cursor.u8()
  const pageBits = cursor.u8()
  const entries = cursor.length()
  const dataBlock = cursor.offset()

  return { filtered: clientId === 1, entryBytes, pageBits, entries, dataBlock }
}

export interface Hdf5FixedArrayLayout {
  // Entries per page, when the data block is paged.
  readonly pageEntries: number | undefined
  readonly pages: number
  // From the data block's address to its first entry (unpaged) or first page.
  readonly entriesStart: number
  // Bytes of a full page: its entries and checksum.
  readonly pageBytes: number
}

export function fixedArrayLayout(
  header: Hdf5FixedArrayHeader,
  sizes: Hdf5Sizes,
): Hdf5FixedArrayLayout {
  const pageEntries = 2 ** header.pageBits
  const paged = header.entries > pageEntries
  const pages = paged ? Math.ceil(header.entries / pageEntries) : 0
  const prefix = 4 + 2 + sizes.offsets

  return paged
    ? {
        pageEntries,
        pages,
        entriesStart: prefix + Math.ceil(pages / 8) + 4,
        pageBytes: pageEntries * header.entryBytes + 4,
      }
    : { pageEntries: undefined, pages: 0, entriesStart: prefix, pageBytes: 0 }
}

// Whether a page of a paged data block was written; `bitmap` starts at the
// data block's bitmap. Bits are read from the most significant.
export function fixedArrayPageInitialized(bitmap: Uint8Array, page: number): boolean {
  const byte = bitmap[Math.floor(page / 8)] ?? 0
  return (byte & (0x80 >> (page % 8))) !== 0
}

export interface Hdf5ChunkEntry {
  readonly address: number | undefined
  readonly size?: number
  readonly filterMask?: number
}

export function parseFixedArrayEntry(
  bytes: Uint8Array,
  header: Hdf5FixedArrayHeader,
  sizes: Hdf5Sizes,
): Hdf5ChunkEntry {
  const cursor = new ByteCursor(bytes, sizes)
  const address = cursor.offset()

  if (!header.filtered) {
    return { address }
  }

  const size = cursor.uint(header.entryBytes - sizes.offsets - 4)
  return { address, size, filterMask: cursor.u32() }
}

// --- Text -----------------------------------------------------------------------------

const utf8Decoder = new TextDecoder()

function utf8(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes)
}

export function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const length = Math.min(left.length, right.length)

  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)

    if (difference !== 0) {
      return difference
    }
  }

  return left.length - right.length
}
