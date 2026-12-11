// Reduced levels made by the app for images whose files store none: each
// level halves the one above it, every pixel the rounded mean of the 2 × 2
// block it covers, until a level fits in one tile. A level's pixel is
// 2^level full-resolution pixels across, the last row and column cut to the
// image, as PNG and JPEG levels are (`src/raster/rasterPixels.ts`).

export interface HalvedLevelSize {
  readonly width: number
  readonly height: number
}

// The image and its halvings, down to the first that fits in one tile.
export function halvedLevelSizes(
  width: number,
  height: number,
  tileSize: number,
): readonly HalvedLevelSize[] {
  const sizes: HalvedLevelSize[] = [{ width, height }]
  let level = sizes[0] ?? { width, height }

  while (level.width > tileSize || level.height > tileSize) {
    level = { width: Math.ceil(level.width / 2), height: Math.ceil(level.height / 2) }
    sizes.push(level)
  }

  return sizes
}

// Halves `height` rows of `width` pixels of `samplesPerPixel` interleaved
// samples, each `sampleBytes` bytes, little-endian. An odd last column or
// row stands for both of its pair.
export function halveRows(options: {
  readonly source: Uint8Array
  readonly width: number
  readonly height: number
  readonly samplesPerPixel: number
  readonly sampleBytes: 1 | 2
}): Uint8Array {
  const { source, width, height, samplesPerPixel, sampleBytes } = options
  const halfWidth = Math.ceil(width / 2)
  const halfHeight = Math.ceil(height / 2)
  const pixelBytes = samplesPerPixel * sampleBytes
  const rowBytes = width * pixelBytes
  const output = new Uint8Array(halfWidth * halfHeight * pixelBytes)
  const read =
    sampleBytes === 1
      ? (offset: number) => source[offset] ?? 0
      : (offset: number) => (source[offset] ?? 0) | ((source[offset + 1] ?? 0) << 8)

  for (let y = 0; y < halfHeight; y += 1) {
    const top = 2 * y * rowBytes
    const bottom = 2 * y + 1 < height ? top + rowBytes : top
    let target = y * halfWidth * pixelBytes

    for (let x = 0; x < halfWidth; x += 1) {
      const left = 2 * x * pixelBytes
      const right = 2 * x + 1 < width ? left + pixelBytes : left

      for (let sample = 0; sample < samplesPerPixel; sample += 1) {
        const offset = sample * sampleBytes
        const mean =
          (read(top + left + offset) +
            read(top + right + offset) +
            read(bottom + left + offset) +
            read(bottom + right + offset) +
            2) >>
          2

        output[target] = mean & 0xff

        if (sampleBytes === 2) {
          output[target + 1] = mean >> 8
        }

        target += sampleBytes
      }
    }
  }

  return output
}
