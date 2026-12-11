// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { clearOpenTiffFiles } from '../tiff/loader'
import { buildTiff, u16, u32 } from '../test/tiffFixtures'
import {
  openTiffLabelLoader,
  tiffLabelLevels,
  tiffLabelOutlineReader,
  tiffLabelTile,
} from './tiffLabels'
import { IDENTITY_AFFINE } from './spatialDataTransforms'

// An 8 x 8 tiled 32-bit mask whose first IFD has `description`.
function maskTiff(description: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(
    buildTiff([
      {
        width: 8,
        height: 8,
        subfileType: 0,
        description,
        bitsPerSample: 32,
        value: () => 0,
        tile: 4,
        tileBytes: () => Array.from({ length: 16 }, () => u32(1)).flat(2),
      },
    ]),
  )
}

async function pixelSizeOf(description: string) {
  const loader = await openTiffLabelLoader('https://example.test/mask.ome.tif', {
    bytes: maskTiff(description),
  })

  return tiffLabelOutlineReader(loader, IDENTITY_AFFINE).pixelSize
}

describe('the pixel size a label TIFF records', () => {
  beforeEach(() => {
    clearOpenTiffFiles()
  })

  it('is the OME PhysicalSizeX of its description, in micrometres', async () => {
    await expect(
      pixelSizeOf(
        '<OME><Image><Pixels PhysicalSizeX="0.5" PhysicalSizeY="0.5"/></Image></OME>',
      ),
    ).resolves.toEqual({ recorded: true, x: 0.5, y: 0.5 })
    await expect(
      pixelSizeOf(
        '<OME><Image><Pixels PhysicalSizeX="250" PhysicalSizeXUnit="nm"/></Image></OME>',
      ),
    ).resolves.toEqual({ recorded: true, x: 0.25, y: 0.25 })
  })

  it.each([
    ['a plain TIFF', ''],
    [
      'an OME description without a pixel size',
      '<OME><Image><Pixels SizeX="8"/></Image></OME>',
    ],
    [
      'a pixel size in a unit that is not a length',
      '<OME><Image><Pixels PhysicalSizeX="1" PhysicalSizeXUnit="pixel"/></Image></OME>',
    ],
  ])(
    'is not recorded by %s, whose loader still has a stand-in size',
    async (_name, description) => {
      const loader = await openTiffLabelLoader('https://example.test/mask.tif', {
        bytes: maskTiff(description),
      })

      // The loader's own units fall back to the Xenium pixel size; the reader
      // does not offer it as the mask's.
      expect(loader.units.micrometersPerPixel).toBeGreaterThan(0)
      expect(tiffLabelOutlineReader(loader, IDENTITY_AFFINE).pixelSize).toEqual({
        recorded: false,
        reason: 'the TIFF has no OME PhysicalSizeX in micrometres or another length unit',
      })
    },
  )
})

describe('the reduced levels of a label TIFF with no pyramid (plan 25)', () => {
  // A stripped 16-bit mask wider than two 512-pixel tiles, as Cellpose
  // writes `_cp_masks.tif`: strips of whole rows, no pyramid.
  const WIDTH = 1100
  const HEIGHT = 40
  const ROWS_PER_STRIP = 8
  const labelAt = (x: number, y: number) => (x * 7 + y * 13) % 60_000

  function strippedMask(compression = 1): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(
      buildTiff([
        {
          width: WIDTH,
          height: HEIGHT,
          subfileType: 0,
          description: '',
          bitsPerSample: 16,
          compression,
          value: () => 0,
          rowsPerStrip: ROWS_PER_STRIP,
          tileBytes: (strip) =>
            Array.from({ length: ROWS_PER_STRIP }, (_row, y) =>
              Array.from({ length: WIDTH }, (_column, x) =>
                u16(labelAt(x, strip * ROWS_PER_STRIP + y)),
              ),
            ).flat(2),
        },
      ]),
    )
  }

  function samples16(bytes: Uint8Array): Uint16Array {
    return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
  }

  beforeEach(() => {
    clearOpenTiffFiles()
  })

  it('adds levels 2 and 4 times smaller to a mask with more labels than one trace reads', async () => {
    const loader = await openTiffLabelLoader('https://example.test/mask_cp_masks.tif', {
      bytes: strippedMask(),
    })

    expect(tiffLabelLevels(loader).map((level) => level.step)).toEqual([undefined])
    expect(
      tiffLabelLevels(loader, 1000).map(({ index, step, width, height, scaleX }) => ({
        index,
        step,
        width,
        height,
        scaleX,
      })),
    ).toEqual([
      { index: 0, step: undefined, width: WIDTH, height: HEIGHT, scaleX: 1 },
      { index: 0, step: 2, width: 550, height: 20, scaleX: 2 },
      { index: 0, step: 4, width: 275, height: 10, scaleX: 4 },
    ])
  })

  it.each([2, 4])(
    'takes every %ith label of every row it samples, across the tiles under it',
    async (step) => {
      const loader = await openTiffLabelLoader('https://example.test/mask_cp_masks.tif', {
        bytes: strippedMask(),
      })
      const level = tiffLabelLevels(loader, 1000).find(
        (candidate) => candidate.step === step,
      )
      if (level === undefined) throw new Error(`No level of step ${step.toString()}.`)
      const tiles = Math.ceil(level.width / level.chunkWidth)

      for (let col = 0; col < tiles; col += 1) {
        const { bytes, decode } = await tiffLabelTile(loader, level, col, 0)
        const labels = samples16(bytes)
        const x0 = col * level.chunkWidth
        const width = Math.min(level.chunkWidth, level.width - x0)

        expect(decode).toMatchObject({
          compression: 1,
          tileWidth: level.chunkWidth,
          tileHeight: level.chunkHeight,
        })
        for (let y = 0; y < level.height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            expect(labels[y * level.chunkWidth + x]).toBe(
              labelAt((x0 + x) * step, y * step),
            )
          }
        }
        // Past the level's edge, zeros.
        expect(labels[level.height * level.chunkWidth]).toBe(0)
      }
    },
  )

  it('adds none to a mask whose tiles come compressed', async () => {
    const loader = await openTiffLabelLoader('https://example.test/mask.tif', {
      bytes: Uint8Array.from(
        buildTiff([
          {
            width: 8,
            height: 8,
            subfileType: 0,
            description: '',
            bitsPerSample: 32,
            compression: 8,
            value: () => 0,
            tile: 4,
            tileBytes: () => [],
          },
        ]),
      ),
    })

    expect(tiffLabelLevels(loader, 10)).toHaveLength(1)
  })
})
