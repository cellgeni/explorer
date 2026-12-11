import { describe, expect, it } from 'vitest'
import { lifMosaic, lifMosaicPieces } from './lifMosaic'

const tile = (posX: number, posY: number) => ({ fieldX: 0, fieldY: 0, posX, posY })
const size = { width: 100, height: 50, micrometersPerPixel: 2, micrometersPerPixelY: 2 }

describe('lifMosaic (plan 40, M2)', () => {
  it('places tiles from the scan’s corner at their stage positions', () => {
    // 150 µm along x is 75 pixels; 80 µm along y is 40.
    const tiles = [tile(0.01, 0.02), tile(0.01015, 0.02), tile(0.01, 0.02008)]

    expect(
      lifMosaic({
        ...size,
        tileCount: 3,
        tileScan: { flipX: false, flipY: false, swapXY: false, tiles },
      }),
    ).toEqual({
      width: 175,
      height: 90,
      tiles: [
        { x: 0, y: 0 },
        { x: 75, y: 0 },
        { x: 0, y: 40 },
      ],
    })
    // Flipped, the tile furthest along each stage axis is at the start.
    expect(
      lifMosaic({
        ...size,
        tileCount: 3,
        tileScan: { flipX: true, flipY: true, swapXY: false, tiles },
      })?.tiles,
    ).toEqual([
      { x: 75, y: 40 },
      { x: 0, y: 40 },
      { x: 75, y: 0 },
    ])
    // Swapped, stage x is the image's y.
    expect(
      lifMosaic({
        ...size,
        tileCount: 3,
        tileScan: { flipX: false, flipY: false, swapXY: true, tiles },
      })?.tiles,
    ).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 75 },
      { x: 40, y: 0 },
    ])
  })

  it('places nothing without every tile or a pixel size', () => {
    const tileScan = {
      flipX: false,
      flipY: false,
      swapXY: false,
      tiles: [tile(0, 0), tile(0.001, 0)],
    }

    expect(lifMosaic({ ...size, tileCount: 3, tileScan })).toBeUndefined()
    expect(lifMosaic({ ...size, tileCount: 2, tileScan: undefined })).toBeUndefined()
    expect(
      lifMosaic({
        ...size,
        tileCount: 2,
        tileScan,
        micrometersPerPixel: undefined,
        micrometersPerPixelY: undefined,
      }),
    ).toBeUndefined()
  })

  it('cuts the tiles under a window, in drawing order', () => {
    const mosaic = {
      width: 175,
      height: 90,
      tiles: [
        { x: 0, y: 0 },
        { x: 75, y: 0 },
        { x: 0, y: 40 },
      ],
    }

    expect(
      lifMosaicPieces(mosaic, 100, 50, { left: 70, top: 30, width: 20, height: 20 }),
    ).toEqual([
      { tile: 0, sourceLeft: 70, sourceTop: 30, left: 0, top: 0, width: 20, height: 20 },
      { tile: 1, sourceLeft: 0, sourceTop: 30, left: 5, top: 0, width: 15, height: 20 },
      { tile: 2, sourceLeft: 70, sourceTop: 0, left: 0, top: 10, width: 20, height: 10 },
    ])
    expect(
      lifMosaicPieces(mosaic, 100, 50, { left: 150, top: 60, width: 20, height: 20 }),
    ).toEqual([])
  })
})
