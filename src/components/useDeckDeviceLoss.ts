import { log, type DeckProps, type LayersList } from '@deck.gl/core'
import { useCallback, useRef, useState } from 'react'
import { noteGpuMax3dTextureSize } from '../data/imageVolume'

type DeckDevice = Parameters<NonNullable<DeckProps['onDeviceInitialized']>>[0]

// A GPU reset, sleep, or Chromium's limit of 16 live WebGL contexts can take a
// view's context away. luma.gl does not ask for it back, and deck.gl stops
// drawing without a word, so the cells, bins and transcripts go while the
// image (a 2D canvas) stays (EXP-325). The view is drawn again on a new canvas
// instead, which `generation` keys. Past a few losses it stops and says to
// reload: something keeps taking the context, and each new one could take
// another view's.
const MAX_REDRAWS = 3

export type DeckDeviceLossNotice = 'redrawn' | 'stopped' | 'unavailable'

export interface DeckDeviceLoss {
  readonly generation: number
  readonly notice: DeckDeviceLossNotice | null
  readonly onDeviceInitialized: (device: DeckDevice) => void
  readonly onError: (error: Error) => void
  readonly dismissNotice: () => void
}

export function useDeckDeviceLoss(): DeckDeviceLoss {
  const [losses, setLosses] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [noticeShown, setNoticeShown] = useState(false)
  const deviceInitialized = useRef(false)
  const onDeviceInitialized = useCallback((device: DeckDevice) => {
    deviceInitialized.current = true
    // For the 3D view's choice of level, before its own context exists.
    noteGpuMax3dTextureSize(device.limits.maxTextureDimension3D)
    void device.lost.then(() => {
      // ReleasingDeck loses the context of a view that has left the page.
      const canvas = device.canvasContext?.canvas
      if (!(canvas instanceof HTMLCanvasElement) || !canvas.isConnected) return
      setLosses((count) => count + 1)
      setNoticeShown(true)
    })
  }, [])
  const onError = useCallback((error: Error) => {
    // What deck.gl does when given no onError.
    log.error(error.message, error.cause)()
    // An error before any device means the browser gave no WebGL 2 context
    // (Firefox on a machine without a GPU, or hardware acceleration turned
    // off), and the view would stay blank with the reason in the console
    // only (V14).
    if (deviceInitialized.current) return
    setUnavailable(true)
    setNoticeShown(true)
  }, [])
  const dismissNotice = useCallback(() => {
    setNoticeShown(false)
  }, [])

  return {
    generation: Math.min(losses, MAX_REDRAWS),
    notice: !noticeShown
      ? null
      : unavailable
        ? 'unavailable'
        : losses > MAX_REDRAWS
          ? 'stopped'
          : 'redrawn',
    onDeviceInitialized,
    onError,
    dismissNotice,
  }
}

// New instances of the same layers, for a new Deck.
export function cloneLayers(layers: LayersList): LayersList {
  return layers.map((layer) =>
    Array.isArray(layer) ? cloneLayers(layer) : layer ? layer.clone({}) : layer,
  )
}
