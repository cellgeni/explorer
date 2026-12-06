// A decoded PNG or JPEG, and the halved levels the loader shows it at. The
// file has no pyramid and is decoded whole, so each level is made from the
// one before it by averaging blocks of 2 × 2 pixels, until a level fits in
// one tile: zoomed out, the canvas then reads a few small tiles rather than
// every tile of full resolution.

export type RasterSamples = Uint8Array | Uint16Array

export interface RasterLevel {
  readonly width: number
  readonly height: number
  // Samples interleaved by pixel, row by row: 8-bit in a Uint8Array, 16-bit
  // in a Uint16Array (in the platform's byte order).
  readonly data: RasterSamples
}

export interface RasterPixels extends RasterLevel {
  // 1 (grey), 3 (red, green, blue) or 4 (and alpha).
  readonly samplesPerPixel: 1 | 3 | 4
  readonly bitsPerSample: 8 | 16
}

export function rasterSampleBytes(pixels: Pick<RasterPixels, 'bitsPerSample'>): 1 | 2 {
  return pixels.bitsPerSample === 16 ? 2 : 1
}

// The image and its halvings, finest first, down to the first that fits in
// `tileSize` × `tileSize`.
export function rasterLevels(pixels: RasterPixels, tileSize: number): RasterLevel[] {
  const levels: RasterLevel[] = [pixels]
  let level: RasterLevel = pixels

  while (level.width > tileSize || level.height > tileSize) {
    level = halvedRasterLevel(level, pixels.samplesPerPixel)
    levels.push(level)
  }

  return levels
}

// Each pixel the mean of the 2 × 2 block it covers, rounded to the nearest;
// at an odd right or bottom edge, of the pixels there are.
export function halvedRasterLevel(
  level: RasterLevel,
  samplesPerPixel: number,
): RasterLevel {
  const { width, height, data: source } = level
  const halfWidth = Math.ceil(width / 2)
  const halfHeight = Math.ceil(height / 2)
  const data =
    source instanceof Uint16Array
      ? new Uint16Array(halfWidth * halfHeight * samplesPerPixel)
      : new Uint8Array(halfWidth * halfHeight * samplesPerPixel)
  const rowSamples = width * samplesPerPixel

  for (let y = 0; y < halfHeight; y += 1) {
    const top = 2 * y * rowSamples
    // The last row of an odd height stands for both.
    const bottom = 2 * y + 1 < height ? top + rowSamples : top
    let target = y * halfWidth * samplesPerPixel

    for (let x = 0; x < halfWidth; x += 1) {
      const left = 2 * x * samplesPerPixel
      const right = 2 * x + 1 < width ? left + samplesPerPixel : left

      for (let sample = 0; sample < samplesPerPixel; sample += 1) {
        const sum =
          (source[top + left + sample] ?? 0) +
          (source[top + right + sample] ?? 0) +
          (source[bottom + left + sample] ?? 0) +
          (source[bottom + right + sample] ?? 0)

        data[target] = (sum + 2) >> 2
        target += 1
      }
    }
  }

  return { width: halfWidth, height: halfHeight, data }
}

export function rasterLevelBytes(levels: readonly RasterLevel[]): number {
  return levels.reduce((total, level) => total + level.data.byteLength, 0)
}
