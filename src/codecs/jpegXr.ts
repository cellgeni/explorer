import type { JpegXrCodec } from 'jpegxr'

// JPEG XR (ITU-T T.832, once Microsoft's HD Photo), which Zeiss stores in
// most Axioscan CZI files. No browser decodes it; Microsoft's jxrlib does,
// built to WebAssembly in the `jpegxr` package, which gives the samples as
// the image stores them. Grey and red-green-blue images of 8- or 16-bit
// samples are read; blue-green-red ones (Zeiss's Bgr24) are turned
// red-green-blue, as imagecodecs (and so czifile) returns them.

export interface JpegXrImage {
  readonly width: number
  readonly height: number
  readonly samplesPerPixel: 1 | 3
  readonly bitsPerSample: 8 | 16
  // Samples interleaved, row by row, red first, 16-bit ones little-endian.
  readonly samples: Uint8Array<ArrayBuffer>
}

let codecPromise: Promise<JpegXrCodec> | null = null

export async function decodeJpegXr(bytes: Uint8Array): Promise<JpegXrImage> {
  const codec = await jpegXrCodec()
  let image: ReturnType<JpegXrCodec['decode']>

  try {
    image = codec.decode(bytes)
  } catch (cause) {
    // A trap (out-of-bounds access on a damaged stream) can leave the
    // module's memory inconsistent, so the next image gets a new module.
    if (cause instanceof WebAssembly.RuntimeError) codecPromise = null
    throw new Error(
      `The JPEG XR image could not be decoded (${cause instanceof Error ? cause.message : String(cause)}).`,
      { cause },
    )
  }

  const { pixelInfo } = image
  const samplesPerPixel =
    pixelInfo.colorFormat === 'YOnly' && pixelInfo.channels === 1
      ? 1
      : pixelInfo.colorFormat === 'RGB' && pixelInfo.channels === 3
        ? 3
        : undefined
  const bitsPerSample =
    pixelInfo.bitDepth === '8' ? 8 : pixelInfo.bitDepth === '16' ? 16 : undefined

  if (
    samplesPerPixel === undefined ||
    bitsPerSample === undefined ||
    pixelInfo.hasAlpha ||
    pixelInfo.bitsPerPixel !== samplesPerPixel * bitsPerSample
  ) {
    throw new Error(
      `The JPEG XR image stores ${pixelInfo.channels.toString()} ${pixelInfo.colorFormat} channel(s) of ${pixelInfo.bitDepth}-bit samples${pixelInfo.hasAlpha ? ' with alpha' : ''}; the viewer reads grey or RGB images of 8- or 16-bit samples.`,
    )
  }

  const samples = image.bytes

  if (pixelInfo.bgr && samplesPerPixel === 3) {
    swapRedBlue(samples, bitsPerSample)
  }

  return {
    width: image.width,
    height: image.height,
    samplesPerPixel,
    bitsPerSample,
    samples,
  }
}

export interface JpegXrSampleLayout {
  readonly width: number
  readonly height: number
  readonly samplesPerPixel: number
  readonly bitsPerSample: number
  // The byte order 16-bit samples are wanted in (little-endian by default).
  readonly littleEndian?: boolean
}

// An image's samples, which must be the size and layout the container says.
export async function decodeJpegXrSamples(
  bytes: Uint8Array,
  layout: JpegXrSampleLayout,
): Promise<ArrayBuffer> {
  const image = await decodeJpegXr(bytes)

  if (
    image.width !== layout.width ||
    image.height !== layout.height ||
    image.samplesPerPixel !== layout.samplesPerPixel ||
    image.bitsPerSample !== layout.bitsPerSample
  ) {
    throw new Error(
      `The JPEG XR image is ${describeLayout(image)}; ${describeLayout(layout)} were expected.`,
    )
  }

  if (layout.littleEndian === false && image.bitsPerSample === 16) {
    swapBytePairs(image.samples)
  }

  return image.samples.buffer
}

function describeLayout(layout: JpegXrSampleLayout): string {
  return `${layout.width.toString()} × ${layout.height.toString()} pixels of ${layout.samplesPerPixel.toString()} ${layout.bitsPerSample.toString()}-bit sample(s)`
}

function swapRedBlue(samples: Uint8Array<ArrayBuffer>, bitsPerSample: 8 | 16): void {
  const values =
    bitsPerSample === 8
      ? samples
      : new Uint16Array(samples.buffer, samples.byteOffset, samples.byteLength / 2)

  for (let index = 0; index + 2 < values.length; index += 3) {
    const blue = values[index] ?? 0
    values[index] = values[index + 2] ?? 0
    values[index + 2] = blue
  }
}

function swapBytePairs(samples: Uint8Array): void {
  for (let index = 0; index + 1 < samples.length; index += 2) {
    const low = samples[index] ?? 0
    samples[index] = samples[index + 1] ?? 0
    samples[index + 1] = low
  }
}

function jpegXrCodec(): Promise<JpegXrCodec> {
  codecPromise ??= import('jpegxr')
    .then(({ default: createJpegXrCodec }) => createJpegXrCodec())
    .catch((cause: unknown) => {
      // Lets the next image load the module again after a failure.
      codecPromise = null
      throw cause
    })
  return codecPromise
}
