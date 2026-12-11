import { getDecoder } from 'geotiff'
import { convertYCbCrToRgb, decodeJpegTileSamples, jpegTileColorSpace } from './jpeg'
import { decodeSequentialJpeg } from './jpegSequential'
import { decodeJpeg2000 } from './jpeg2000'
import { decodeJpegXrSamples } from './jpegXr'
import type { DecodedJpeg2000, Jpeg2000Pixels } from './jpeg2000'

export const TIFF_COMPRESSION_NONE = 1
export const TIFF_COMPRESSION_LZW = 5
const TIFF_PREDICTOR_HORIZONTAL = 2

export const TIFF_COMPRESSION_JPEG = 7
export const TIFF_COMPRESSION_DEFLATE = 8
export const TIFF_COMPRESSION_ADOBE_DEFLATE = 32946
// JPEG XR, each tile or strip a whole JPEG XR image. CZI subblocks are
// decoded under this code (see src/codecs/jpegXr.ts).
export const TIFF_COMPRESSION_JPEG_XR = 22610

const TIFF_COMPRESSION_JPEG_2000 = 34712
const TIFF_COMPRESSION_JPEG_2000_LOSSLESS = 33003
const TIFF_COMPRESSION_JPEG_2000_LOSSY = 33004
const TIFF_COMPRESSION_JPEG_2000_LEGACY = 33005

export const JPEG_2000_COMPRESSION_CODES: ReadonlySet<number> = new Set([
  TIFF_COMPRESSION_JPEG_2000,
  TIFF_COMPRESSION_JPEG_2000_LOSSLESS,
  TIFF_COMPRESSION_JPEG_2000_LOSSY,
  TIFF_COMPRESSION_JPEG_2000_LEGACY,
])

export interface TiffTileDecodeMetadata {
  readonly compression?: number
  readonly tileWidth?: number
  readonly tileHeight?: number
  readonly bitsPerSample?: readonly number[]
  readonly samplesPerPixel?: number
  readonly predictor?: number
  readonly planarConfiguration?: number
  readonly planarSampleByteLengths?: readonly number[]
  // TIFF PhotometricInterpretation: 2 RGB, 6 YCbCr.
  readonly photometric?: number
  // TIFF SampleFormat: 1 unsigned integer (the default), 2 signed integer,
  // 3 floating point. Only label images read it.
  readonly sampleFormat?: number
  readonly littleEndian?: boolean
  readonly jpegTables?: Uint8Array
  // JPEG: decode only each 8 x 8 block's DC term, one pixel per block, for
  // an image an eighth of the size. `tileWidth` and `tileHeight` are then
  // that image's size.
  readonly jpegDcOnly?: boolean
  // JPEG: decode 8-bit RGB or YCbCr with the browser's decoder where it can,
  // several times faster than geotiff's (NDPI blocks, plan 19), and with
  // geotiff's where it cannot.
  readonly jpegBrowserDecode?: boolean
}

export async function decodeTiffTilePixels(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata = {},
): Promise<DecodedJpeg2000> {
  if (
    isPlanarSeparatedMultiSample(metadata) &&
    (metadata.compression !== undefined || metadata.planarSampleByteLengths !== undefined)
  ) {
    return decodePlanarSeparatedTile(bytes, metadata)
  }

  if (
    metadata.compression === undefined ||
    JPEG_2000_COMPRESSION_CODES.has(metadata.compression)
  ) {
    return decodeJpeg2000(bytes)
  }

  return decodeGeotiffCompressedTile(bytes, metadata)
}

