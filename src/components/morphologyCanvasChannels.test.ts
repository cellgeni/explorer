import { describe, expect, it } from 'vitest'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import type { MorphologyCanvasChannel } from './MorphologyCanvas'
import { channelDisplayWindow } from './morphologyCanvasChannels'

const withoutWindow: MorphologyCanvasChannel = {
  id: 'c0',
  loader: {} as ImagePyramidLoader,
  enabled: true,
  color: [255, 255, 255],
}
const channel: MorphologyCanvasChannel = {
  ...withoutWindow,
  contrast: { lo: 0, hi: 65_535 },
}
const cache = { autoWindow: { lo: 100, hi: 140 }, loadedWindow: { lo: 0, hi: 9_000 } }

describe('channel display window', () => {
  it("draws a channel in its own window, else in its first tile's", () => {
    expect(channelDisplayWindow(channel, cache)).toEqual({ lo: 0, hi: 65_535 })
    expect(channelDisplayWindow(withoutWindow, cache)).toEqual({ lo: 100, hi: 140 })
  })

  it("draws a provisional channel in its loaded tiles' window once a tile is read", () => {
    const provisional = { ...channel, provisionalWindow: true }

    expect(channelDisplayWindow(provisional, cache)).toEqual({ lo: 0, hi: 9_000 })
    expect(
      channelDisplayWindow(provisional, {
        autoWindow: undefined,
        loadedWindow: undefined,
      }),
    ).toEqual({ lo: 0, hi: 65_535 })
  })
})
