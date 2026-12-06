import { datasetFetch } from '../data/datasetFetch'
import { retryingFetch } from '../data/fetchRetry'
import {
  readZipDirectory,
  readZipEntry,
  ZIP_METHOD_STORED,
  type ZipEntry,
} from '../data/zipArchive'
import {
  blobByteSource,
  blobFetcher,
  memoryByteSource,
  partByteSource,
  urlByteSource,
  withKnownStart,
  type NpyByteSource,
} from './npyByteSource'
import {
  npyDtype,
  npyDtypeName,
  NpyFormatError,
  npyHeaderByteLength,
  NPY_MAX_HEADER_BYTES,
  NPY_PREAMBLE_BYTES,
  parseNpyHeader,
  type NpyDtype,
  type NpyHeader,
} from './npyFormat'
import { PickleArray, PickleBytes, readPickle, type PickleValue } from './npyPickle'

// The label mask a NumPy file holds: a `.npy` array, the `masks` of
// Cellpose's `_seg.npy` (a pickled dict), or an array of an `.npz` archive.
// An archive's array, or a dict's other than `masks`, is named by
// `#array=<name>` after the URL; without one, the archive's only array that
// can be a mask is read.

export interface NpyMaskArray {
  readonly source: NpyByteSource
  // Where the array's bytes start in `source`.
  readonly dataOffset: number
  readonly dtype: NpyDtype
  // Axes of length one dropped: depth is 1 for a 2D mask.
  readonly depth: number
  readonly height: number
  readonly width: number
  // Columns, not rows, are contiguous (a 2D mask only).
  readonly fortranOrder: boolean
  // The array's name in an archive or dict; undefined for a plain `.npy`.
  readonly name?: string
  // Cellpose's `_seg.npy`, whose `masks` were read.
  readonly cellpose?: boolean
}

