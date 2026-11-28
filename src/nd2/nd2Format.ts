// The ND2 container (Nikon NIS-Elements) from version 2.0: a sequence of
// chunks, each a 16-byte header (magic, name length, data length), the name,
// and the data. The last 40 bytes of the file are a signature and the offset
// of the chunk map, which lists every chunk's name and offset. Each frame (one
// time point, stage position and z plane, with every channel) is an
// `ImageDataSeq|N!` chunk whose data is an 8-byte timestamp and the pixels,
// row by row, channels interleaved; or, compressed, the timestamp and the
// pixels as one zlib stream. Version 3 files write their metadata in the
// Lite variant encoding (nd2Variant.ts), version 2 files in XML (nd2Xml.ts).
import {
  decodeNd2LiteVariant,
  isNd2Record,
  nd2Entries,
  nd2Number,
  nd2RecordField,
  nd2String,
  type Nd2Record,
  type Nd2Value,
} from './nd2Variant'
import { decodeNd2XmlVariant, isNd2XmlMetadata } from './nd2Xml'

export const ND2_CHUNK_MAGIC = 0x0abeceda
// The first four bytes of a JPEG 2000 signature box: version 1.0 files.
const ND2_JP2_MAGIC = 0x0c000000
export const ND2_CHUNK_HEADER_BYTES = 16
export const ND2_CHUNK_MAP_SIGNATURE = 'ND2 CHUNK MAP SIGNATURE 0000001!'
export const ND2_FILE_SIGNATURE = 'ND2 FILE SIGNATURE CHUNK NAME01!'
// The chunk map signature and the map's offset.
export const ND2_TAIL_BYTES = 40
// Before a frame's pixels, after the chunk's name.
export const ND2_FRAME_TIMESTAMP_BYTES = 8

const ND2_FRAME_CHUNK_PREFIX = 'ImageDataSeq|'

// The chunks that hold the image attributes, the experiment's loops, and the
// channels and pixel size.
export interface Nd2MetadataChunkNames {
  readonly attributes: string
  readonly experiment: string
  readonly picture: string
}

export const ND2_LITE_METADATA_CHUNKS: Nd2MetadataChunkNames = {
  attributes: 'ImageAttributesLV!',
  experiment: 'ImageMetadataLV!',
  picture: 'ImageMetadataSeqLV|0!',
}

export const ND2_XML_METADATA_CHUNKS: Nd2MetadataChunkNames = {
  attributes: 'ImageAttributes!',
  experiment: 'ImageMetadata!',
  picture: 'ImageMetadataSeq|0!',
}

const ascii = new TextDecoder('latin1')

export interface Nd2ChunkHeader {
  readonly name: string
  // From the start of the chunk to its data.
  readonly dataStart: number
  readonly dataLength: number
}

export interface Nd2FileVersion {
  readonly major: number
  readonly minor: number
}

// The chunk at the start of `bytes`.
export function readNd2ChunkHeader(bytes: Uint8Array): Nd2ChunkHeader {
  if (bytes.byteLength < ND2_CHUNK_HEADER_BYTES) {
    throw new Error('The ND2 chunk header was cut short.')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0, true)

  if (magic !== ND2_CHUNK_MAGIC) {
    throw new Error(`Expected an ND2 chunk, found magic 0x${magic.toString(16)}.`)
  }

  const nameLength = view.getUint32(4, true)
  const dataLength = Number(view.getBigUint64(8, true))
  const nameEnd = Math.min(bytes.byteLength, ND2_CHUNK_HEADER_BYTES + nameLength)

  return {
    name: ascii
      .decode(bytes.subarray(ND2_CHUNK_HEADER_BYTES, nameEnd))
      .replace(/\0+$/, ''),
    dataStart: ND2_CHUNK_HEADER_BYTES + nameLength,
    dataLength,
  }
}

// The version in the file signature chunk at the start of the file, such as
// `Ver3.0`.
export function readNd2FileVersion(bytes: Uint8Array): Nd2FileVersion {
  if (bytes.byteLength >= 4) {
    const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)

    if (magic === ND2_JP2_MAGIC) {
      throw new Error(
        'This ND2 file is in the original JPEG 2000 format (version 1.0), which the viewer cannot read. Re-save it in NIS-Elements or convert it to OME-TIFF.',
      )
    }
  }

  const header = readNd2ChunkHeader(bytes)

  if (header.name !== ND2_FILE_SIGNATURE) {
    throw new Error('The file does not start with an ND2 file signature.')
  }

  const data = ascii.decode(
    bytes.subarray(header.dataStart, header.dataStart + Math.min(header.dataLength, 64)),
  )
  const match = /Ver(\d+)\.(\d+)/.exec(data)

  if (match === null) {
    throw new Error('The ND2 file signature does not state a version.')
  }

  return { major: Number(match[1]), minor: Number(match[2]) }
}