async function decodeGeotiffCompressedTile(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
): Promise<DecodedJpeg2000> {
  const tileWidth = positiveInteger(metadata.tileWidth, 'tile width')
  const tileHeight = positiveInteger(metadata.tileHeight, 'tile height')
  const bitsPerSample =
    metadata.bitsPerSample === undefined || metadata.bitsPerSample.length === 0
      ? [8]
      : [...metadata.bitsPerSample]
  const samplesPerPixel = metadata.samplesPerPixel ?? bitsPerSample.length
  const pixels = pixelsFromDecodedBuffer(await decodeTiffChunkSamples(bytes, metadata), {
    bitsPerSample,
    littleEndian: metadata.littleEndian ?? true,
    samplesPerPixel,
    tileHeight,
    tileWidth,
  })

  return {
    pixels,
    width: tileWidth,
    height: tileHeight,
    samplesPerPixel,
  }
}

// The sample bytes of one tile or strip (`tileWidth` by `tileHeight`
// pixels), decompressed but in the file's byte order. JPEG YCbCr comes back
// as RGB, as does JPEG XR stored blue-green-red.
export async function decodeTiffChunkSamples(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
): Promise<ArrayBufferLike> {
  const compression = metadata.compression ?? TIFF_COMPRESSION_NONE
  const tileWidth = positiveInteger(metadata.tileWidth, 'tile width')
  const tileHeight = positiveInteger(metadata.tileHeight, 'tile height')
  const bitsPerSample =
    metadata.bitsPerSample === undefined || metadata.bitsPerSample.length === 0
      ? [8]
      : [...metadata.bitsPerSample]
  const samplesPerPixel = metadata.samplesPerPixel ?? bitsPerSample.length
  const predictor = metadata.predictor ?? 1
  const planarConfiguration = metadata.planarConfiguration ?? 1

  if (samplesPerPixel !== 1 && samplesPerPixel !== 3 && samplesPerPixel !== 4) {
    throw new Error(
      `Unsupported TIFF tile sample count ${samplesPerPixel}. Supported values are 1, 3, and 4.`,
    )
  }

  if (samplesPerPixel > 1 && planarConfiguration !== 1) {
    throw new Error(
      `Unsupported TIFF planar configuration ${planarConfiguration} for multi-sample tiles.`,
    )
  }

  if (
    compression === TIFF_COMPRESSION_JPEG &&
    metadata.jpegBrowserDecode === true &&
    metadata.jpegDcOnly !== true &&
    samplesPerPixel === 3 &&
    bitsPerSample.every((bits) => bits === 8)
  ) {
    const samples = await decodeJpegTileSamples(
      {
        bytes,
        ...(metadata.jpegTables === undefined ? {} : { tables: metadata.jpegTables }),
        ...(metadata.photometric === undefined
          ? {}
          : { photometric: metadata.photometric }),
      },
      tileWidth,
      tileHeight,
    )

    if (samples !== undefined) {
      return samples.buffer
    }
  }

  // geotiff's LZW decoder has room for codes up to 4092 and loops until it
  // runs out of memory on higher ones, which tifffile (imagecodecs) writes,
  // so LZW is decoded here.
  const decodedBuffer =
    compression === TIFF_COMPRESSION_NONE
      ? copyToArrayBuffer(bytes)
      : compression === TIFF_COMPRESSION_LZW &&
          (predictor === 1 || predictor === TIFF_PREDICTOR_HORIZONTAL)
        ? undoPredictor(
            decompressTiffLzw(
              bytes,
              decodedByteLength(tileWidth, tileHeight, bitsPerSample, samplesPerPixel),
            ),
            {
              predictor,
              width: tileWidth,
              bitsPerSample: bitsPerSample[0] ?? 8,
              samplesPerPixel,
              littleEndian: metadata.littleEndian ?? true,
            },
          )
        : compression === TIFF_COMPRESSION_JPEG_XR
          ? await decodeJpegXrSamples(bytes, {
              width: tileWidth,
              height: tileHeight,
              samplesPerPixel,
              bitsPerSample: bitsPerSample[0] ?? 8,
              littleEndian: metadata.littleEndian ?? true,
            })
          : compression === TIFF_COMPRESSION_JPEG && metadata.jpegDcOnly === true
            ? decodeDcOnlyJpeg(bytes, metadata, {
                samplesPerPixel,
                tileHeight,
                tileWidth,
              })
            : compression === TIFF_COMPRESSION_JPEG && (bitsPerSample[0] ?? 8) > 8
              ? decodeHighBitDepthJpeg(bytes, metadata, {
                  samplesPerPixel,
                  tileHeight,
                  tileWidth,
                })
              : await decodeWithGeotiff(bytes, {
                  bitsPerSample,
                  compression,
                  ...(metadata.jpegTables === undefined
                    ? {}
                    : { jpegTables: metadata.jpegTables }),
                  littleEndian: metadata.littleEndian ?? true,
                  planarConfiguration,
                  predictor,
                  samplesPerPixel,
                  tileHeight,
                  tileWidth,
                })

  // geotiff's JPEG decoder returns the stream's components unconverted.
  if (
    compression === TIFF_COMPRESSION_JPEG &&
    (bitsPerSample[0] ?? 8) <= 8 &&
    jpegTileColorSpace({
      bytes,
      ...(metadata.jpegTables === undefined ? {} : { tables: metadata.jpegTables }),
      ...(metadata.photometric === undefined
        ? {}
        : { photometric: metadata.photometric }),
    }) === 'ycbcr'
  ) {
    convertYCbCrToRgb(new Uint8Array(decodedBuffer))
  }

  return decodedBuffer
}