export interface OpenNpyMaskOptions {
  readonly signal?: AbortSignal
  readonly fetcher?: typeof fetch
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const
// Archives with more arrays than this are not searched for the mask; one is
// named instead.
const MAX_SEARCHED_MEMBERS = 64
// What is read of a member to know its dtype and shape: a header and some
// room, or a compressed member's start, which inflates to more than a
// header.
const MEMBER_START_BYTES = 4096
const LOCAL_HEADER_SIGNATURE = 0x04034b50
const LOCAL_HEADER_BYTES = 30
// Room for a local extra field longer than the central directory's.
const LOCAL_EXTRA_ALLOWANCE = 1024
// The most an `.npz` member saved compressed may inflate to: it is read
// whole, as a deflate stream cannot be read from the middle.
const MAX_INFLATED_MEMBER_BYTES = 1024 * 1024 * 1024
// Cellpose's `_seg.npy` names its label mask `masks`.
const CELLPOSE_MASKS_KEY = 'masks'

// The array named by `#array=` in a URL, if any.
export function npyArrayName(url: string): string | undefined {
  const hash = url.indexOf('#')

  if (hash < 0) {
    return undefined
  }

  const name = new URLSearchParams(url.slice(hash + 1)).get('array')
  return name === null || name === '' ? undefined : name
}

export async function openNpyMask(
  file: { readonly url: string; readonly file?: Blob },
  options: OpenNpyMaskOptions = {},
): Promise<NpyMaskArray> {
  const { signal } = options
  const picked = file.file
  // The zip reader retries on its own; the array's reads retry here.
  const fetcher =
    picked === undefined ? (options.fetcher ?? datasetFetch) : blobFetcher(picked)
  const url = picked === undefined ? file.url.replace(/#.*$/, '') : file.url
  const arrayName = picked === undefined ? npyArrayName(file.url) : undefined
  const source =
    picked === undefined
      ? await urlByteSource(url, retryingFetch({ fetcher }), signal)
      : blobByteSource(picked)
  const magic = await source.read(
    0,
    Math.min(source.byteLength, NPY_PREAMBLE_BYTES),
    signal,
  )

  if (ZIP_MAGIC.every((byte, index) => magic[index] === byte)) {
    return openNpzMask(url, source, fetcher, arrayName, signal)
  }

  return openNpyFileMask(source, arrayName, signal)
}

async function openNpyFileMask(
  source: NpyByteSource,
  arrayName: string | undefined,
  signal: AbortSignal | undefined,
  memberName?: string,
): Promise<NpyMaskArray> {
  const header = await readNpyHeader(source, signal)

  if (header.descr !== '|O') {
    return maskArray(source, header, memberName === undefined ? {} : { name: memberName })
  }

  // An object array: a pickle, such as Cellpose's dict.
  const value = unwrapObjectArray(await readPickle(source, header.dataOffset, signal))

  if (value instanceof PickleArray) {
    return pickledMaskArray(source, value, memberName)
  }

  if (!(value instanceof Map)) {
    throw new NpyFormatError(
      'The .npy file holds a pickled Python object that is neither an array nor a dict of arrays.',
    )
  }

  const arrays = new Map<string, PickleArray>()

  for (const [key, entry] of value) {
    if (typeof key === 'string' && entry instanceof PickleArray) {
      arrays.set(key, entry)
    }
  }

  const named =
    arrayName ?? (arrays.has(CELLPOSE_MASKS_KEY) ? CELLPOSE_MASKS_KEY : undefined)

  if (named !== undefined) {
    const chosen = arrays.get(named)

    if (chosen === undefined) {
      throw new NpyFormatError(
        `The .npy file's dict has no array named "${named}"; its arrays are ${listNames(arrays.keys())}.`,
      )
    }

    return {
      ...pickledMaskArray(source, chosen, named),
      ...(arrayName === undefined ? { cellpose: true } : {}),
    }
  }

  const candidates = [...arrays].filter(([, array]) => couldBeMask(pickledShape(array)))
  const only = candidates.length === 1 ? candidates[0] : undefined

  if (only !== undefined) {
    return pickledMaskArray(source, only[1], only[0])
  }

  throw new NpyFormatError(
    candidates.length === 0
      ? `The .npy file's dict holds no integer array of two or three dimensions to read as a mask (${arrays.size === 0 ? 'it holds no arrays' : `its arrays are ${listNames(arrays.keys())}`}).`
      : `The .npy file's dict holds ${candidates.length.toString()} arrays that could be masks (${listNames(candidates.map(([name]) => name))}): add #array=<name> to its address to choose one.`,
  )
}

// `archive` reads the archive's bytes; the zip reader lists it through
// `fetcher`.
async function openNpzMask(
  url: string,
  archive: NpyByteSource,
  fetcher: typeof fetch,
  arrayName: string | undefined,
  signal: AbortSignal | undefined,
): Promise<NpyMaskArray> {
  const zipOptions = { fetcher, ...(signal === undefined ? {} : { signal }) }
  const directory = await readZipDirectory(url, zipOptions)
  const members = new Map<string, ZipEntry>()

  for (const entry of directory.entries.values()) {
    if (/\.npy$/i.test(entry.name)) {
      members.set(entry.name.replace(/\.npy$/i, ''), entry)
    }
  }

  if (members.size === 0) {
    throw new NpyFormatError('The .npz archive holds no .npy arrays.')
  }

  // Each member's first bytes, read once, with its local header.
  const starts = new Map<ZipEntry, Promise<MemberStart>>()
  const startOf = (entry: ZipEntry) => {
    let start = starts.get(entry)
    if (start === undefined) {
      start = readMemberStart(archive, entry, signal)
      starts.set(entry, start)
    }
    return start
  }
  // A stored member is read in place; a compressed one is inflated whole.
  const open = async (name: string, entry: ZipEntry) => {
    const source =
      entry.method === ZIP_METHOD_STORED
        ? storedMemberSource(archive, entry, await startOf(entry))
        : memoryByteSource(
            await readZipEntry(url, entry, {
              ...zipOptions,
              maxBytes: MAX_INFLATED_MEMBER_BYTES,
            }),
          )
    return openNpyFileMask(source, undefined, signal, name)
  }

  if (arrayName !== undefined) {
    const entry = members.get(arrayName)

    if (entry === undefined) {
      throw new NpyFormatError(
        `The .npz archive has no array named "${arrayName}"; its arrays are ${listNames(members.keys())}.`,
      )
    }

    return open(arrayName, entry)
  }

  const [onlyName, onlyEntry] = members.size === 1 ? ([...members][0] ?? []) : []

  if (onlyName !== undefined && onlyEntry !== undefined) {
    return open(onlyName, onlyEntry)
  }

  if (members.size > MAX_SEARCHED_MEMBERS) {
    throw new NpyFormatError(
      `The .npz archive holds ${members.size.toLocaleString()} arrays: add #array=<name> to its address to choose the mask.`,
    )
  }

  const headers = await Promise.all(
    [...members].map(async ([name, entry]) => {
      const start = await startOf(entry)
      return {
        name,
        entry,
        header:
          entry.method === ZIP_METHOD_STORED
            ? await readNpyHeader(storedMemberSource(archive, entry, start), signal)
            : parseNpyHeader(await inflatedStart(start.bytes)),
      }
    }),
  )
  const candidates = headers.filter(
    ({ header }) =>
      header.descr !== '|O' && couldBeMask({ descr: header.descr, shape: header.shape }),
  )
  const only = candidates.length === 1 ? candidates[0] : undefined

  if (only !== undefined) {
    return open(only.name, only.entry)
  }

  const described = headers.map(
    ({ name, header }) =>
      `${name} (${npyDtypeName(header.descr)}, ${header.shape.join(' × ') || 'a scalar'})`,
  )

  throw new NpyFormatError(
    candidates.length === 0
      ? `The .npz archive holds no integer array of two or three dimensions to read as a mask: ${described.join(', ')}.`
      : `The .npz archive holds ${candidates.length.toString()} arrays that could be masks (${listNames(candidates.map(({ name }) => name))}): add #array=<name> to its address to choose one.`,
  )
}

interface MemberStart {
  // Where the member's bytes start in the archive.
  readonly dataStart: number
  // Its first stored bytes (compressed, for a compressed member).
  readonly bytes: Uint8Array
}

// A member's local header and first bytes, in one read: the local header's
// extra field may be longer than the central directory's, so room is left
// for it, and read again if that is not enough.
async function readMemberStart(
  archive: NpyByteSource,
  entry: ZipEntry,
  signal: AbortSignal | undefined,
): Promise<MemberStart> {
  const wanted = Math.min(entry.compressedSize, MEMBER_START_BYTES)
  const nameBytes = new TextEncoder().encode(entry.name).byteLength
  const offset = entry.localHeaderOffset
  const read = (length: number) =>
    archive.read(offset, Math.min(archive.byteLength, offset + length), signal)
  let bytes = await read(LOCAL_HEADER_BYTES + nameBytes + LOCAL_EXTRA_ALLOWANCE + wanted)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (
    bytes.byteLength < LOCAL_HEADER_BYTES ||
    view.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE
  ) {
    throw new NpyFormatError(`The .npz archive's ${entry.name} has no local header.`)
  }

  const headerBytes =
    LOCAL_HEADER_BYTES + view.getUint16(26, true) + view.getUint16(28, true)

  if (bytes.byteLength < headerBytes + wanted) {
    bytes = await read(headerBytes + wanted)
  }

  return {
    dataStart: offset + headerBytes,
    bytes: bytes.subarray(headerBytes, headerBytes + wanted),
  }
}

function storedMemberSource(
  archive: NpyByteSource,
  entry: ZipEntry,
  start: MemberStart,
): NpyByteSource {
  return withKnownStart(partByteSource(archive, start.dataStart, entry.size), start.bytes)
}

// The start of a compressed member, inflated as far as its first bytes go.
async function inflatedStart(compressed: Uint8Array): Promise<Uint8Array> {
  const { Inflate } = await import('fflate')
  const chunks: Uint8Array[] = []
  const inflate = new Inflate((chunk) => {
    chunks.push(chunk)
  })

  try {
    inflate.push(compressed, false)
  } catch {
    // A damaged stream inflates as far as it goes.
  }

  const inflated = new Uint8Array(
    chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0),
  )
  let offset = 0
  for (const chunk of chunks) {
    inflated.set(chunk, offset)
    offset += chunk.byteLength
  }

  return inflated
}

// The header from the first bytes, read again only when it is longer.
async function readNpyHeader(
  source: NpyByteSource,
  signal: AbortSignal | undefined,
): Promise<NpyHeader> {
  const first = await source.read(
    0,
    Math.min(source.byteLength, Math.max(source.knownBytes ?? 0, MEMBER_START_BYTES)),
    signal,
  )
  const length = npyHeaderByteLength(first)

  if (length > NPY_MAX_HEADER_BYTES) {
    throw new NpyFormatError(
      `The .npy header is ${length.toLocaleString()} bytes, longer than any array's.`,
    )
  }

  return parseNpyHeader(
    length <= first.byteLength
      ? first
      : await source.read(0, Math.min(source.byteLength, length), signal),
  )
}

function maskArray(
  source: NpyByteSource,
  header: Pick<NpyHeader, 'descr' | 'shape' | 'fortranOrder' | 'dataOffset'>,
  extra: { readonly name?: string },
): NpyMaskArray {
  const named = extra.name === undefined ? 'The array' : `The array "${extra.name}"`
  const dtype = npyDtype(header.descr)

  if (dtype === null) {
    throw new NpyFormatError(
      `${named} is ${npyDtypeName(header.descr)}; a mask holds integers (or bools or floats), one value a pixel.`,
    )
  }

  const axes = header.shape.filter((size) => size !== 1)

  if (header.shape.some((size) => size === 0)) {
    throw new NpyFormatError(`${named} is empty (shape ${shapeText(header.shape)}).`)
  }

  if (axes.length < 2 || axes.length > 3) {
    throw new NpyFormatError(
      `${named} has shape ${shapeText(header.shape)}; a mask has two dimensions (y, x), or three (z, y, x).`,
    )
  }

  if (header.fortranOrder && axes.length === 3) {
    throw new NpyFormatError(
      `${named} is a z-stack saved in Fortran order, whose planes are not stored one after another; save it in C order (np.ascontiguousarray).`,
    )
  }

  const [depth, height, width] = axes.length === 2 ? [1, ...axes] : axes
  const byteLength = (depth ?? 1) * (height ?? 1) * (width ?? 1) * dtype.itemSize

  if (header.dataOffset + byteLength > source.byteLength) {
    throw new NpyFormatError(
      `${named} needs ${byteLength.toLocaleString()} bytes, but the file ends before them: it is cut short.`,
    )
  }

  return {
    source,
    dataOffset: header.dataOffset,
    dtype,
    depth: depth ?? 1,
    height: height ?? 1,
    width: width ?? 1,
    fortranOrder: header.fortranOrder,
    ...(extra.name === undefined ? {} : { name: extra.name }),
  }
}

function pickledMaskArray(
  source: NpyByteSource,
  array: PickleArray,
  name: string | undefined,
): NpyMaskArray {
  const named = name === undefined ? 'The pickled array' : `The array "${name}"`
  const { data } = array

  if (!(data instanceof PickleBytes)) {
    throw new NpyFormatError(`${named} holds Python objects, not numbers.`)
  }

  const descr = array.dtype?.descr ?? '|O'
  const placed =
    data.offset === undefined
      ? // Bytes rebuilt from a latin-1 string are in memory.
        { source: memoryByteSource(data.bytes ?? new Uint8Array(0)), dataOffset: 0 }
      : { source, dataOffset: data.offset }

  return maskArray(
    placed.source,
    {
      descr,
      shape: array.shape,
      fortranOrder: array.fortranOrder,
      dataOffset: placed.dataOffset,
    },
    name === undefined ? {} : { name },
  )
}

// np.save of a dict writes a 0-d object array holding it.
function unwrapObjectArray(value: PickleValue): PickleValue {
  if (
    value instanceof PickleArray &&
    value.dtype?.descr.endsWith('O8') === true &&
    Array.isArray(value.data) &&
    value.data.length === 1
  ) {
    return (value.data as readonly PickleValue[])[0] ?? null
  }

  return value
}

function pickledShape(array: PickleArray): {
  readonly descr: string
  readonly shape: readonly number[]
} {
  return {
    descr: array.data instanceof PickleBytes ? (array.dtype?.descr ?? '|O') : '|O',
    shape: array.shape,
  }
}

// Integer or bool, with two or three axes longer than one: what is chosen as
// a mask when nothing names one. Float arrays are images more often.
function couldBeMask(array: {
  readonly descr: string
  readonly shape: readonly number[]
}): boolean {
  const dtype = npyDtype(array.descr)
  const axes = array.shape.filter((size) => size !== 1).length
  return dtype !== null && dtype.kind !== 'f' && axes >= 2 && axes <= 3
}

function listNames(names: Iterable<string>): string {
  return [...names].map((name) => `"${name}"`).join(', ')
}

function shapeText(shape: readonly number[]): string {
  return `(${shape.join(', ')}${shape.length === 1 ? ',' : ''})`
}
