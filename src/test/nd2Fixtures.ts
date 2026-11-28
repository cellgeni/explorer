// Synthetic ND2 files for tests, written as NIS-Elements lays them out: the
// file signature chunk, the frames (uncompressed, or zlib-compressed), the
// metadata chunks in the CLx Lite variant encoding of version 3 or the XML
// of version 2, and the chunk map at the end. See src/nd2/nd2Format.ts.
import { deflateSync } from 'node:zlib'

export type LiteItem =
  | { readonly name: string; readonly type: 'bool'; readonly value: boolean }
  | {
      readonly name: string
      readonly type: 'i32' | 'u32' | 'u64' | 'f64'
      readonly value: number
    }
  | { readonly name: string; readonly type: 'string'; readonly value: string }
  | { readonly name: string; readonly type: 'bytes'; readonly value: Uint8Array }
  | { readonly name: string; readonly type: 'level'; readonly items: readonly LiteItem[] }
  // The rest of the stream, zlib-compressed (type 76).
  | { readonly name: ''; readonly type: 'compressed'; readonly deflated: Uint8Array }

const TYPE_CODES = {
  bool: 1,
  i32: 2,
  u32: 3,
  u64: 5,
  f64: 6,
  string: 8,
  bytes: 9,
  level: 11,
  compressed: 76,
} as const

export function encodeLiteItems(items: readonly LiteItem[]): Uint8Array {
  return concat(items.map(encodeLiteItem))
}

function encodeLiteItem(item: LiteItem): Uint8Array {
  if (item.type === 'compressed') {
    return concat([
      new Uint8Array([TYPE_CODES.compressed, 0]),
      new Uint8Array(10),
      item.deflated,
    ])
  }

  const header = concat([
    new Uint8Array([TYPE_CODES[item.type], item.name.length + 1]),
    utf16(`${item.name}\0`),
  ])

  switch (item.type) {
    case 'bool':
      return concat([header, new Uint8Array([item.value ? 1 : 0])])
    case 'i32':
      return concat([header, int32(item.value)])
    case 'u32':
      return concat([header, uint32(item.value)])
    case 'u64':
      return concat([header, uint64(item.value)])
    case 'f64':
      return concat([header, float64(item.value)])
    case 'string':
      return concat([header, utf16(`${item.value}\0`)])
    case 'bytes':
      return concat([header, uint64(item.value.byteLength), item.value])
    case 'level': {
      const children = item.items.map(encodeLiteItem)
      const body = concat(children)
      const length = header.byteLength + 12 + body.byteLength
      const offsets: Uint8Array[] = []
      let offset = header.byteLength + 12

      for (const child of children) {
        offsets.push(uint64(offset))
        offset += child.byteLength
      }

      return concat([header, uint32(children.length), uint64(length), body, ...offsets])
    }
  }
}

export interface TestNd2Loop {
  readonly kind: 'time' | 'position' | 'z' | 'ne-time' | 'spectral'
  readonly count: number
  readonly periodMs?: number
  readonly stepMicrometers?: number
  // Position loops: one flag per position; unset means all valid.
  readonly valid?: readonly boolean[]
}

export interface TestNd2Channel {
  readonly name: string
  // ABGR, as NIS-Elements stores it.
  readonly color: number
}

export interface TestNd2Options {
  readonly width: number
  readonly height: number
  readonly components: number
  readonly bitsPerComponent?: number
  readonly significantBits?: number
  // Row padding in bytes.
  readonly rowPadding?: number
  readonly loops?: readonly TestNd2Loop[]
  readonly channels?: readonly TestNd2Channel[]
  readonly micrometersPerPixel?: number
  readonly compression?: 0 | 1 | 2
  // Frames in the file; the product of the loop counts by default.
  readonly frames?: number
  // The sample value of a frame's pixel component.
  readonly sample?: (frame: number, x: number, y: number, component: number) => number
  // The frame chunk name's length, padding included; NIS-Elements pads it
  // so that the pixels start 4,096 bytes into the chunk.
  readonly frameNameLength?: number
  // Writers that store each chunk's offset again where its size belongs.
  readonly mapSizeIsOffset?: boolean
  // Writes the metadata chunks after this frame instead of after the last;
  // -1 writes them before the frames.
  readonly metadataAfterFrame?: number
  // Leaves out the picture metadata (channel names and colours).
  readonly withoutPictureMetadata?: boolean
  // Writes the metadata chunks in version 2's XML, under its chunk names
  // (`ImageAttributes!`), with stage positions listed coordinate by
  // coordinate as version 2 files list them.
  readonly xmlMetadata?: boolean
  readonly version?: string
}