// An 8-bit JPEG at an eighth of its size, one pixel per block (see
// jpegDcOnly).
function decodeDcOnlyJpeg(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
  size: {
    readonly samplesPerPixel: number
    readonly tileHeight: number
    readonly tileWidth: number
  },
): ArrayBuffer {
  const image = decodeSequentialJpeg(bytes, metadata.jpegTables, { dcOnly: true })
  const { samplesPerPixel, tileHeight, tileWidth } = size

  if (image.components !== samplesPerPixel || image.precision !== 8) {
    throw new Error(
      `The JPEG has ${image.components} ${image.precision}-bit components; the TIFF says ${samplesPerPixel} 8-bit samples per pixel.`,
    )
  }

  const output = new Uint8Array(tileWidth * tileHeight * samplesPerPixel)
  const rowBytes = Math.min(image.width, tileWidth) * samplesPerPixel

  for (let y = 0; y < Math.min(image.height, tileHeight); y += 1) {
    const source = y * image.width * samplesPerPixel
    output.set(
      image.data.subarray(source, source + rowBytes),
      y * tileWidth * samplesPerPixel,
    )
  }

  return output.buffer
}

// 12-bit JPEG tiles (MERSCOPE `.vzg` pyramids), which geotiff's decoder
// clips to 8 bits, as 16-bit samples in the file's byte order.
function decodeHighBitDepthJpeg(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
  size: {
    readonly samplesPerPixel: number
    readonly tileHeight: number
    readonly tileWidth: number
  },
): ArrayBuffer {
  const image = decodeSequentialJpeg(bytes, metadata.jpegTables)
  const { samplesPerPixel, tileHeight, tileWidth } = size

  if (image.components !== samplesPerPixel) {
    throw new Error(
      `The JPEG tile has ${image.components} components; the TIFF says ${samplesPerPixel} samples per pixel.`,
    )
  }

  const output = new ArrayBuffer(tileWidth * tileHeight * samplesPerPixel * 2)
  const view = new DataView(output)
  const littleEndian = metadata.littleEndian ?? true
  const width = Math.min(image.width, tileWidth)
  const height = Math.min(image.height, tileHeight)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let sample = 0; sample < samplesPerPixel; sample += 1) {
        view.setUint16(
          ((y * tileWidth + x) * samplesPerPixel + sample) * 2,
          image.data[(y * image.width + x) * samplesPerPixel + sample] ?? 0,
          littleEndian,
        )
      }
    }
  }

  return output
}

