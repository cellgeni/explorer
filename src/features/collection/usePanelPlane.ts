import { useEffect, useState } from 'react'
import type { ImagePyramidPlane } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import { isAbortError } from '../../utils/abort'
import type { PanelPlane } from './linkedSectionsModel'

// A panel's image at the z plane, time point and position the panel asks
// for, as the main view's controls open its own: the image the panel read
// until then, and the last plane opened while the next one opens. A plane
// keeps the image's channel IDs, so the panel's channel settings carry over.

export interface PanelPlaneState {
  // The image to draw; null without one.
  readonly image: MorphologyImage | null
  // The plane being opened, while it opens.
  readonly requested: ImagePyramidPlane | null
  // Why the plane asked for could not be opened.
  readonly error: string | null
}

interface Opened {
  readonly base: MorphologyImage
  readonly key: string
  readonly image: MorphologyImage | null
  readonly error: string | null
}

export function usePanelPlane(
  image: MorphologyImage | null,
  plane: PanelPlane | null,
): PanelPlaneState {
  const target = image === null ? null : panelImagePlane(image, plane)
  const key = target === null ? null : planeKey(target)
  const [opened, setOpened] = useState<Opened | null>(null)
  const current = opened !== null && opened.base === image ? opened : null

  useEffect(() => {
    if (image === null || target === null || key === null) return undefined
    if (image.openPlane === undefined) return undefined

    const controller = new AbortController()

    image
      .openPlane(target, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return
        setOpened({ base: image, key, image: next, error: null })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return
        setOpened((previous) => ({
          base: image,
          key,
          image: previous?.base === image ? previous.image : null,
          error: error instanceof Error ? error.message : String(error),
        }))
      })

    return () => {
      controller.abort()
    }
    // `target` is named by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, key])

  if (image === null || target === null) {
    return { image, requested: null, error: null }
  }

  const done = current?.key === key

  return {
    image: current?.image ?? image,
    requested: done ? null : target,
    error: done ? current.error : null,
  }
}

// The plane of `image` that `plane` asks for, each axis within the image's
// size; null when it is the image's own, or names no axis the image has.
export function panelImagePlane(
  image: Pick<MorphologyImage, 'zStack' | 'timeSeries' | 'positions'>,
  plane: PanelPlane | null,
): ImagePyramidPlane | null {
  if (plane === null) return null

  const within = (value: number | undefined, size: number | undefined) =>
    value === undefined || size === undefined
      ? undefined
      : Math.min(Math.max(0, Math.round(value)), size - 1)
  const z = within(plane.z, image.zStack?.sizeZ)
  const t = within(plane.t, image.timeSeries?.sizeT)
  const p = within(plane.p, image.positions?.sizeP)
  const differs =
    (z !== undefined && z !== image.zStack?.zPlane) ||
    (t !== undefined && t !== image.timeSeries?.timePoint) ||
    (p !== undefined && p !== image.positions?.position)

  if (!differs) return null

  return {
    ...(z === undefined ? {} : { z }),
    ...(t === undefined ? {} : { t }),
    ...(p === undefined ? {} : { p }),
  }
}

function planeKey(plane: ImagePyramidPlane): string {
  return `${plane.z?.toString() ?? ''}:${plane.t?.toString() ?? ''}:${plane.p?.toString() ?? ''}`
}
