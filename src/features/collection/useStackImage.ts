import { useEffect, useMemo, useState } from 'react'
import type { BBox } from '../../data/coords'
import { placedImageExtent } from '../../data/imagePyramid'
import { isAbortError } from '../../utils/abort'
import {
  loadFlatImageElement,
  type FlatImageElement,
  type ScreenshotImageSource,
} from '../screenshot/screenshotImage'
import { visibleMorphologyChannels } from '../../components/morphologyCanvasChannels'
import {
  flatImageExtent,
  flatImageLevels,
  stackImageLevels,
  type StackImageLevel,
} from './stackImageModel'
import { composeStackImage, type StackImagePlane } from './stackImageTexture'
import {
  panelCanvasChannels,
  usePanelImage,
  type MainImageChannels,
  type PanelImageLoaders,
} from './usePanelImage'

// A section's image as the plane of the stack (the `Images` control): read as
// its panel reads it, with the channels, colours and windows the panel starts
// from, then drawn once on a canvas from the level the stack's texture budget
// gives it. The stack plans the levels of every section together
// (planStackImageLevels): the section says what levels its image has, and is
// told which to draw.

export type StackImageStatus =
  | 'off'
  // Reading the image, its contrast, or its size, or waiting for the plan.
  | 'loading'
  // Reading the level's tiles.
  | 'composing'
  | 'ready'
  // The dataset has no image, or none of its channels is on.
  | 'none'
  // No level of the image fits the stack's texture budget.
  | 'tooLarge'
  | 'error'

export interface StackImageState {
  readonly status: StackImageStatus
  // The levels the image offers, once it is read; null until then, or for no
  // image.
  readonly levels: readonly StackImageLevel[] | null
  readonly plane: StackImagePlane | null
  readonly error: string | null
}

const OFF: StackImageState = { status: 'off', levels: null, plane: null, error: null }
const LOADING: StackImageState = { ...OFF, status: 'loading' }
const NONE: StackImageState = { ...OFF, status: 'none' }

// What is drawn from an image: its tiles, where it lies, and what it offers.
interface ImageJob {
  readonly key: string
  readonly source: ScreenshotImageSource
  readonly extent: BBox
  readonly levels: readonly StackImageLevel[]
  readonly loadFlatImage: ((url: string) => Promise<FlatImageElement>) | undefined
}