async function decodePlanarSeparatedTile(
  bytes: Uint8Array,
  metadata: TiffTileDecodeMetadata,
): Promise<DecodedJpeg2000> {
  const compression = metadata.compression
  const tileWidth = positiveInteger(metadata.tileWidth, 'tile width')
  const tileHeight = positiveInteger(metadata.tileHeight, 'tile height')
  const bitsPerSample =
    metadata.bitsPerSample === undefined || metadata.bitsPerSample.length === 0
      ? [8]
      : [...metadata.bitsPerSample]
  const samplesPerPixel = metadata.samplesPerPixel ?? bitsPerSample.length

  if (samplesPerPixel !== 3 && samplesPerPixel !== 4) {
    throw new Error(
      `Unsupported TIFF tile sample count ${samplesPerPixel}. Supported values are 3 and 4 for separated planar tiles.`,
    )
  }

  const sampleChunks = splitPlanarSampleBytes(bytes, {
    bitsPerSample,
    compression,
    lengths: metadata.planarSampleByteLengths,
    samplesPerPixel,
    tileHeight,
    tileWidth,
  })
  const decodedPlanes = await Promise.all(
    sampleChunks.map((sampleBytes, sampleIndex) =>
      decodeTiffTilePixels(
        sampleBytes,
        singleSampleMetadata(metadata, bitsPerSample, sampleIndex, tileWidth, tileHeight),
      ),
    ),
  )
  const firstPlane = decodedPlanes[0]

  if (firstPlane === undefined) {
    throw new Error('Separated planar TIFF tile did not contain any sample planes.')
  }

  for (const plane of decodedPlanes) {
    if (plane.width !== firstPlane.width || plane.height !== firstPlane.height) {
      throw new Error('Separated planar TIFF tile sample planes have mismatched sizes.')
    }

    if ((plane.samplesPerPixel ?? 1) !== 1) {
      throw new Error('Separated planar TIFF sample chunk decoded multiple samples.')
    }
  }

  return {
    pixels: interleavePlanarPixels(
      decodedPlanes.map((plane) => plane.pixels),
      firstPlane.width * firstPlane.height,
      samplesPerPixel,
    ),
    width: firstPlane.width,
    height: firstPlane.height,
    samplesPerPixel,
  }
}

function isPlanarSeparatedMultiSample(metadata: TiffTileDecodeMetadata): boolean {
  const bitsPerSample =
    metadata.bitsPerSample === undefined || metadata.bitsPerSample.length === 0
      ? [8]
      : metadata.bitsPerSample
  const samplesPerPixel = metadata.samplesPerPixel ?? bitsPerSample.length

  return samplesPerPixel > 1 && (metadata.planarConfiguration ?? 1) === 2
}

function splitPlanarSampleBytes(
  bytes: Uint8Array,
  options: {
    readonly bitsPerSample: readonly number[]
    readonly compression: number | undefined
    readonly lengths: readonly number[] | undefined
    readonly samplesPerPixel: number
    readonly tileHeight: number
    readonly tileWidth: number
  },
): readonly Uint8Array[] {
  if (options.lengths !== undefined) {
    if (options.lengths.length !== options.samplesPerPixel) {
      throw new Error(
        `TIFF planar sample byte lengths contain ${options.lengths.length} entries for ${options.samplesPerPixel} samples.`,
      )
    }

    const totalLength = options.lengths.reduce((sum, length) => sum + length, 0)

    if (totalLength !== bytes.byteLength) {
      throw new Error(
        `TIFF planar sample byte lengths total ${totalLength} bytes, but tile payload contains ${bytes.byteLength} bytes.`,
      )
    }

    let offset = 0

    return options.lengths.map((length) => {
      const chunk = bytes.slice(offset, offset + length)

      offset += length
      return chunk
    })
  }

  if (options.compression !== TIFF_COMPRESSION_NONE) {
    throw new Error(
      'Missing TIFF planar sample byte lengths for compressed multi-sample tile.',
    )
  }

  let offset = 0

  return Array.from({ length: options.samplesPerPixel }, (_unused, sampleIndex) => {
    const sampleByteLength = decodedByteLength(
      options.tileWidth,
      options.tileHeight,
      [options.bitsPerSample[sampleIndex] ?? options.bitsPerSample[0] ?? 8],
      1,
    )
    const chunk = bytes.slice(offset, offset + sampleByteLength)

    offset += sampleByteLength
    return chunk
  })
}

