import { micrometersPerPixelY, type BBox, type TileIndex } from '../data/coords'
import type { RegionLevel } from './regionGeometry'
import type { RegionLoader } from './regionPixels'

// A loader's levels for Segment Region (plan 45, D8), apart from the region
// reader so that the group can list them without loading the reader.

// A loader's levels, finest first: each level's size from its tiles and its
// pixel size from its first tile.
export function regionLevels(loader: RegionLoader): readonly RegionLevel[] {
  const micrometersPerPixelX = loader.units.micrometersPerPixel
  const micrometersPerPixelYFull = micrometersPerPixelY(loader.units)

  return Array.from({ length: loader.numLevels }, (_unused, level) => {
    const first = loader.tileBounds(level, 0, 0)
    const firstSize = loader.tileSourceSize(level, 0, 0)
    const levelX = (first.maxX - first.minX) / firstSize.width
    const levelY = (first.maxY - first.minY) / firstSize.height
    let width = 0
    let height = 0

    for (const tile of loader.tilesForLevel(level)) {
      const origin = tileOrigin(loader, level, tile, first, levelX, levelY)
      const size = loader.tileSourceSize(level, tile.col, tile.row)
      width = Math.max(width, origin.x + size.width)
      height = Math.max(height, origin.y + size.height)
    }

    return {
      level,
      width,
      height,
      scaleX: levelX / micrometersPerPixelX,
      scaleY: levelY / micrometersPerPixelYFull,
      micrometersPerPixelX: levelX,
      micrometersPerPixelY: levelY,
    }
  })
}

// A tile's corner in its level's pixels.
export function tileOrigin(
  loader: RegionLoader,
  level: number,
  tile: TileIndex,
  first: BBox,
  levelX: number,
  levelY: number,
): { readonly x: number; readonly y: number } {
  const bounds = loader.tileBounds(level, tile.col, tile.row)

  return {
    x: Math.round((bounds.minX - first.minX) / levelX),
    y: Math.round((bounds.minY - first.minY) / levelY),
  }
}