export function useStackImage({
  url,
  enabled,
  loaders,
  mainChannels,
  level,
}: {
  readonly url: string
  readonly enabled: boolean
  readonly loaders: PanelImageLoaders
  readonly mainChannels: MainImageChannels | null
  // The level to draw: undefined until the stack has planned its sections'
  // levels, null when none fits.
  readonly level: StackImageLevel | null | undefined
}): StackImageState {
  const panelImage = usePanelImage({
    url,
    enabled,
    loaders,
    channelSelection: null,
    mainChannels,
  })
  const pyramid = panelImage.image?.kind === 'pyramid' ? panelImage.image : null
  const flat = panelImage.image?.kind === 'flat' ? panelImage.image.image : null
  const { measured, measureError } = useMeasuredFlatImage(flat, enabled)
  const settled = panelImage.autoContrastChannelIds.length === 0
  const job = useMemo((): ImageJob | null => {
    if (pyramid !== null) {
      const channels = visibleMorphologyChannels(
        pyramid.image.loader,
        panelCanvasChannels(pyramid.image, panelImage.settings, 1),
      )
      if (channels.length === 0) return null

      return {
        key: JSON.stringify([
          pyramid.image.url,
          channels.map((channel) => [
            channel.id,
            channel.color,
            channel.contrast?.lo,
            channel.contrast?.hi,
          ]),
        ]),
        source: { channels, flatImage: null, opacity: 1 },
        extent: placedImageExtent(pyramid.image.loader),
        levels: stackImageLevels(pyramid.image.loader),
        loadFlatImage: undefined,
      }
    }

    if (flat === null) return null

    const size = flat.size ?? measured?.size
    if (size === undefined) return null

    const sized = { ...flat, size }
    return {
      key: JSON.stringify([flat.url, size]),
      source: { channels: [], flatImage: sized, opacity: 1 },
      extent: flatImageExtent({ ...sized, size }),
      levels: flatImageLevels(size[0], size[1]),
      loadFlatImage:
        measured === null ? undefined : () => Promise.resolve(measured.element),
    }
  }, [flat, measured, panelImage.settings, pyramid])
  const planned = level ?? null
  const composeKey =
    job === null || planned === null
      ? null
      : `${job.key}|${planned.level.toString()}|${planned.width.toString()}x${planned.height.toString()}`
  const [composed, setComposed] = useState<{
    readonly key: string
    readonly plane: StackImagePlane | null
    readonly error: string | null
  } | null>(null)

  useEffect(() => {
    // The contrast is read first, so the plane is drawn once.
    if (!enabled || !settled || job === null || planned === null || composeKey === null) {
      return undefined
    }

    const controller = new AbortController()

    composeStackImage(job.source, job.extent, planned, {
      signal: controller.signal,
      ...(job.loadFlatImage === undefined ? {} : { loadFlatImage: job.loadFlatImage }),
    }).then(
      (plane) => {
        if (!controller.signal.aborted) {
          setComposed({ key: composeKey, plane, error: null })
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return
        setComposed({
          key: composeKey,
          plane: null,
          error: error instanceof Error ? error.message : String(error),
        })
      },
    )

    return () => {
      controller.abort()
    }
  }, [composeKey, enabled, job, planned, settled])

  return useMemo((): StackImageState => {
    if (!enabled) return OFF

    if (panelImage.status === 'idle' || panelImage.status === 'loading') return LOADING
    if (panelImage.status === 'none') return NONE
    if (panelImage.status === 'error') {
      return { ...OFF, status: 'error', error: panelImage.error }
    }
    if (job === null) {
      // A flat image's size is measured, or has failed to be; else every
      // channel is off.
      if (measureError !== null) return { ...OFF, status: 'error', error: measureError }
      return flat !== null && flat.size === undefined && measured === null
        ? LOADING
        : NONE
    }

    const levels = job.levels
    if (!settled || level === undefined) return { ...LOADING, levels }
    if (level === null) return { ...OFF, status: 'tooLarge', levels }

    const result = composed?.key === composeKey ? composed : null
    if (result === null) return { ...OFF, status: 'composing', levels }
    if (result.error !== null) {
      return { ...OFF, status: 'error', levels, error: result.error }
    }

    return { ...OFF, status: 'ready', levels, plane: result.plane }
  }, [
    composeKey,
    composed,
    enabled,
    flat,
    job,
    level,
    measureError,
    measured,
    panelImage.error,
    panelImage.status,
    settled,
  ])
}

// A flat image the dataset gives no size for is decoded once to measure it.
function useMeasuredFlatImage(
  flat: { readonly url: string; readonly size?: readonly [number, number] } | null,
  enabled: boolean,
): {
  readonly measured: MeasuredFlatImage | null
  readonly measureError: string | null
} {
  const [result, setResult] = useState<{
    readonly url: string
    readonly measured: MeasuredFlatImage | null
    readonly error: string | null
  } | null>(null)
  const url = enabled && flat !== null && flat.size === undefined ? flat.url : null

  useEffect(() => {
    if (url === null) return undefined

    let cancelled = false

    loadFlatImageElement(url).then(
      (element) => {
        if (cancelled) return

        setResult(
          element.naturalSize === null
            ? { url, measured: null, error: 'Its size could not be measured.' }
            : {
                url,
                measured: { size: element.naturalSize, element },
                error: null,
              },
        )
      },
      (error: unknown) => {
        if (cancelled) return

        setResult({
          url,
          measured: null,
          error: error instanceof Error ? error.message : String(error),
        })
      },
    )

    return () => {
      cancelled = true
    }
  }, [url])

  const current = result?.url === url ? result : null

  return { measured: current?.measured ?? null, measureError: current?.error ?? null }
}

interface MeasuredFlatImage {
  readonly size: readonly [number, number]
  readonly element: FlatImageElement
}