function singleSampleMetadata(
  metadata: TiffTileDecodeMetadata,
  bitsPerSample: readonly number[],
  sampleIndex: number,
  tileWidth: number,
  tileHeight: number,
): TiffTileDecodeMetadata {
  return {
    ...(metadata.compression === undefined ? {} : { compression: metadata.compression }),
    tileWidth,
    tileHeight,
    bitsPerSample: [bitsPerSample[sampleIndex] ?? bitsPerSample[0] ?? 8],
    samplesPerPixel: 1,
    ...(metadata.predictor === undefined ? {} : { predictor: metadata.predictor }),
    planarConfiguration: 1,
    ...(metadata.littleEndian === undefined
      ? {}
      : { littleEndian: metadata.littleEndian }),
    ...(metadata.jpegTables === undefined ? {} : { jpegTables: metadata.jpegTables }),
  }
}

function interleavePlanarPixels(
  planes: readonly Jpeg2000Pixels[],
  pixelCount: number,
  samplesPerPixel: number,
): Jpeg2000Pixels {
  const firstPlane = planes[0]

  if (firstPlane === undefined) {
    throw new Error('Separated planar TIFF tile did not contain any sample planes.')
  }

  const useUint16 = firstPlane instanceof Uint16Array
  const pixels = useUint16
    ? new Uint16Array(pixelCount * samplesPerPixel)
    : new Uint8Array(pixelCount * samplesPerPixel)

  for (let sampleIndex = 0; sampleIndex < samplesPerPixel; sampleIndex += 1) {
    const plane = planes[sampleIndex]

    if (plane === undefined) {
      continue
    }

    if (plane instanceof Uint16Array !== useUint16) {
      throw new Error('Separated planar TIFF tile sample planes have mixed bit depths.')
    }

    const availablePixels = Math.min(pixelCount, plane.length)

    for (let pixelIndex = 0; pixelIndex < availablePixels; pixelIndex += 1) {
      pixels[pixelIndex * samplesPerPixel + sampleIndex] = plane[pixelIndex] ?? 0
    }
  }

  return pixels
}

function pixelsFromDecodedBuffer(
  buffer: ArrayBufferLike,
  options: {
    readonly bitsPerSample: readonly number[]
    readonly littleEndian: boolean
    readonly samplesPerPixel: number
    readonly tileHeight: number
    readonly tileWidth: number
  },
): Jpeg2000Pixels {
  const bitsPerSample = options.bitsPerSample[0] ?? 8
  const sampleCount = options.tileWidth * options.tileHeight * options.samplesPerPixel

  if (bitsPerSample <= 8) {
    return copyUint8Pixels(buffer, sampleCount)
  }

  if (bitsPerSample <= 16) {
    return copyUint16Pixels(buffer, sampleCount, options.littleEndian)
  }

  throw new Error(
    `Unsupported TIFF tile bit depth ${bitsPerSample}. Only 8-bit and 16-bit tiles are supported.`,
  )
}

