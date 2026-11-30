import { vi } from 'vitest'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import {
  morphologyImageFromPyramidLoader,
  type MorphologyImage,
} from '../data/morphologyImage'

// An OME-TIFF z-stack in memory, for layers and sections whose z planes are
// opened: two channels of `sizeZ` planes, plane (c, z) at IFD c + 2z as an
// XYCZT image stores it. Each plane's loader has its own `#ifd=` URL, as the
// TIFF reader's do.

export interface StackImageOptions {
  readonly url?: string
  readonly sizeZ?: number
  // The plane a loader names as its own, as an OME-Zarr `defaultZ` does;
  // a TIFF stack opens on its middle plane.
  readonly defaultZPlane?: number
  // The plane to open at; the image's default when left out.
  readonly zPlane?: number
  // What each plane's loader is made from, for loaders the canvas can draw.
  readonly base?: Partial<ImagePyramidLoader>
}

export const STACK_IMAGE_URL = 'https://example.test/layers/stack.ome.tif'

export function stackImageChannels(sizeZ: number) {
  return [0, 1].map((c) => ({
    id: `Channel:0:${c.toString()}`,
    index: c,
    name: `Channel ${(c + 1).toString()}`,
    color: [255, 255, 255] as const,
    contrast: { min: 0, max: 255 },
    ifdIndex: c,
    zPlanes: Array.from({ length: sizeZ }, (_, z) => ({ ifdIndex: c + 2 * z })),
  }))
}

export function stackImageLoader(
  url: string,
  options: StackImageOptions = {},
): ImagePyramidLoader {
  const sizeZ = options.sizeZ ?? 5

  return {
    ...options.base,
    url,
    channels: stackImageChannels(sizeZ),
    zStack: {
      sizeZ,
      ...(options.defaultZPlane === undefined
        ? {}
        : { defaultZPlane: options.defaultZPlane }),
    },
  } as unknown as ImagePyramidLoader
}

export function stackMorphologyImage(
  options: StackImageOptions = {},
): Promise<MorphologyImage> {
  const url = options.url ?? STACK_IMAGE_URL

  return morphologyImageFromPyramidLoader(url, stackImageLoader(url, options), {
    openImage: vi.fn(async (loaderUrl: string) => stackImageLoader(loaderUrl, options)),
    ...(options.zPlane === undefined ? {} : { zPlane: options.zPlane }),
  })
}