export function defaultNd2Sample(
  frame: number,
  x: number,
  y: number,
  component: number,
): number {
  return (frame * 1000 + component * 100 + y * 7 + x) % 65_536
}

export function buildNd2File(options: TestNd2Options): Uint8Array {
  const bits = options.bitsPerComponent ?? 16
  const bytesPerComponent = bits / 8
  const widthBytes =
    options.width * options.components * bytesPerComponent + (options.rowPadding ?? 0)
  const loops = options.loops ?? []
  const frameCount =
    options.frames ??
    loops.reduce(
      (product, loop) => product * (loop.kind === 'spectral' ? 1 : loop.count),
      1,
    )
  const sample = options.sample ?? defaultNd2Sample
  const parts: Uint8Array[] = []
  const chunkOffsets: [string, number][] = []
  let offset = 0
  const add = (name: string, data: Uint8Array, nameLength = name.length) => {
    chunkOffsets.push([name, offset])
    const chunk = chunkBytes(name, data, nameLength)
    parts.push(chunk)
    offset += chunk.byteLength
  }

  const signature = new Uint8Array(64)
  signature.set(new TextEncoder().encode(options.version ?? 'Ver3.0'))
  add('ND2 FILE SIGNATURE CHUNK NAME01!', signature)

  const metadata = () => {
    const xml = options.xmlMetadata === true
    const attributes = attributesItems(options, widthBytes, frameCount)
    const experiment = experimentItems(loops, xml)
    const picture = pictureItems(options, xml)

    if (xml) {
      add('ImageAttributes!', encodeXmlVariant('CLxListVariant', attributes))
      add('ImageMetadata!', encodeXmlVariant('RLxExperiment', experiment))

      if (options.withoutPictureMetadata !== true) {
        add('ImageMetadataSeq|0!', encodeXmlVariant('RLxPictureMetadata', picture))
      }

      return
    }

    add(
      'ImageAttributesLV!',
      encodeLiteItems([{ name: 'SLxImageAttributes', type: 'level', items: attributes }]),
    )
    add(
      'ImageMetadataLV!',
      encodeLiteItems([{ name: 'SLxExperiment', type: 'level', items: experiment }]),
    )

    if (options.withoutPictureMetadata !== true) {
      add(
        'ImageMetadataSeqLV|0!',
        encodeLiteItems([{ name: 'SLxPictureMetadata', type: 'level', items: picture }]),
      )
    }
  }

  const metadataAfter = options.metadataAfterFrame ?? frameCount - 1

  if (metadataAfter < 0) {
    metadata()
  }

  for (let frame = 0; frame < frameCount; frame += 1) {
    const pixels = new Uint8Array(8 + options.height * widthBytes)
    const view = new DataView(pixels.buffer)

    view.setFloat64(0, frame * 1000, true)

    for (let y = 0; y < options.height; y += 1) {
      for (let x = 0; x < options.width; x += 1) {
        for (let component = 0; component < options.components; component += 1) {
          const at =
            8 + y * widthBytes + (x * options.components + component) * bytesPerComponent
          const value = sample(frame, x, y, component)

          if (bytesPerComponent === 1) {
            view.setUint8(at, value & 0xff)
          } else {
            view.setUint16(at, value & 0xffff, true)
          }
        }
      }
    }

    // A compressed frame is its timestamp, then its pixels as one zlib stream.
    const data =
      options.compression === 0
        ? concat([pixels.subarray(0, 8), new Uint8Array(deflateSync(pixels.subarray(8)))])
        : pixels

    add(`ImageDataSeq|${frame.toString()}!`, data, options.frameNameLength ?? 4072)

    if (frame === metadataAfter) {
      metadata()
    }
  }

  const mapOffset = offset
  const mapSignature = 'ND2 CHUNK MAP SIGNATURE 0000001!'
  const entries = concat(
    chunkOffsets.map(([name, chunkOffset]) =>
      concat([
        ascii(name),
        uint64(chunkOffset),
        uint64(options.mapSizeIsOffset === true ? chunkOffset : 0),
      ]),
    ),
  )
  const mapData = concat([entries, ascii(mapSignature), uint64(mapOffset)])

  parts.push(chunkBytes('ND2 FILEMAP SIGNATURE NAME 0001!', mapData, 32))
  return concat(parts)
}