async function decodeWithGeotiff(
  bytes: Uint8Array,
  options: {
    readonly bitsPerSample: readonly number[]
    readonly compression: number
    readonly jpegTables?: Uint8Array
    readonly littleEndian: boolean
    readonly planarConfiguration: number
    readonly predictor: number
    readonly samplesPerPixel: number
    readonly tileHeight: number
    readonly tileWidth: number
  },
): Promise<ArrayBufferLike> {
  // geotiff undoes the horizontal predictor on samples in the machine's
  // (little-endian) byte order, which garbles a big-endian file's (EXP-332),
  // so it is undone here in the file's byte order, as for LZW.
  const ownPredictor =
    options.predictor === TIFF_PREDICTOR_HORIZONTAL &&
    options.compression !== TIFF_COMPRESSION_JPEG
  const decoderParameters = {
    bitsPerSample: [...options.bitsPerSample],
    ...(options.jpegTables === undefined ? {} : { JPEGTables: options.jpegTables }),
    planarConfiguration: options.planarConfiguration,
    predictor: ownPredictor ? 1 : options.predictor,
    samplesPerPixel: options.samplesPerPixel,
    tileHeight: options.tileHeight,
    tileWidth: options.tileWidth,
  }

  const decoder = await getDecoder(options.compression, decoderParameters)
  const decoded = await decoder.decode(copyToArrayBuffer(bytes))

  return ownPredictor
    ? undoPredictor(
        decoded instanceof ArrayBuffer
          ? decoded
          : copyToArrayBuffer(new Uint8Array(decoded)),
        {
          predictor: options.predictor,
          width: options.tileWidth,
          bitsPerSample: options.bitsPerSample[0] ?? 8,
          samplesPerPixel: options.samplesPerPixel,
          littleEndian: options.littleEndian,
        },
      )
    : decoded
}

function decodedByteLength(
  tileWidth: number,
  tileHeight: number,
  bitsPerSample: readonly number[],
  samplesPerPixel: number,
): number {
  const bits = bitsPerSample[0] ?? 8
  const bytesPerSample = Math.ceil(bits / 8)

  return tileWidth * tileHeight * bytesPerSample * samplesPerPixel
}

// Undoes horizontal differencing (Predictor 2) in place: each sample after a
// row's first pixel is stored as the difference from the sample one pixel to
// its left.
function undoPredictor(
  buffer: ArrayBuffer,
  options: {
    readonly predictor: number
    readonly width: number
    readonly bitsPerSample: number
    readonly samplesPerPixel: number
    readonly littleEndian: boolean
  },
): ArrayBuffer {
  if (options.predictor !== TIFF_PREDICTOR_HORIZONTAL) {
    return buffer
  }

  const { samplesPerPixel: stride, bitsPerSample } = options
  const rowSamples = options.width * stride

  if (bitsPerSample === 8) {
    const samples = new Uint8Array(buffer)

    for (let rowStart = 0; rowStart < samples.length; rowStart += rowSamples) {
      const rowEnd = Math.min(samples.length, rowStart + rowSamples)

      for (let index = rowStart + stride; index < rowEnd; index += 1) {
        samples[index] = (samples[index] ?? 0) + (samples[index - stride] ?? 0)
      }
    }

    return buffer
  }

  if (bitsPerSample === 32) {
    // Label images (Cellpose masks over 65,535 cells); sums wrap like the
    // writer's differences.
    const view = new DataView(buffer)
    const sampleCount = Math.floor(buffer.byteLength / 4)

    for (let rowStart = 0; rowStart < sampleCount; rowStart += rowSamples) {
      const rowEnd = Math.min(sampleCount, rowStart + rowSamples)

      for (let index = rowStart + stride; index < rowEnd; index += 1) {
        view.setUint32(
          index * 4,
          (view.getUint32(index * 4, options.littleEndian) +
            view.getUint32((index - stride) * 4, options.littleEndian)) >>>
            0,
          options.littleEndian,
        )
      }
    }

    return buffer
  }

  if (bitsPerSample !== 16) {
    throw new Error(
      `Unsupported TIFF predictor bit depth ${bitsPerSample}. Only 8-, 16- and 32-bit samples are supported.`,
    )
  }

  const view = new DataView(buffer)
  const sampleCount = Math.floor(buffer.byteLength / 2)

  for (let rowStart = 0; rowStart < sampleCount; rowStart += rowSamples) {
    const rowEnd = Math.min(sampleCount, rowStart + rowSamples)

    for (let index = rowStart + stride; index < rowEnd; index += 1) {
      view.setUint16(
        index * 2,
        view.getUint16(index * 2, options.littleEndian) +
          view.getUint16((index - stride) * 2, options.littleEndian),
        options.littleEndian,
      )
    }
  }

  return buffer
}

