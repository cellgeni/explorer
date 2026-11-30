import { useEffect, useState } from 'react'
import {
  encodeShapesLink,
  shapesLinkNotice,
  type ShapesLinkEncoding,
} from './geometricAnnotationLink'
import type { GeometricAnnotationFeature } from './geometricAnnotationModel'

export interface ShapesLink {
  // The `shapes=` value for the shapes now; undefined when there are none, or
  // none fit, or it is still being made (a few milliseconds).
  readonly value: string | undefined
  // What the link leaves out, such as shapes too large for it; null when it
  // keeps them all.
  readonly notice: string | null
}

const NO_SHAPES_LINK: ShapesLink = { value: undefined, notice: null }

// Compresses the shapes for the link as they change. Encoding is
// asynchronous (CompressionStream), so the value follows the shapes by a
// moment, during which it is left out rather than held from other shapes.
export function useShapesLink(shapes: readonly GeometricAnnotationFeature[]): ShapesLink {
  const [encoded, setEncoded] = useState<{
    readonly shapes: readonly GeometricAnnotationFeature[]
    readonly encoding: ShapesLinkEncoding
  } | null>(null)

  useEffect(() => {
    if (shapes.length === 0) return

    let cancelled = false
    void encodeShapesLink(shapes).then((encoding) => {
      if (!cancelled) setEncoded({ shapes, encoding })
    })

    return () => {
      cancelled = true
    }
  }, [shapes])

  if (encoded?.shapes !== shapes) {
    return NO_SHAPES_LINK
  }

  return {
    value: encoded.encoding.status === 'ready' ? encoded.encoding.value : undefined,
    notice: shapesLinkNotice(encoded.encoding),
  }
}
