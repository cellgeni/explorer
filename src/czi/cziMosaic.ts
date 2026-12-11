// CZI mosaics (plan 39, M3): slide scans and tile scans ZEN has not
// stitched, whose planes are many subblocks at their own coordinates. A
// scene is drawn from the top left of the box its full-resolution tiles
// cover, each tile at its coordinates, a later one in the mosaic's order (M)
// over an earlier one, as libCZI draws them. Zoomed-out levels come from the
// pyramid's reduced copies at the ratios the file has (2, 4, 8… or 3, 9…);
// a level a plane has no copies for is averaged from the copies, or the
// tiles, of the largest ratio that divides it, and levels are added, each
// twice the last, until one fits in a tile.
import type { CziImageLayout, CziTile } from './cziLayout'

export interface CziMosaicLevel {
  // Full-resolution pixels across for each of the level's.
  readonly ratio: number
  readonly width: number
  readonly height: number
}

export interface CziMosaic {
  // The largest scene's box, in full-resolution pixels: every scene is
  // shown at this size, from its own box's top left.
  readonly width: number
  readonly height: number
  readonly levels: readonly CziMosaicLevel[]
  // Each scene's top left, in the file's coordinates, by scene index.
  readonly origins: ReadonlyMap<number, { readonly left: number; readonly top: number }>
}

