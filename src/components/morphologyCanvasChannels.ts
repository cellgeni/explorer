import type { DisplayWindow } from '../codecs/jpeg2000'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import type { TileCache } from '../tiff/tileCache'
import type { MorphologyCanvasChannel } from './MorphologyCanvas'

// The channels a MorphologyCanvas draws: the enabled ones, or the loader's
// image in white when it is given no channels. A screenshot draws the same
// (plan 27).
export function visibleMorphologyChannels(
  loader: ImagePyramidLoader | null | undefined,
  channels: readonly MorphologyCanvasChannel[] | undefined,
): readonly MorphologyCanvasChannel[] {
  if (channels !== undefined && channels.length > 0) {
    return channels.filter((channel) => channel.enabled)
  }

  if (loader === null || loader === undefined) {
    return []
  }

  return [
    {
      id: loader.url,
      loader,
      enabled: true,
      color: [255, 255, 255],
      opacity: 1,
    },
  ]
}

// The window a channel's tiles are drawn in: its own, else the first decoded
// tile's (a channel without one). A provisional channel is drawn in its
// loaded tiles' window instead, once a tile has been read. A screenshot
// draws the same.
export function channelDisplayWindow(
  channel: MorphologyCanvasChannel,
  cache: Pick<TileCache, 'autoWindow' | 'loadedWindow'>,
): DisplayWindow | undefined {
  return (
    (channel.provisionalWindow === true ? cache.loadedWindow : undefined) ??
    channel.contrast ??
    cache.autoWindow
  )
}