function decompressTiffLzw(bytes: Uint8Array, expectedByteLength: number): ArrayBuffer {
  const output = new Uint8Array(expectedByteLength)
  const prefixes = new Uint16Array(4096)
  const suffixes = new Uint8Array(4096)
  const stack = new Uint8Array(4096)
  let codeSize = 9
  let nextCode = 258
  let bitOffset = 0
  let outputOffset = 0
  let previousCode = -1

  const resetDictionary = () => {
    codeSize = 9
    nextCode = 258
    previousCode = -1
  }

  const readCode = (): number => {
    if (bitOffset + codeSize > bytes.length * 8) {
      return 257
    }

    let code = 0

    for (let bit = 0; bit < codeSize; bit += 1) {
      const absoluteBit = bitOffset + bit
      const byte = bytes[absoluteBit >> 3] ?? 0
      const shift = 7 - (absoluteBit & 7)
      code = (code << 1) | ((byte >> shift) & 1)
    }

    bitOffset += codeSize
    return code
  }

  const writeByte = (value: number) => {
    if (outputOffset < output.length) {
      output[outputOffset] = value
    }

    outputOffset += 1
  }

  const firstByteForCode = (code: number): number => {
    let current = code

    while (current >= 256) {
      current = prefixes[current] ?? 0
    }

    return current
  }

  const writeCode = (code: number): number => {
    if (code < 256) {
      writeByte(code)
      return code
    }

    let stackLength = 0
    let current = code

    while (current >= 256) {
      stack[stackLength] = suffixes[current] ?? 0
      stackLength += 1
      current = prefixes[current] ?? 0
    }

    const firstByte = current
    writeByte(firstByte)

    for (let index = stackLength - 1; index >= 0; index -= 1) {
      writeByte(stack[index] ?? 0)
    }

    return firstByte
  }

  const addDictionaryEntry = (prefix: number, suffix: number) => {
    if (nextCode >= 4096) {
      return
    }

    prefixes[nextCode] = prefix
    suffixes[nextCode] = suffix
    nextCode += 1

    if (nextCode + 1 >= 2 ** codeSize && codeSize < 12) {
      codeSize += 1
    }
  }

  resetDictionary()

  while (outputOffset < output.length) {
    const code = readCode()

    if (code === 257) {
      break
    }

    if (code === 256) {
      resetDictionary()
      continue
    }

    if (previousCode < 0) {
      writeCode(code)
      previousCode = code
      continue
    }

    if (code < nextCode) {
      const firstByte = writeCode(code)
      addDictionaryEntry(previousCode, firstByte)
      previousCode = code
      continue
    }

    if (code === nextCode) {
      const firstByte = firstByteForCode(previousCode)
      writeCode(previousCode)
      writeByte(firstByte)
      addDictionaryEntry(previousCode, firstByte)
      previousCode = code
      continue
    }

    throw new Error(`Invalid TIFF LZW code ${code}.`)
  }

  return output.buffer
}

function copyUint8Pixels(buffer: ArrayBufferLike, pixelCount: number): Uint8Array {
  const source = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, pixelCount))
  const pixels = new Uint8Array(pixelCount)

  pixels.set(source)
  return pixels
}

function copyUint16Pixels(
  buffer: ArrayBufferLike,
  pixelCount: number,
  littleEndian: boolean,
): Uint16Array {
  const view = new DataView(buffer)
  const availablePixels = Math.min(pixelCount, Math.floor(buffer.byteLength / 2))
  const pixels = new Uint16Array(pixelCount)

  for (let index = 0; index < availablePixels; index += 1) {
    pixels[index] = view.getUint16(index * 2, littleEndian)
  }

  return pixels
}

function positiveInteger(value: number | undefined, label: string): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Missing TIFF ${label} for tile decode.`)
  }

  return Math.floor(value)
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)

  copy.set(bytes)
  return copy.buffer
}
