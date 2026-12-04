declare module 'jpegxr' {
  export interface JpegXrPixelInfo {
    readonly channels: number
    // jxrlib's colour format: 'YOnly' (grey), 'RGB', 'CMYK', 'NComponent'…
    readonly colorFormat: string
    // '8', '16', or '16Fixed', '16Float', '32Float', '5', '10', '565'…
    readonly bitDepth: string
    readonly bitsPerPixel: number
    readonly hasAlpha: boolean
    // Sic: the package spells it so.
    readonly premultipledAlpha: boolean
    // The samples come blue first rather than red.
    readonly bgr: boolean
  }

  export interface JpegXrDecodedImage {
    readonly width: number
    readonly height: number
    readonly pixelInfo: JpegXrPixelInfo
    // Rows of `width * bitsPerPixel / 8` bytes, samples in the machine's
    // byte order; a copy out of the module's memory, with a buffer of its
    // own.
    readonly bytes: Uint8Array<ArrayBuffer>
  }

  export interface JpegXrCodec {
    decode(bytes: Uint8Array): JpegXrDecodedImage
  }

  export default function createJpegXrCodec(): Promise<JpegXrCodec>
}
