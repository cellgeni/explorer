// Bands of whole rows of an uncompressed frame (CZI, LIF), read once for
// every tile across them, and one channel's tile cut from them (ND2, LIF).
// Moved from cziLoader.ts and nd2Loader.ts unchanged.

// Bands of rows aim for this size, the persistent byte-range cache's entry
// limit.
export const BAND_TARGET_BYTES = 8 * 1024 * 1024

export interface RowBand {
  // The frame row the band starts at.
  readonly top: number
  readonly bytes: Uint8Array
}

export interface RowBandLayout {
  readonly bandRows: number
  readonly bandCount: number
}

// Bands of whole rows, of about BAND_TARGET_BYTES each and no more, split
// evenly over the frame.
export function rowBandLayout(rowBytes: number, height: number): RowBandLayout {
  const maxRows = Math.max(1, Math.floor(BAND_TARGET_BYTES / rowBytes))
  const bandCount = Math.ceil(height / maxRows)

  return { bandRows: Math.ceil(height / bandCount), bandCount }
}

export function bandsForRows(
  layout: RowBandLayout,
  top: number,
  bottom: number,
): number[] {
  const first = Math.floor(top / layout.bandRows)
  const last = Math.min(layout.bandCount - 1, Math.floor((bottom - 1) / layout.bandRows))

  return Array.from({ length: last - first + 1 }, (_value, index) => first + index)
}

// Copies one channel's samples of the rows and columns in `window` from the
// bands into `tile` (`tileWidth` pixels per row, zero outside the window).
export function cutChannelTile(options: {
  readonly bands: readonly RowBand[]
  readonly tile: Uint8Array
  readonly window: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  readonly tileWidth: number
  readonly widthBytes: number
  // Bytes per pixel, every channel's together.
  readonly pixelBytes: number
  readonly channelOffsetBytes: number
  readonly channelPixelBytes: number
}): void {
  const { bands, tile, window, widthBytes, pixelBytes, channelPixelBytes } = options
  const tileRowBytes = options.tileWidth * channelPixelBytes
  const contiguous = channelPixelBytes === pixelBytes

  for (const band of bands) {
    const bandRows = Math.floor(band.bytes.byteLength / widthBytes)
    const firstRow = Math.max(window.top, band.top)
    const lastRow = Math.min(window.top + window.height, band.top + bandRows)

    for (let row = firstRow; row < lastRow; row += 1) {
      const source =
        (row - band.top) * widthBytes +
        window.left * pixelBytes +
        options.channelOffsetBytes
      const target = (row - window.top) * tileRowBytes

      if (contiguous) {
        tile.set(band.bytes.subarray(source, source + window.width * pixelBytes), target)
        continue
      }

      for (let x = 0; x < window.width; x += 1) {
        const from = source + x * pixelBytes
        const to = target + x * channelPixelBytes

        for (let byte = 0; byte < channelPixelBytes; byte += 1) {
          tile[to + byte] = band.bytes[from + byte] ?? 0
        }
      }
    }
  }
}
