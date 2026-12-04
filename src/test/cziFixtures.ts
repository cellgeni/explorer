// Writes small CZI files for tests: a file header, subblocks, a metadata
// segment and a directory, laid out as ZEN writes them (see
// src/czi/cziFormat.ts). Pixels are given as stored; colour pixels in blue,
// green, red order.
import { zstdCompressSync } from 'node:zlib'
import { encodeTiffLzw } from './lzwFixtures'

export interface TestCziSubBlock {
  readonly pixelType: number
  // Default 0 (none); 2 LZW, 5 Zstd0, 6 Zstd1, or another code (with `data`
  // for JPEG, 1, and JPEG XR, 4) to test refusals.
  readonly compression?: number
  // Zstd1 only: split 16-bit samples into low and high bytes first.
  readonly hiLo?: boolean
  // Dimension name to start and size; storedSize defaults to size.
  readonly dimensions: Readonly<
    Record<
      string,
      { readonly start: number; readonly size: number; readonly storedSize?: number }
    >
  >
  readonly pixels: Uint8Array
  // The subblock's data as stored, in place of `pixels` compressed: a JPEG
  // file for compression 1, a JPEG XR one for 4.
  readonly data?: Uint8Array
  // The subblock's own metadata XML, which sits before its pixels.
  readonly metadata?: string
  readonly filePart?: number
}

export interface TestCziOptions {
  readonly subBlocks: readonly TestCziSubBlock[]
  // The document's XML; null for a file without a metadata segment.
  readonly metadataXml?: string | null
  // Where the metadata segment goes: after the subblocks (default) or
  // before them.
  readonly metadataFirst?: boolean
  readonly filePart?: number
}

const SEGMENT_ALIGNMENT = 32
const FILE_HEADER_ALLOCATED = 512 - 32

export function buildCziFile(options: TestCziOptions): Uint8Array {
  const parts: Uint8Array[] = []
  let position = 512
  const place = (segment: Uint8Array): number => {
    const at = position
    parts.push(segment)
    position += segment.byteLength
    return at
  }
  const metadata =
    options.metadataXml === null
      ? undefined
      : metadataSegment(options.metadataXml ?? cziMetadataXml({}))
  let metadataPosition = 0

  if (metadata !== undefined && options.metadataFirst === true) {
    metadataPosition = place(metadata)
  }

  const entries = options.subBlocks.map((subBlock) => {
    const data = subBlockData(subBlock)
    const filePosition = position
    const entry = directoryEntry(subBlock, filePosition)
    place(subBlockSegment(subBlock, entry, data))
    return entry
  })

  if (metadata !== undefined && options.metadataFirst !== true) {
    metadataPosition = place(metadata)
  }

  const directoryPosition = place(directorySegment(entries))
  const header = fileHeader({
    directoryPosition,
    metadataPosition,
    filePart: options.filePart ?? 0,
  })

  return concat([header, ...parts])
}

export interface TestCziChannel {
  readonly name?: string
  readonly fluor?: string
  readonly color?: string
  readonly colorMode?: string
  readonly low?: number
  readonly high?: number
}

// A metadata document as ZEN writes one, with what the viewer reads.
export function cziMetadataXml(options: {
  // µm.
  readonly scaling?: { readonly x?: number; readonly y?: number; readonly z?: number }
  readonly componentBitCount?: number
  readonly channels?: readonly TestCziChannel[]
  readonly scenes?: readonly { readonly index: number; readonly name: string }[]
}): string {
  const distance = (id: string, micrometers: number | undefined) =>
    micrometers === undefined
      ? ''
      : `<Distance Id="${id}"><Value>${(micrometers / 1e6).toString()}</Value><DefaultUnitFormat>µm</DefaultUnitFormat></Distance>`
  const channels = options.channels ?? []

  return [
    '<?xml version="1.0"?>',
    '<ImageDocument><Metadata>',
    '<Information><Image>',
    options.componentBitCount === undefined
      ? ''
      : `<ComponentBitCount>${options.componentBitCount.toString()}</ComponentBitCount>`,
    '<Dimensions><Channels>',
    ...channels.map(
      (channel, index) =>
        `<Channel Id="Channel:${index.toString()}"${channel.name === undefined ? '' : ` Name="${channel.name}"`}>${channel.fluor === undefined ? '' : `<Fluor>${channel.fluor}</Fluor>`}</Channel>`,
    ),
    '</Channels>',
    options.scenes === undefined
      ? ''
      : `<S><Scenes>${options.scenes.map((scene) => `<Scene Index="${scene.index.toString()}" Name="${scene.name}" />`).join('')}</Scenes></S>`,
    '</Dimensions></Image></Information>',
    `<Scaling><Items>${distance('X', options.scaling?.x)}${distance('Y', options.scaling?.y)}${distance('Z', options.scaling?.z)}</Items></Scaling>`,
    '<DisplaySetting><Channels>',
    ...channels.map((channel, index) =>
      [
        `<Channel Id="Channel:${index.toString()}"${channel.name === undefined ? '' : ` Name="${channel.name}"`}>`,
        channel.low === undefined ? '' : `<Low>${channel.low.toString()}</Low>`,
        channel.high === undefined ? '' : `<High>${channel.high.toString()}</High>`,
        channel.color === undefined ? '' : `<Color>${channel.color}</Color>`,
        channel.colorMode === undefined
          ? ''
          : `<ColorMode>${channel.colorMode}</ColorMode>`,
        '</Channel>',
      ].join(''),
    ),
    '</Channels></DisplaySetting>',
    '</Metadata></ImageDocument>',
  ].join('')
}