// The chunk map's offset, from the last 40 bytes of the file.
export function readNd2ChunkMapOffset(tail: Uint8Array): number {
  if (tail.byteLength < ND2_TAIL_BYTES) {
    throw new Error('The end of the ND2 file was cut short.')
  }

  const end = tail.subarray(tail.byteLength - ND2_TAIL_BYTES)

  if (ascii.decode(end.subarray(0, 32)) !== ND2_CHUNK_MAP_SIGNATURE) {
    throw new Error('The ND2 file does not end with a chunk map signature.')
  }

  return Number(new DataView(end.buffer, end.byteOffset + 32, 8).getBigUint64(0, true))
}

// Chunk names and offsets from the chunk map's data. Each entry is a name
// ending in `!`, then the chunk's offset and a second number that some
// writers set to the offset again, so sizes come from chunk headers instead.
export function readNd2ChunkMap(data: Uint8Array): ReadonlyMap<string, number> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const chunks = new Map<string, number>()
  let position = 0

  while (position < data.byteLength) {
    const end = data.indexOf(0x21, position)

    if (end < 0) {
      break
    }

    const name = ascii.decode(data.subarray(position, end + 1))

    if (name === ND2_CHUNK_MAP_SIGNATURE || end + 17 > data.byteLength) {
      break
    }

    chunks.set(name, Number(view.getBigUint64(end + 1, true)))
    position = end + 17
  }

  return chunks
}

// Frame chunk offsets by sequence index.
export function nd2FrameChunkOffsets(
  chunks: ReadonlyMap<string, number>,
): ReadonlyMap<number, number> {
  const frames = new Map<number, number>()

  for (const [name, offset] of chunks) {
    if (name.startsWith(ND2_FRAME_CHUNK_PREFIX) && name.endsWith('!')) {
      const index = Number(name.slice(ND2_FRAME_CHUNK_PREFIX.length, -1))

      if (Number.isInteger(index) && index >= 0) {
        frames.set(index, offset)
      }
    }
  }

  return frames
}

// The metadata chunks the file has: the Lite variant ones of version 3, or
// else the XML ones of version 2 (which some version 3 files keep as well);
// null without an attributes chunk.
export function nd2MetadataChunkNames(
  chunks: ReadonlyMap<string, number>,
): Nd2MetadataChunkNames | null {
  for (const names of [ND2_LITE_METADATA_CHUNKS, ND2_XML_METADATA_CHUNKS]) {
    if (chunks.has(names.attributes)) {
      return names
    }
  }

  return null
}

// A metadata chunk's data in either encoding.
export async function decodeNd2Metadata(bytes: Uint8Array): Promise<Nd2Record> {
  return isNd2XmlMetadata(bytes)
    ? decodeNd2XmlVariant(bytes)
    : decodeNd2LiteVariant(bytes)
}

// Where each frame chunk's data starts, from the start of the chunk, given
// the header of one frame. Most writers pad every frame's name to one
// length (4,072 bytes, so the pixels start 4 KiB into the chunk); some write
// each name as it is, so the data starts later in frames with longer numbers.
export function nd2FrameDataStarts(
  index: number,
  header: Nd2ChunkHeader,
): (frame: number) => number {
  const nameLength = header.dataStart - ND2_CHUNK_HEADER_BYTES
  const name = frameChunkName(index)

  if (header.name !== name || nameLength > name.length + 1) {
    return () => header.dataStart
  }

  const terminator = nameLength - name.length

  return (frame) => ND2_CHUNK_HEADER_BYTES + frameChunkName(frame).length + terminator
}

function frameChunkName(frame: number): string {
  return `${ND2_FRAME_CHUNK_PREFIX}${frame.toString()}!`
}

export type Nd2Compression = 'lossless' | 'lossy' | 'none'

export interface Nd2Attributes {
  readonly width: number
  readonly height: number
  // Bytes per row, padding included.
  readonly widthBytes: number
  // Samples per pixel, every channel's together.
  readonly componentCount: number
  readonly bitsPerComponent: number
  readonly significantBits: number
  readonly sequenceCount: number
  readonly compression: Nd2Compression
}

export function nd2Attributes(record: Nd2Record): Nd2Attributes {
  const attributes = nd2RecordField(record, 'SLxImageAttributes') ?? record
  const width = positiveInteger(attributes.uiWidth, 'width')
  const height = positiveInteger(attributes.uiHeight, 'height')
  const componentCount = positiveInteger(attributes.uiComp, 'component count')
  const bitsPerComponent = positiveInteger(attributes.uiBpcInMemory, 'bits per component')
  const widthBytes =
    nd2Number(attributes.uiWidthBytes) ?? (width * componentCount * bitsPerComponent) / 8
  const significant = nd2Number(attributes.uiBpcSignificant)
  const compression = nd2Number(attributes.eCompression)

  return {
    width,
    height,
    widthBytes,
    componentCount,
    bitsPerComponent,
    significantBits:
      significant !== undefined && significant > 0 && significant <= bitsPerComponent
        ? significant
        : bitsPerComponent,
    sequenceCount: nd2Number(attributes.uiSequenceCount) ?? 0,
    compression: compression === 0 ? 'lossless' : compression === 1 ? 'lossy' : 'none',
  }
}