function attributesItems(
  options: TestNd2Options,
  widthBytes: number,
  frameCount: number,
): LiteItem[] {
  const bits = options.bitsPerComponent ?? 16

  return [
    { name: 'uiWidth', type: 'u32', value: options.width },
    { name: 'uiWidthBytes', type: 'u32', value: widthBytes },
    { name: 'uiHeight', type: 'u32', value: options.height },
    { name: 'uiComp', type: 'u32', value: options.components },
    { name: 'uiBpcInMemory', type: 'u32', value: bits },
    { name: 'uiBpcSignificant', type: 'u32', value: options.significantBits ?? bits },
    { name: 'uiSequenceCount', type: 'u32', value: frameCount },
    { name: 'uiTileWidth', type: 'u32', value: options.width },
    { name: 'uiTileHeight', type: 'u32', value: options.height },
    { name: 'eCompression', type: 'u32', value: options.compression ?? 2 },
    { name: 'dCompressionParam', type: 'f64', value: -1 },
    { name: 'ePixelType', type: 'u32', value: 1 },
    { name: 'uiVirtualComponents', type: 'u32', value: options.components },
  ]
}

const LOOP_TYPES = { time: 1, position: 2, z: 4, spectral: 6, 'ne-time': 8 } as const

// Each loop's next level holds its inner loop, twice, as NIS-Elements writes
// one entry per item of the outer loop's first steps. Version 2 files wrap a
// loop's parameters in a list of one, and list stage positions coordinate by
// coordinate.
function experimentItems(loops: readonly TestNd2Loop[], xml = false): LiteItem[] {
  const [loop, ...inner] = loops

  if (loop === undefined) {
    return [{ name: 'uiLoopType', type: 'u32', value: 0 }]
  }

  const parameters: LiteItem[] = [{ name: 'uiCount', type: 'u32', value: loop.count }]

  if (loop.kind === 'time') {
    parameters.push({ name: 'dPeriod', type: 'f64', value: loop.periodMs ?? 0 })
  } else if (loop.kind === 'ne-time') {
    parameters.push({
      name: 'pPeriod',
      type: 'level',
      items: [0, 1].map((index) => ({
        name: `i${index.toString().padStart(10, '0')}`,
        type: 'level' as const,
        items: [
          { name: 'uiCount', type: 'u32' as const, value: loop.count / 2 },
          { name: 'dPeriod', type: 'f64' as const, value: loop.periodMs ?? 0 },
        ],
      })),
    })
  } else if (loop.kind === 'z') {
    parameters.push(
      { name: 'dZStep', type: 'f64', value: loop.stepMicrometers ?? 0 },
      { name: 'dZLow', type: 'f64', value: 0 },
      {
        name: 'dZHigh',
        type: 'f64',
        value: (loop.stepMicrometers ?? 0) * (loop.count - 1),
      },
    )
  } else if (loop.kind === 'position' && xml) {
    const list = (name: string, value: (index: number) => LiteItem) => ({
      name,
      type: 'level' as const,
      items: Array.from({ length: loop.count }, (_value, index) => value(index)),
    })
    const item = (index: number) => `item_${index.toString().padStart(5, '0')}`

    parameters.push(
      list('dPosX', (index) => ({ name: item(index), type: 'f64', value: 100 + index })),
      list('dPosY', (index) => ({
        name: item(index),
        type: 'f64',
        value: -200 - index * 90,
      })),
      list('pPosName', (index) => ({
        name: item(index),
        type: 'string',
        value: `Point ${index.toString()}`,
      })),
    )
  } else if (loop.kind === 'position') {
    parameters.push({
      name: 'Points',
      type: 'level',
      items: Array.from({ length: loop.count }, (_value, index) => ({
        name: '',
        type: 'level' as const,
        items: [
          { name: 'dPosX', type: 'f64' as const, value: 100 + index },
          { name: 'dPosY', type: 'f64' as const, value: -200 - index * 90 },
          { name: 'dPosZ', type: 'f64' as const, value: 5 },
          {
            name: 'dPosName',
            type: 'string' as const,
            value: `Point ${index.toString()}`,
          },
        ],
      })),
    })
  }

  const items: LiteItem[] = [
    { name: 'eType', type: 'u32', value: LOOP_TYPES[loop.kind] },
    {
      name: 'uLoopPars',
      type: 'level',
      items: xml ? [{ name: '', type: 'level', items: parameters }] : parameters,
    },
  ]

  if (loop.kind === 'position' && xml) {
    // Version 2 files leave the list empty when every position is valid.
    items.push({
      name: 'pItemValid',
      type: 'level',
      items: (loop.valid ?? []).map((valid, index) => ({
        name: `_${index.toString().padStart(2, '0')}`,
        type: 'bool' as const,
        value: valid,
      })),
    })
  } else if (loop.kind === 'position') {
    const valid = loop.valid ?? Array.from({ length: loop.count }, () => true)
    items.push({
      name: 'pItemValid',
      type: 'bytes',
      value: Uint8Array.from(valid, Number),
    })
  }

  if (inner.length > 0) {
    const entry: LiteItem = {
      name: '',
      type: 'level',
      items: experimentItems(inner, xml),
    }
    items.push({ name: 'ppNextLevelEx', type: 'level', items: [entry, entry] })
  }

  return items
}

