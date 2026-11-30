// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { clearOpenTiffFiles } from '../tiff/loader'
import { buildTiff, u32 } from '../test/tiffFixtures'
import { openTiffLabelLoader, tiffLabelOutlineReader } from './tiffLabels'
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