export type Nd2LoopKind = 'time' | 'position' | 'z' | 'other'

export interface Nd2Loop {
  readonly kind: Nd2LoopKind
  readonly count: number
  // Time loops: the period asked for between time points, in milliseconds;
  // 0 when time points were taken as fast as possible.
  readonly periodMs?: number
  // Z loops: the distance between planes, in micrometres.
  readonly stepMicrometers?: number
  // Position loops: the stage positions, in micrometres.
  readonly positions?: readonly Nd2StagePosition[]
}

export interface Nd2StagePosition {
  readonly x: number
  readonly y: number
  readonly name?: string
}

const LOOP_TIME = 1
const LOOP_POSITION = 2
const LOOP_Z = 4
const LOOP_SPECTRAL = 6
const LOOP_CUSTOM = 7
const LOOP_NE_TIME = 8

interface NestedLoop {
  readonly loop: Nd2Loop
  readonly level: number
}

// The experiment's loops, outermost first: the order frames are stored in.
// A loop nested in each entry of another is listed once, with its largest
// count; a spectral loop adds no dimension, since its channels are stored
// in each frame.
export function nd2ExperimentLoops(record: Nd2Record): readonly Nd2Loop[] {
  const experiment = nd2RecordField(record, 'SLxExperiment') ?? record
  const loops: NestedLoop[] = []

  collectLoops(experiment, 0, loops)
  return loops.map(({ loop }) => loop)
}

function collectLoops(experiment: Nd2Record, level: number, loops: NestedLoop[]): void {
  const loop = singleLoop(experiment)
  let nextLevel = level + 1

  if (loop === 'spectral') {
    nextLevel = level
  } else if (loop !== null && loop.count > 0) {
    const last = loops.at(-1)

    if (last === undefined || last.level < level) {
      loops.push({ loop, level })
    } else if (
      last.level === level &&
      last.loop.kind === loop.kind &&
      last.loop.count < loop.count
    ) {
      loops[loops.length - 1] = { loop, level }
    }
  }

  for (const entry of nd2Entries(experiment.ppNextLevelEx)) {
    if (isNd2Record(entry)) {
      collectLoops(nd2RecordField(entry, 'SLxExperiment') ?? entry, nextLevel, loops)
    }
  }
}

function singleLoop(experiment: Nd2Record): Nd2Loop | 'spectral' | null {
  const type = nd2Number(experiment.eType)
  const parameters = loopParameters(experiment.uLoopPars)

  if (type === undefined || parameters === undefined) {
    return null
  }

  const count = nd2Number(parameters.uiCount) ?? 0

  switch (type) {
    case LOOP_TIME:
      return {
        kind: 'time',
        count,
        ...optionalPeriod(nd2Number(parameters.dPeriod)),
      }
    case LOOP_NE_TIME: {
      const periods = nd2Entries(parameters.pPeriod)
        .filter(isNd2Record)
        .map((period) => nd2Number(period.dPeriod))
      const first = periods[0]

      return {
        kind: 'time',
        count,
        ...(periods.every((period) => period === first) ? optionalPeriod(first) : {}),
      }
    }
    case LOOP_POSITION: {
      const positions = stagePositions(parameters, experiment.pItemValid)

      return { kind: 'position', count: positions.length, positions }
    }
    case LOOP_Z: {
      const step = nd2Number(parameters.dZStep)

      return {
        kind: 'z',
        count,
        ...(step === undefined || step === 0 ? {} : { stepMicrometers: Math.abs(step) }),
      }
    }
    case LOOP_SPECTRAL:
      return 'spectral'
    case LOOP_CUSTOM:
      return { kind: 'other', count }
    default:
      return null
  }
}

function loopParameters(value: Nd2Value | undefined): Nd2Record | undefined {
  // Some files wrap the parameters in a list of one.
  const parameters = Array.isArray(value) ? (value as readonly Nd2Value[])[0] : value
  return isNd2Record(parameters) ? parameters : undefined
}

function optionalPeriod(period: number | undefined): { readonly periodMs?: number } {
  return period === undefined || period < 0 ? {} : { periodMs: period }
}