// Version 2 files list channels in `sPlane` rather than `sPlaneNew`.
function pictureItems(options: TestNd2Options, xml = false): LiteItem[] {
  const channels = options.channels ?? []
  const calibration = options.micrometersPerPixel

  return [
    { name: 'dCalibration', type: 'f64', value: calibration ?? 0 },
    { name: 'bCalibrated', type: 'bool', value: calibration !== undefined },
    {
      name: 'sPicturePlanes',
      type: 'level',
      items: [
        { name: 'uiCount', type: 'u32', value: channels.length },
        {
          name: xml ? 'sPlane' : 'sPlaneNew',
          type: 'level',
          items: channels.map((channel, index) => ({
            name: `a${index.toString()}`,
            type: 'level' as const,
            items: [
              { name: 'sDescription', type: 'string' as const, value: channel.name },
              { name: 'uiColor', type: 'u32' as const, value: channel.color },
              {
                name: 'uiCompCount',
                type: 'u32' as const,
                value: options.components / channels.length,
              },
            ],
          })),
        },
      ],
    },
  ]
}

const XML_RUNTYPES = {
  bool: 'bool',
  i32: 'lx_int32',
  u32: 'lx_uint32',
  u64: 'lx_uint64',
  f64: 'double',
  string: 'CLxStringW',
  bytes: 'CLxByteArray',
} as const

// A version 2 metadata chunk: the items under one unnamed element of
// `runtype`, as NIS-Elements writes them.
export function encodeXmlVariant(
  runtype: string,
  items: readonly LiteItem[],
): Uint8Array {
  return new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8"?><variant version="1.0"><no_name runtype="${runtype}">${items.map(xmlElement).join('')}</no_name></variant>`,
  )
}

function xmlElement(item: LiteItem): string {
  const name = item.name === '' ? 'no_name' : item.name

  switch (item.type) {
    case 'level':
      return `<${name} runtype="CLxListVariant">${item.items.map(xmlElement).join('')}</${name}>`
    case 'compressed':
      throw new Error('Version 2 metadata is not compressed.')
    case 'bytes':
      return `<${name} runtype="CLxByteArray" value="${btoa(String.fromCharCode(...item.value))}"/>`
    default:
      return `<${name} runtype="${XML_RUNTYPES[item.type]}" value="${escapeXml(String(item.value))}"/>`
  }
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function chunkBytes(name: string, data: Uint8Array, nameLength: number): Uint8Array {
  const header = new Uint8Array(16)
  const view = new DataView(header.buffer)
  const nameBytes = new Uint8Array(Math.max(nameLength, name.length))

  view.setUint32(0, 0x0abeceda, true)
  view.setUint32(4, nameBytes.byteLength, true)
  view.setBigUint64(8, BigInt(data.byteLength), true)
  nameBytes.set(ascii(name))
  return concat([header, nameBytes, data])
}

// Serves `file` with Range and HEAD, as object storage does. Without
// `exposeContentRange` the responses hide Content-Range from scripts, as the
// BioImage Archive's do. Each request is listed in `requests`.
export function nd2RangeFetcher(
  file: Uint8Array,
  options: { readonly exposeContentRange?: boolean } = {},
): { readonly fetcher: typeof fetch; readonly requests: string[] } {
  const requests: string[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)

    if (request.method === 'HEAD') {
      requests.push('HEAD')
      return new Response(null, {
        headers: { 'Content-Length': String(file.byteLength) },
      })
    }

    const range = request.headers.get('Range') ?? ''
    const match = /^bytes=(\d+)-(\d+)$/.exec(range)
    requests.push(range)

    if (match === null) {
      return new Response(file.slice(), { status: 200 })
    }

    const start = Number(match[1])
    const end = Math.min(Number(match[2]), file.byteLength - 1)
    return new Response(file.slice(start, end + 1), {
      status: 206,
      headers:
        options.exposeContentRange === false
          ? {}
          : {
              'Content-Range': `bytes ${start.toString()}-${end.toString()}/${file.byteLength.toString()}`,
            },
    })
  }) as typeof fetch

  return { fetcher, requests }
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

function utf16(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2)
  const view = new DataView(bytes.buffer)

  for (let index = 0; index < text.length; index += 1) {
    view.setUint16(index * 2, text.charCodeAt(index), true)
  }

  return bytes
}

function int32(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, value, true)
  return bytes
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

function uint64(value: number): Uint8Array {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true)
  return bytes
}

function float64(value: number): Uint8Array {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setFloat64(0, value, true)
  return bytes
}
