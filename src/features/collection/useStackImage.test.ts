import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { imagePixels, micrometers } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { PanelImage } from './panelImage'
import type { StackImageLevel } from './stackImageModel'
import type { StackImagePlane } from './stackImageTexture'
import { useStackImage } from './useStackImage'
import type { PanelImageLoaders } from './usePanelImage'

const texture = vi.hoisted(() => ({ compose: vi.fn() }))
const screenshot = vi.hoisted(() => ({ loadFlatImageElement: vi.fn() }))

vi.mock('./stackImageTexture', () => ({
  composeStackImage: texture.compose,
}))
vi.mock('../screenshot/screenshotImage', () => ({
  loadFlatImageElement: screenshot.loadFlatImageElement,
}))

const URL = 'https://example.test/section.zarr'

// 8192 × 4096 pixels of 0.5 µm, halved twice, in tiles of 512 pixels.
function pyramidLoader(): ImagePyramidLoader {
  const perPixel = (level: number) => 0.5 * 2 ** level

  return {
    url: `${URL}/image`,
    numLevels: 3,
    imageWidth: imagePixels(8192),
    imageHeight: imagePixels(4096),
    units: { micrometersPerPixel: micrometers(0.5) },
    tileBounds: (level: number) => ({
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(Math.min(4096, 512 * perPixel(level))),
      maxY: micrometers(Math.min(2048, 512 * perPixel(level))),
    }),
    tileSourceSize: (level: number) => ({
      width: imagePixels(Math.min(512, Math.ceil(8192 / 2 ** level))),
      height: imagePixels(Math.min(512, Math.ceil(4096 / 2 ** level))),
    }),
  } as unknown as ImagePyramidLoader
}

function pyramidImage(names: readonly string[] = ['DAPI']): PanelImage {
  const loader = pyramidLoader()
  const channelLoaders = names.map((name, index) => ({
    info: {
      id: `Channel:${index}`,
      index,
      name,
      color: [0, 0, 255] as const,
      contrast: { min: 0, max: 1000 },
      alphaFromIntensity: true,
    },
    loader,
  }))

  return {
    kind: 'pyramid',
    image: {
      url: `${URL}/image`,
      loader,
      channels: channelLoaders.map(({ info }) => info),
      channelLoaders,
    } as unknown as MorphologyImage,
    enabledChannelIds: undefined,
    autoContrast: false,
  }
}

function loaders(image: PanelImage | null): PanelImageLoaders {
  return {
    loadPanelImage: vi.fn(() => Promise.resolve(image)),
    retainDataset: vi.fn(() => () => {}),
    computeAutoChannelContrast: vi.fn(),
  }
}

const LEVEL: StackImageLevel = { level: 1, width: 4096, height: 2048 }
const PLANE: StackImagePlane = {
  image: {} as HTMLCanvasElement,
  bounds: [0, -2048, 4096, 0],
  level: LEVEL,
}

function render(
  value: PanelImageLoaders,
  props: Partial<Parameters<typeof useStackImage>[0]> = {},
) {
  return renderHook(
    (hookProps: Parameters<typeof useStackImage>[0]) => useStackImage(hookProps),
    {
      initialProps: {
        url: URL,
        enabled: true,
        loaders: value,
        mainChannels: null,
        level: undefined,
        ...props,
      },
    },
  )
}

