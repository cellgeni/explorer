import { describe, expect, it, vi } from 'vitest'
import type { ImagePyramidLoader } from './imagePyramid'
import {
  sameMorphologyChannels,
  withUnitsPending,
  type MorphologyImage,
} from './morphologyImage'

function imageWith(channelIds: readonly string[], zPlane = 0): MorphologyImage {
  const loader = {
    url: 'https://example.test/store.zarr/images/he',
  } as ImagePyramidLoader

  return {
    url: loader.url,
    loader,
    channels: [],
    channelLoaders: channelIds.map((id) => ({
      info: { id, index: 0, name: id, color: [255, 255, 255] },
      loader,
    })),
    zStack: { sizeZ: 3, zPlane },
  } as unknown as MorphologyImage
}

describe('withUnitsPending', () => {
  it('marks the image, and the image at any plane it is moved to', async () => {
    const atPlane = imageWith(['c0'], 2)
    const openPlane = vi.fn(async () => atPlane)
    const pending = withUnitsPending({ ...imageWith(['c0']), openPlane })

    expect(pending.unitsPending).toBe(true)
    const moved = await pending.openPlane?.({ z: 2 })
    expect(openPlane).toHaveBeenCalledWith({ z: 2 }, undefined)
    expect(moved?.zStack?.zPlane).toBe(2)
    expect(moved?.unitsPending).toBe(true)
  })
})

describe('sameMorphologyChannels', () => {
  it('compares the channels by ID, in order', () => {
    expect(sameMorphologyChannels(imageWith(['a', 'b']), imageWith(['a', 'b']))).toBe(
      true,
    )
    expect(sameMorphologyChannels(imageWith(['a', 'b']), imageWith(['b', 'a']))).toBe(
      false,
    )
    expect(sameMorphologyChannels(imageWith(['a']), imageWith(['a', 'b']))).toBe(false)
  })
})