// A plane of `width` × `height` 16-bit samples, each `value(x, y)`.
export function gray16Pixels(
  width: number,
  height: number,
  value: (x: number, y: number) => number,
): Uint8Array {
  const bytes = new Uint8Array(width * height * 2)
  const view = new DataView(bytes.buffer)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      view.setUint16((y * width + x) * 2, value(x, y), true)
    }
  }

  return bytes
}

function fileHeader(options: {
  readonly directoryPosition: number
  readonly metadataPosition: number
  readonly filePart: number
}): Uint8Array {
  const data = new Uint8Array(FILE_HEADER_ALLOCATED)
  const view = new DataView(data.buffer)
  const guid = Uint8Array.from({ length: 16 }, (_value, index) => index + 1)

  view.setInt32(0, 1, true)
  view.setInt32(4, 0, true)
  data.set(guid, 16)
  data.set(guid, 32)
  view.setInt32(48, options.filePart, true)
  view.setBigInt64(52, BigInt(options.directoryPosition), true)
  view.setBigInt64(60, BigInt(options.metadataPosition), true)
  view.setInt32(68, 0, true)
  view.setBigInt64(72, 0n, true)

  return segment('ZISRAWFILE', data, 80)
}

interface Entry {
  readonly bytes: Uint8Array
  readonly dimensionCount: number
}

function directoryEntry(subBlock: TestCziSubBlock, filePosition: number): Entry {
  const dimensions = Object.entries(subBlock.dimensions)
  const bytes = new Uint8Array(32 + dimensions.length * 20)
  const view = new DataView(bytes.buffer)

  bytes.set(ascii('DV'), 0)
  view.setInt32(2, subBlock.pixelType, true)
  view.setBigInt64(6, BigInt(filePosition), true)
  view.setInt32(14, subBlock.filePart ?? 0, true)
  view.setInt32(18, subBlock.compression ?? 0, true)
  view.setUint8(22, 0)
  view.setInt32(28, dimensions.length, true)

  for (const [index, [name, dimension]] of dimensions.entries()) {
    const at = 32 + index * 20
    bytes.set(ascii(name), at)
    view.setInt32(at + 4, dimension.start, true)
    view.setInt32(at + 8, dimension.size, true)
    view.setFloat32(at + 12, 0, true)
    view.setInt32(at + 16, dimension.storedSize ?? dimension.size, true)
  }

  return { bytes, dimensionCount: dimensions.length }
}

function subBlockData(subBlock: TestCziSubBlock): Uint8Array {
  if (subBlock.data !== undefined) {
    return subBlock.data
  }

  switch (subBlock.compression ?? 0) {
    case 2:
      return encodeTiffLzw(subBlock.pixels).bytes
    case 5:
      return new Uint8Array(zstdCompressSync(subBlock.pixels))
    case 6: {
      const hiLo = subBlock.hiLo ?? false
      const compressed = new Uint8Array(
        zstdCompressSync(hiLo ? splitHiLo(subBlock.pixels) : subBlock.pixels),
      )
      return concat([Uint8Array.of(3, 1, hiLo ? 1 : 0), compressed])
    }
    default:
      return subBlock.pixels
  }
}

function subBlockSegment(
  subBlock: TestCziSubBlock,
  entry: Entry,
  data: Uint8Array,
): Uint8Array {
  const metadata = ascii(subBlock.metadata ?? '')
  const headerBytes = Math.max(256, 16 + entry.bytes.byteLength)
  const header = new Uint8Array(headerBytes)
  const view = new DataView(header.buffer)

  view.setInt32(0, metadata.byteLength, true)
  view.setInt32(4, 0, true)
  view.setBigInt64(8, BigInt(data.byteLength), true)
  header.set(entry.bytes, 16)

  return segment('ZISRAWSUBBLOCK', concat([header, metadata, data]))
}

function metadataSegment(xml: string): Uint8Array {
  const text = new TextEncoder().encode(xml)
  const preamble = new Uint8Array(256)
  const view = new DataView(preamble.buffer)

  view.setInt32(0, text.byteLength, true)
  view.setInt32(4, 0, true)

  return segment('ZISRAWMETADATA', concat([preamble, text]))
}

function directorySegment(entries: readonly Entry[]): Uint8Array {
  const preamble = new Uint8Array(128)

  new DataView(preamble.buffer).setInt32(0, entries.length, true)
  return segment(
    'ZISRAWDIRECTORY',
    concat([preamble, ...entries.map((entry) => entry.bytes)]),
  )
}

// A segment: its header, then `data`, padded to a multiple of 32 bytes.
// `usedSize` defaults to the data's length.
function segment(id: string, data: Uint8Array, usedSize = data.byteLength): Uint8Array {
  const allocated = Math.ceil(data.byteLength / SEGMENT_ALIGNMENT) * SEGMENT_ALIGNMENT
  const bytes = new Uint8Array(32 + allocated)
  const view = new DataView(bytes.buffer)

  bytes.set(ascii(id), 0)
  view.setBigInt64(16, BigInt(allocated), true)
  view.setBigInt64(24, BigInt(usedSize), true)
  bytes.set(data, 32)

  return bytes
}

function splitHiLo(bytes: Uint8Array): Uint8Array {
  const half = bytes.byteLength / 2
  const split = new Uint8Array(bytes.byteLength)

  for (let index = 0; index < half; index += 1) {
    split[index] = bytes[index * 2] ?? 0
    split[half + index] = bytes[index * 2 + 1] ?? 0
  }

  return split
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const bytes = new Uint8Array(total)
  let offset = 0

  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }

  return bytes
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0))
}