describe('useStackImage', () => {
  beforeEach(() => {
    texture.compose.mockReset()
    texture.compose.mockResolvedValue(PLANE)
    screenshot.loadFlatImageElement.mockReset()
  })

  it('reads nothing while the images are off', () => {
    const value = loaders(pyramidImage())
    const { result } = render(value, { enabled: false })

    expect(result.current.status).toBe('off')
    expect(value.loadPanelImage).not.toHaveBeenCalled()
    expect(texture.compose).not.toHaveBeenCalled()
  })

  it('says what levels the image has, and draws nothing until it is told which', async () => {
    const value = loaders(pyramidImage())
    const { result } = render(value)

    expect(result.current.status).toBe('loading')
    await waitFor(() => {
      expect(result.current.levels).not.toBeNull()
    })

    expect(result.current.levels?.map((level) => [level.width, level.height])).toEqual([
      [8192, 4096],
      [4096, 2048],
      [2048, 1024],
    ])
    expect(result.current.status).toBe('loading')
    expect(texture.compose).not.toHaveBeenCalled()
  })

  it('draws the plane from the level it is given, in the panel’s channels', async () => {
    const value = loaders(pyramidImage(['DAPI', 'CD45']))
    const { result } = render(value, { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })

    expect(result.current.plane).toBe(PLANE)
    expect(texture.compose).toHaveBeenCalledTimes(1)
    const [source, extent, level] = texture.compose.mock.calls[0] as [
      { channels: { id: string; enabled: boolean; color: number[] }[] },
      { minX: number; maxX: number; minY: number; maxY: number },
      StackImageLevel,
    ]
    // Only the channels the panel has on, as a panel draws them: the first,
    // by default, in its colour.
    expect(source.channels.map((channel) => channel.id)).toEqual(['Channel:0'])
    expect(source.channels[0]?.color).toEqual([0, 0, 255])
    expect(extent).toEqual({ minX: 0, maxX: 4096, minY: 0, maxY: 2048 })
    expect(level).toBe(LEVEL)
  })

  it('says when no level of the image fits the budget', async () => {
    const value = loaders(pyramidImage())
    const { result } = render(value, { level: null })

    await waitFor(() => {
      expect(result.current.status).toBe('tooLarge')
    })

    expect(texture.compose).not.toHaveBeenCalled()
  })

  it('says when the dataset has no image', async () => {
    const { result } = render(loaders(null), { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('none')
    })

    expect(result.current.levels).toBeNull()
  })

  it('says why the image could not be read', async () => {
    const value = loaders(null)
    vi.mocked(value.loadPanelImage).mockRejectedValue(new Error('403 from the bucket'))
    const { result } = render(value, { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    expect(result.current.error).toBe('403 from the bucket')
  })

  it('says why a plane could not be drawn', async () => {
    texture.compose.mockRejectedValue(new Error('A tile could not be read'))
    const { result } = render(loaders(pyramidImage()), { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    expect(result.current.error).toBe('A tile could not be read')
  })

  it('draws a plane again from another level when the budget moves it', async () => {
    const value = loaders(pyramidImage())
    const { result, rerender } = render(value, { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    const coarser = { level: 2, width: 2048, height: 1024 }
    texture.compose.mockResolvedValue({ ...PLANE, level: coarser })
    rerender({
      url: URL,
      enabled: true,
      loaders: value,
      mainChannels: null,
      level: coarser,
    })

    await waitFor(() => {
      expect(result.current.plane?.level).toBe(coarser)
    })
    expect(texture.compose).toHaveBeenCalledTimes(2)
  })

  it('drops the plane when the images are turned off', async () => {
    const value = loaders(pyramidImage())
    const { result, rerender } = render(value, { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    rerender({
      url: URL,
      enabled: false,
      loaders: value,
      mainChannels: null,
      level: LEVEL,
    })

    expect(result.current.status).toBe('off')
    expect(result.current.plane).toBeNull()
  })

  it('offers a flat image, as a Visium section’s, at the levels it can be drawn at', async () => {
    const flat: PanelImage = {
      kind: 'flat',
      image: {
        url: 'https://example.test/tissue_hires_image.png',
        size: [2000, 1000],
        scaleFactor: 0.5,
        micrometersPerPixel: 0.25,
      },
    }
    const { result } = render(loaders(flat), { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })

    expect(result.current.levels?.[0]).toEqual({ level: 0, width: 2000, height: 1000 })
    const [source, extent] = texture.compose.mock.calls[0] as [
      { channels: unknown[]; flatImage: { url: string } },
      { maxX: number; maxY: number },
    ]
    expect(source.channels).toEqual([])
    expect(source.flatImage.url).toBe('https://example.test/tissue_hires_image.png')
    // 2000 × 1000 pixels at 0.5 of full resolution and 0.25 µm each.
    expect([extent.maxX, extent.maxY]).toEqual([1000, 500])
  })

  it('measures a flat image whose size the dataset does not give, once', async () => {
    const element = { width: 600, height: 300 }
    screenshot.loadFlatImageElement.mockResolvedValue({
      image: element,
      naturalSize: [600, 300],
    })
    const flat: PanelImage = {
      kind: 'flat',
      image: {
        url: 'https://example.test/hires.png',
        scaleFactor: 1,
        micrometersPerPixel: 1,
      },
    }
    const { result } = render(loaders(flat), { level: LEVEL })

    expect(result.current.status).toBe('loading')
    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })

    expect(screenshot.loadFlatImageElement).toHaveBeenCalledTimes(1)
    expect(result.current.levels?.[0]).toEqual({ level: 0, width: 600, height: 300 })
    // The element it decoded is the one the plane is drawn from.
    const options = texture.compose.mock.calls[0]?.[3] as {
      loadFlatImage: (url: string) => Promise<unknown>
    }
    await expect(
      options.loadFlatImage('https://example.test/hires.png'),
    ).resolves.toEqual({ image: element, naturalSize: [600, 300] })
  })

  it('says when a flat image cannot be measured', async () => {
    screenshot.loadFlatImageElement.mockRejectedValue(new Error('The image failed'))
    const flat: PanelImage = {
      kind: 'flat',
      image: {
        url: 'https://example.test/hires.png',
        scaleFactor: 1,
        micrometersPerPixel: 1,
      },
    }
    const { result } = render(loaders(flat), { level: LEVEL })

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    expect(result.current.error).toBe('The image failed')
  })
})
