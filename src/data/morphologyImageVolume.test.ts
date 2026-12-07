import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearOpenTiffFiles, openTiff } from '../tiff/loader'
import { buildIfdFirstTiff, stubRangeFetch } from '../test/tiffFixtures'
import type { TestTiffPyramidImage } from '../test/tiffFixtures'
import { morphologyImageFromPyramidLoader } from './morphologyImage'

afterEach(() => {
  clearOpenTiffFiles()
  vi.unstubAllGlobals()
})

const URL = 'https://example.test/stack.ome.tif'

// Three planes of 8 x 6 pixels in 4-pixel tiles, with a 4 x 3 level as each
// one's SubIFD. Tile N of plane z, level L holds 1000 z + 100 L + N.
function stackFile(planeSize = 'PhysicalSizeZ="2"'): Uint8Array {
  const plane = (z: number): TestTiffPyramidImage => ({
    width: 8,
    height: 6,
    tile: 4,
    value: (tile) => 1000 * z + tile,
    ...(z === 0 ? { description: omeXml(planeSize) } : {}),
    subIfds: [{ width: 4, height: 3, tile: 4, value: (tile) => 1000 * z + 100 + tile }],
  })

  return buildIfdFirstTiff([plane(0), plane(1), plane(2)]).bytes
}

function omeXml(planeSize: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">
  <Image ID="Image:0">
    <Pixels ID="Pixels:0" DimensionOrder="XYZCT" Type="uint16" SizeX="8" SizeY="6" SizeZ="3" SizeC="1" SizeT="1" PhysicalSizeX="0.5" PhysicalSizeY="0.5" ${planeSize}>
      <Channel ID="Channel:0" Name="DAPI" SamplesPerPixel="1"/>
      <TiffData PlaneCount="3"/>
    </Pixels>
  </Image>
</OME>`
}

async function openStack(file: Uint8Array = stackFile()) {
  stubRangeFetch(URL, file)
  const openImage = vi.fn(openTiff)
  const image = await morphologyImageFromPyramidLoader(URL, await openTiff(URL), {
    openImage,
  })

  return { image, openImage }
}

describe('an OME-TIFF z-stack as a volume', () => {
  it('lists each level at every plane, spaced by PhysicalSizeZ', async () => {
    const { image } = await openStack()

    expect(image.volume?.levels()).toEqual([
      { level: 0, width: 8, height: 6, depth: 3, voxelSize: { x: 0.5, y: 0.5, z: 2 } },
      { level: 1, width: 4, height: 3, depth: 3, voxelSize: { x: 1, y: 1, z: 2 } },
    ])
  })

  it('does not invent a plane spacing the file does not give', async () => {
    const { image } = await openStack(stackFile(''))

    expect(image.volume?.levels().map((level) => level.voxelSize.z)).toEqual([
      undefined,
      undefined,
    ])
  })

  it('reads a channel at every plane, each plane from its own IFD', async () => {
    const { image, openImage } = await openStack()
    const progress: number[] = []

    openImage.mockClear()
    const volume = await image.volume?.loadChannel(0, 1, undefined, (planes) => {
      progress.push(planes)
    })

    expect(volume).toMatchObject({ width: 4, height: 3, depth: 3 })
    // A level of one tile: plane z is all 1000 z + 100.
    expect(Array.from(volume?.data ?? [])).toEqual([
      ...new Array<number>(12).fill(100),
      ...new Array<number>(12).fill(1100),
      ...new Array<number>(12).fill(2100),
    ])
    expect(progress).toEqual([1, 2, 3])
    // Plane 0 is the image's own loader and plane 1 the one it opened at;
    // only plane 2 is opened.
    expect(openImage.mock.calls.map(([url]) => url)).toEqual([`${URL}#ifd=2`])
  })

  it('lists each level at every 2nd plane, twice as far apart', async () => {
    const { image } = await openStack()

    expect(image.volume?.levels(2)).toEqual([
      {
        level: 0,
        width: 8,
        height: 6,
        depth: 2,
        voxelSize: { x: 0.5, y: 0.5, z: 4 },
        planeStride: 2,
      },
      {
        level: 1,
        width: 4,
        height: 3,
        depth: 2,
        voxelSize: { x: 1, y: 1, z: 4 },
        planeStride: 2,
      },
    ])
  })

  it('reads only every 2nd plane at a plane stride of 2', async () => {
    const { image, openImage } = await openStack()
    const progress: number[] = []

    openImage.mockClear()
    const volume = await image.volume?.loadChannel(
      0,
      1,
      undefined,
      (planes) => {
        progress.push(planes)
      },
      2,
    )

    expect(volume).toMatchObject({ width: 4, height: 3, depth: 2 })
    expect(Array.from(volume?.data ?? [])).toEqual([
      ...new Array<number>(12).fill(100),
      ...new Array<number>(12).fill(2100),
    ])
    expect(progress).toEqual([1, 2])
    expect(openImage.mock.calls.map(([url]) => url)).toEqual([`${URL}#ifd=2`])
  })

  it('cuts the tiles at the edge of a level to the level', async () => {
    const { image } = await openStack()
    const volume = await image.volume?.loadChannel(0, 0)
    const row = (z: number, y: number) =>
      Array.from(volume?.data.slice((z * 6 + y) * 8, (z * 6 + y) * 8 + 8) ?? [])

    // Tiles are 4 x 4 over 8 x 6: two columns, and rows of 4 and 2.
    expect(row(1, 0)).toEqual([1000, 1000, 1000, 1000, 1001, 1001, 1001, 1001])
    expect(row(1, 3)).toEqual([1000, 1000, 1000, 1000, 1001, 1001, 1001, 1001])
    expect(row(2, 5)).toEqual([2002, 2002, 2002, 2002, 2003, 2003, 2003, 2003])
  })

  it('stops reading when it is aborted', async () => {
    const { image } = await openStack()
    const controller = new AbortController()
    const read = image.volume?.loadChannel(0, 0, controller.signal)

    controller.abort()

    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
  })
})