// The positions the experiment visited: those flagged valid, when the loop
// lists which are. Older files list each coordinate's values apart
// (`dPosX`, `dPosY`, `pPosName`) rather than one entry per point.
function stagePositions(
  parameters: Nd2Record,
  valid: Nd2Value | undefined,
): readonly Nd2StagePosition[] {
  const relative = parameters.bRelativeXY === true
  const referenceX = relative ? (nd2Number(parameters.dReferenceX) ?? 0) : 0
  const referenceY = relative ? (nd2Number(parameters.dReferenceY) ?? 0) : 0
  const points = nd2Entries(parameters.Points).filter(isNd2Record)
  const flags = validFlags(valid)
  const positions = (points.length > 0 ? points : separatePoints(parameters)).map(
    (point) => {
      const name = nd2String(point.dPosName) || nd2String(point.pPosName)

      return {
        x: referenceX + (nd2Number(point.dPosX) ?? 0),
        y: referenceY + (nd2Number(point.dPosY) ?? 0),
        ...(name === undefined || name === '' ? {} : { name }),
      }
    },
  )

  return flags === undefined
    ? positions
    : positions.filter((_point, index) => flags[index])
}

// Points from coordinates listed apart; without them, as many unplaced
// points as the loop counts.
function separatePoints(parameters: Nd2Record): readonly Nd2Record[] {
  const xs = nd2Entries(parameters.dPosX)
  const ys = nd2Entries(parameters.dPosY)
  const names = nd2Entries(parameters.pPosName)
  const count = xs.length > 0 ? xs.length : (nd2Number(parameters.uiCount) ?? 0)

  return Array.from({ length: count }, (_value, index) => {
    const x = xs[index]
    const y = ys[index]
    const name = names[index]

    return {
      ...(x === undefined ? {} : { dPosX: x }),
      ...(y === undefined ? {} : { dPosY: y }),
      ...(name === undefined ? {} : { pPosName: name }),
    }
  })
}

// One flag per position; none when the list is missing or empty.
function validFlags(value: Nd2Value | undefined): readonly boolean[] | undefined {
  const flags =
    value instanceof Uint8Array
      ? Array.from(value, (flag) => flag !== 0)
      : Array.isArray(value) || isNd2Record(value)
        ? nd2Entries(value).map((flag) => flag === true || flag === 1)
        : []

  return flags.length === 0 ? undefined : flags
}

export interface Nd2ChannelMetadata {
  readonly name: string
  // From the file's ABGR colour.
  readonly color: readonly [number, number, number]
}

export interface Nd2PictureMetadata {
  readonly channels: readonly Nd2ChannelMetadata[]
  readonly micrometersPerPixel?: number
}

export function nd2PictureMetadata(record: Nd2Record): Nd2PictureMetadata {
  const picture = nd2RecordField(record, 'SLxPictureMetadata') ?? record
  const planes = nd2RecordField(picture, 'sPicturePlanes')
  const planeList = nd2Entries(planes?.sPlaneNew ?? planes?.sPlane).filter(isNd2Record)
  const calibration = nd2Number(picture.dCalibration)
  const calibrated = picture.bCalibrated !== false

  return {
    channels: planeList.map((plane, index) => ({
      name: nd2String(plane.sDescription)?.trim() || `Channel ${(index + 1).toString()}`,
      color: abgrColor(nd2Number(plane.uiColor)),
    })),
    ...(calibrated && calibration !== undefined && calibration > 0
      ? { micrometersPerPixel: calibration }
      : {}),
  }
}

function abgrColor(value: number | undefined): readonly [number, number, number] {
  if (value === undefined) {
    return [255, 255, 255]
  }

  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff]
}

export interface Nd2FrameCoordinates {
  readonly t?: number
  readonly p?: number
  readonly z?: number
}

// The sequence index of the frame at these coordinates: frames are stored
// with the innermost loop changing fastest. Loops of other kinds are read at
// their first index.
export function nd2SequenceIndex(
  loops: readonly Nd2Loop[],
  coordinates: Nd2FrameCoordinates,
): number {
  let index = 0

  for (const loop of loops) {
    const coordinate =
      loop.kind === 'time'
        ? coordinates.t
        : loop.kind === 'position'
          ? coordinates.p
          : loop.kind === 'z'
            ? coordinates.z
            : undefined

    index = index * loop.count + Math.min(Math.max(0, coordinate ?? 0), loop.count - 1)
  }

  return index
}

// The count of the first loop of a kind, or 1.
export function nd2LoopCount(loops: readonly Nd2Loop[], kind: Nd2LoopKind): number {
  return loops.find((loop) => loop.kind === kind)?.count ?? 1
}

function positiveInteger(value: Nd2Value | undefined, label: string): number {
  const number = nd2Number(value)

  if (number === undefined || !Number.isInteger(number) || number <= 0) {
    throw new Error(`The ND2 image attributes give no ${label}.`)
  }

  return number
}
