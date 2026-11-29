// Nikon's "CLx Lite variant": the binary key-value encoding of the metadata
// chunks of ND2 files from version 3.0 (ImageAttributesLV!, ImageMetadataLV!,
// ImageMetadataSeqLV|0!). Each item is a type byte, the name's length in
// UTF-16 code units (its terminator included), the name, and the value. A
// level holds a number of items followed by a table of their offsets. The
// layout follows the open-source `nd2` Python reader (BSD-3-Clause).

export type Nd2Value =
  boolean | number | string | Uint8Array | Nd2Record | readonly Nd2Value[]

export interface Nd2Record {
  readonly [name: string]: Nd2Value
}

const TYPE_BOOL = 1
const TYPE_INT32 = 2
const TYPE_UINT32 = 3
const TYPE_INT64 = 4
const TYPE_UINT64 = 5
const TYPE_DOUBLE = 6
const TYPE_VOID_POINTER = 7
const TYPE_STRING = 8
const TYPE_BYTE_ARRAY = 9
const TYPE_LEVEL = 11
// 'L': the rest of the stream, after 10 more bytes, is zlib-compressed.
const TYPE_COMPRESSED = 76

const utf16 = new TextDecoder('utf-16le')

// The most a compressed Lite variant chunk may inflate to. The metadata
// chunks are read up to 64 MiB compressed and compress some tens of times, so
// this holds any real file's, and no compressed remainder runs away from it
// (deflate reaches 1032:1).
export const ND2_MAX_INFLATED_METADATA_BYTES = 256 * 1024 * 1024

// Decodes a Lite variant chunk's data into records. Items with empty names,
// such as a level's list entries, come back as arrays; a name that repeats
// keeps every value, in order, as an array.
export async function decodeNd2LiteVariant(bytes: Uint8Array): Promise<Nd2Record> {
  const items = await readItems(bytes, Number.POSITIVE_INFINITY)
  return nd2ItemsRecord(items)
}

// A named value of a level, before levels become records or lists.
export interface Nd2Item {
  readonly name: string
  readonly value: Nd2Value
}

async function readItems(bytes: Uint8Array, count: number): Promise<Nd2Item[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const items: Nd2Item[] = []
  let position = 0

  while (items.length < count && position + 2 <= bytes.byteLength) {
    const start = position
    const type = view.getUint8(position)
    const nameLength = view.getUint8(position + 1)
    position += 2

    if (type === TYPE_COMPRESSED) {
      const inflated = await inflateNd2Zlib(
        bytes.subarray(position + 10),
        ND2_MAX_INFLATED_METADATA_BYTES,
      )
      items.push(...(await readItems(inflated, Number.POSITIVE_INFINITY)))
      return items
    }

    const name = utf16.decode(bytes.subarray(position, position + nameLength * 2))
    position += nameLength * 2
    // The name's terminator.
    const itemName = name.endsWith('\0') ? name.slice(0, -1) : name

    switch (type) {
      case TYPE_BOOL:
        items.push({ name: itemName, value: view.getUint8(position) !== 0 })
        position += 1
        break
      case TYPE_INT32:
        items.push({ name: itemName, value: view.getInt32(position, true) })
        position += 4
        break
      case TYPE_UINT32:
        items.push({ name: itemName, value: view.getUint32(position, true) })
        position += 4
        break
      case TYPE_INT64:
        items.push({ name: itemName, value: Number(view.getBigInt64(position, true)) })
        position += 8
        break
      case TYPE_UINT64:
      case TYPE_VOID_POINTER:
        items.push({ name: itemName, value: Number(view.getBigUint64(position, true)) })
        position += 8
        break
      case TYPE_DOUBLE:
        items.push({ name: itemName, value: view.getFloat64(position, true) })
        position += 8
        break
      case TYPE_STRING: {
        let end = position

        while (end + 1 < bytes.byteLength && view.getUint16(end, true) !== 0) {
          end += 2
        }

        items.push({ name: itemName, value: utf16.decode(bytes.subarray(position, end)) })
        position = end + 2
        break
      }
      case TYPE_BYTE_ARRAY: {
        const length = Number(view.getBigUint64(position, true))
        position += 8
        const raw = bytes.slice(position, position + length)
        position += length
        items.push({ name: itemName, value: await byteArrayValue(raw) })
        break
      }
      case TYPE_LEVEL: {
        const itemCount = view.getUint32(position, true)
        // From the start of the item.
        const length = Number(view.getBigUint64(position + 4, true))
        position += 12
        const inner = await readItems(bytes.subarray(position, start + length), itemCount)
        // The offsets table that follows the level's items.
        position = start + length + itemCount * 8
        items.push({ name: itemName, value: nd2LevelValue(inner) })
        break
      }
      default:
        throw new Error(`Unknown ND2 metadata item type ${type.toString()}.`)
    }
  }

  return items
}