// The part of one subblock under a window of a level, in the pixels of the
// subblocks it is cut from (`ratio`): `factor` of them across make one of
// the level's.
export interface CziMosaicPiece {
  readonly tile: CziTile
  // The piece's corner in the subblock's stored pixels, and in the window
  // scaled by the factor.
  readonly sourceLeft: number
  readonly sourceTop: number
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface CziMosaicPieces {
  // The ratio of the subblocks the pieces are cut from.
  readonly ratio: number
  // Their pixels across for each of the level's.
  readonly factor: number
  // In drawing order.
  readonly pieces: readonly CziMosaicPiece[]
}

export interface CziWindow {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

// The mosaic's size and levels, from the scenes' full-resolution tiles and
// the ratios of every plane's copies.
export function cziMosaic(layout: CziImageLayout, tileSize: number): CziMosaic {
  const boxes = new Map<
    number,
    { left: number; top: number; right: number; bottom: number }
  >()
  const ratios = new Set<number>([1])

  for (const [key, tiles] of layout.tiles) {
    const scene = Number(key.split(':')[3] ?? 0)

    for (const tile of tiles) {
      ratios.add(tile.ratio)

      if (tile.ratio !== 1) {
        continue
      }

      const box = boxes.get(scene)
      const right = tile.x + tile.frame.width
      const bottom = tile.y + tile.frame.height

      boxes.set(
        scene,
        box === undefined
          ? { left: tile.x, top: tile.y, right, bottom }
          : {
              left: Math.min(box.left, tile.x),
              top: Math.min(box.top, tile.y),
              right: Math.max(box.right, right),
              bottom: Math.max(box.bottom, bottom),
            },
      )
    }
  }

  const width = Math.max(1, ...[...boxes.values()].map((box) => box.right - box.left))
  const height = Math.max(1, ...[...boxes.values()].map((box) => box.bottom - box.top))
  const levelRatios = [...ratios].sort((a, b) => a - b)
  const fits = (ratio: number) =>
    Math.ceil(width / ratio) <= tileSize && Math.ceil(height / ratio) <= tileSize

  // Levels past the coarsest that already fits are dropped; more are added
  // until one does.
  const firstFit = levelRatios.findIndex(fits)
  const kept = firstFit < 0 ? levelRatios : levelRatios.slice(0, firstFit + 1)

  while (!fits(kept.at(-1) ?? 1)) {
    kept.push((kept.at(-1) ?? 1) * 2)
  }

  return {
    width,
    height,
    levels: kept.map((ratio) => ({
      ratio,
      width: Math.ceil(width / ratio),
      height: Math.ceil(height / ratio),
    })),
    origins: new Map(
      [...boxes].map(([scene, box]) => [scene, { left: box.left, top: box.top }]),
    ),
  }
}

// The pieces of a plane's subblocks under `window` of the level of `ratio`:
// cut from its subblocks of the largest ratio that divides the level's,
// each placed at its coordinates from the scene's `origin`.
export function cziMosaicPieces(options: {
  readonly tiles: readonly CziTile[]
  readonly ratio: number
  readonly origin: { readonly left: number; readonly top: number }
  readonly window: CziWindow
}): CziMosaicPieces {
  const { tiles, origin, window } = options
  const sourceRatio = Math.max(
    1,
    ...tiles
      .map((tile) => tile.ratio)
      .filter((ratio) => ratio <= options.ratio && options.ratio % ratio === 0),
  )
  const factor = options.ratio / sourceRatio
  const left = window.left * factor
  const top = window.top * factor
  const right = left + window.width * factor
  const bottom = top + window.height * factor
  const pieces: CziMosaicPiece[] = []

  for (const tile of tiles) {
    if (tile.ratio !== sourceRatio) {
      continue
    }

    const x = Math.round((tile.x - origin.left) / sourceRatio)
    const y = Math.round((tile.y - origin.top) / sourceRatio)
    const pieceLeft = Math.max(left, x)
    const pieceTop = Math.max(top, y)
    const pieceRight = Math.min(right, x + tile.frame.width)
    const pieceBottom = Math.min(bottom, y + tile.frame.height)

    if (pieceRight > pieceLeft && pieceBottom > pieceTop) {
      pieces.push({
        tile,
        sourceLeft: pieceLeft - x,
        sourceTop: pieceTop - y,
        left: pieceLeft - left,
        top: pieceTop - top,
        width: pieceRight - pieceLeft,
        height: pieceBottom - pieceTop,
      })
    }
  }

  return { ratio: sourceRatio, factor, pieces }
}

// Averages each `factor`-pixel square of `source` (`width` × `height`
// pixels of `samplesPerPixel` samples of `sampleBytes` bytes, little-endian)
// over the pixels a subblock covered (`covered`, one byte a pixel), into
// `target` (`targetWidth` pixels a row); a square nothing covered is left as
// it is.
export function averageCoveredSquares(options: {
  readonly source: Uint8Array
  readonly covered: Uint8Array
  readonly width: number
  readonly height: number
  readonly factor: number
  readonly samplesPerPixel: number
  readonly sampleBytes: 1 | 2
  readonly target: Uint8Array
  readonly targetWidth: number
}): void {
  const { source, covered, width, height, factor, samplesPerPixel, sampleBytes } = options
  const pixelBytes = samplesPerPixel * sampleBytes
  const sums = new Float64Array(samplesPerPixel)
  const outWidth = Math.ceil(width / factor)
  const outHeight = Math.ceil(height / factor)

  for (let row = 0; row < outHeight; row += 1) {
    for (let col = 0; col < outWidth; col += 1) {
      let count = 0

      sums.fill(0)

      for (let y = row * factor; y < Math.min(height, (row + 1) * factor); y += 1) {
        for (let x = col * factor; x < Math.min(width, (col + 1) * factor); x += 1) {
          const pixel = y * width + x

          if (covered[pixel] === 0) {
            continue
          }

          count += 1

          for (let sample = 0; sample < samplesPerPixel; sample += 1) {
            const at = pixel * pixelBytes + sample * sampleBytes
            sums[sample] =
              (sums[sample] ?? 0) +
              (sampleBytes === 1
                ? (source[at] ?? 0)
                : (source[at] ?? 0) | ((source[at + 1] ?? 0) << 8))
          }
        }
      }

      if (count === 0) {
        continue
      }

      const out = (row * options.targetWidth + col) * pixelBytes

      for (let sample = 0; sample < samplesPerPixel; sample += 1) {
        const mean = Math.round((sums[sample] ?? 0) / count)
        const at = out + sample * sampleBytes

        options.target[at] = mean & 0xff

        if (sampleBytes === 2) {
          options.target[at + 1] = mean >> 8
        }
      }
    }
  }
}