// Byte arrays sometimes hold Lite variant data of their own. A plain array,
// such as a list of valid flags (`pItemValid`), has a short name length in
// its second byte and stays as bytes.
async function byteArrayValue(raw: Uint8Array): Promise<Nd2Value> {
  const type = raw[0] ?? 0
  const nameLength = raw[1] ?? 0

  if (
    raw.byteLength >= 4 &&
    (type === TYPE_COMPRESSED ||
      (type >= TYPE_BOOL && type <= TYPE_LEVEL && nameLength >= 2))
  ) {
    try {
      const record = nd2ItemsRecord(await readItems(raw, Number.POSITIVE_INFINITY))

      if (Object.keys(record).length > 0) {
        return record
      }
    } catch {
      // Not Lite variant data after all.
    }
  }

  return raw
}

// A level whose items have no names is a list.
export function nd2LevelValue(items: readonly Nd2Item[]): Nd2Value {
  if (items.length > 0 && items.every((item) => item.name === '')) {
    return items.map((item) => item.value)
  }

  return nd2ItemsRecord(items)
}

export function nd2ItemsRecord(items: readonly Nd2Item[]): Nd2Record {
  const record: Record<string, Nd2Value> = {}
  const lists = new Map<string, Nd2Value[]>()

  for (const { name, value } of items) {
    const list = lists.get(name)

    if (list !== undefined) {
      list.push(value)
    } else if (name === '' || Object.hasOwn(record, name)) {
      const values = name === '' ? [value] : [record[name] as Nd2Value, value]
      lists.set(name, values)
      record[name] = values
    } else {
      record[name] = value
    }
  }

  return record
}

// A zlib stream that inflates past the size its reader expects of it.
export class Nd2InflateLimitError extends Error {
  readonly maxBytes: number

  constructor(maxBytes: number) {
    super(
      `The compressed data inflates to more than the ${maxBytes.toLocaleString()} bytes expected.`,
    )
    this.name = 'Nd2InflateLimitError'
    this.maxBytes = maxBytes
  }
}

// Inflates a zlib stream, which must end where `bytes` do, to at most
// `maxBytes`: past that it stops inflating and throws Nd2InflateLimitError, so
// a stream that claims to be small cannot grow without end.
export async function inflateNd2Zlib(
  bytes: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  const body = new Response(bytes.slice()).body

  if (body === null) {
    return new Uint8Array()
  }

  const reader = body.pipeThrough(new DecompressionStream('deflate')).getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  for (;;) {
    const { done, value } = (await reader.read()) as ReadableStreamReadResult<Uint8Array>

    if (done) {
      break
    }

    total += value.byteLength

    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Nd2InflateLimitError(maxBytes)
    }

    chunks.push(value)
  }

  const inflated = new Uint8Array(total)
  let offset = 0

  for (const chunk of chunks) {
    inflated.set(chunk, offset)
    offset += chunk.byteLength
  }

  return inflated
}

// A record's field, when it is a record.
export function nd2RecordField(
  value: Nd2Value | undefined,
  name: string,
): Nd2Record | undefined {
  const field = isNd2Record(value) ? value[name] : undefined
  return isNd2Record(field) ? field : undefined
}

export function isNd2Record(value: Nd2Value | undefined): value is Nd2Record {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array)
  )
}

// A level's entries: the items of a list, or the values of a record (whose
// keys name its entries, such as `a0`, `a1`).
export function nd2Entries(value: Nd2Value | undefined): readonly Nd2Value[] {
  if (Array.isArray(value)) {
    return value as readonly Nd2Value[]
  }

  return isNd2Record(value) ? Object.values(value) : []
}

export function nd2Number(value: Nd2Value | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function nd2String(value: Nd2Value | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}
