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
  const {
    unavailable,
    onDeviceInitialized: markDeviceInitialized,
    onError,
  } = useDeckWebgl2()
  const [losses, setLosses] = useState(0)
  const [noticeShown, setNoticeShown] = useState(false)
  const [unavailableDismissed, setUnavailableDismissed] = useState(false)
  const onDeviceInitialized = useCallback(
    (device: DeckDevice) => {
      markDeviceInitialized()
      // For the 3D view's choice of level, before its own context exists.
      noteGpuMax3dTextureSize(device.limits.maxTextureDimension3D)
      void device.lost.then(() => {
        // ReleasingDeck loses the context of a view that has left the page.
        const canvas = device.canvasContext?.canvas
        if (!(canvas instanceof HTMLCanvasElement) || !canvas.isConnected) return
        setLosses((count) => count + 1)
        setNoticeShown(true)
      })
    },
    [markDeviceInitialized],
  )
  const dismissNotice = useCallback(() => {
    setNoticeShown(false)
    setUnavailableDismissed(true)
  }, [])

  return {
    generation: Math.min(losses, MAX_REDRAWS),
    notice:
      unavailable && !unavailableDismissed
        ? 'unavailable'
        : !noticeShown
          ? null
          : losses > MAX_REDRAWS
            ? 'stopped'
            : 'redrawn',
    onDeviceInitialized,
    onError,
    dismissNotice,
  }
}

export interface DeckWebgl2 {
  // The browser gave the Deck no WebGL 2 context, so it draws nothing.
  readonly unavailable: boolean
  readonly onDeviceInitialized: () => void
  readonly onError: (error: Error) => void
}

// An error before any device means the browser gave no WebGL 2 context
// (Firefox on a machine without a GPU, or hardware acceleration turned off),
// and the view would stay blank with the reason in the console only (V14).
// The 3D view, section stack and compare panels use this alone; the main view
// also draws again after a loss.
export function useDeckWebgl2(): DeckWebgl2 {
  const [unavailable, setUnavailable] = useState(false)
  const deviceInitialized = useRef(false)
  const onDeviceInitialized = useCallback(() => {
    deviceInitialized.current = true
  }, [])
  const onError = useCallback((error: Error) => {
    // What deck.gl does when given no onError.
    log.error(error.message, error.cause)()
    if (deviceInitialized.current) return
    setUnavailable(true)
  }, [])

  return { unavailable, onDeviceInitialized, onError }
}

// What a view says when the browser gave it no WebGL 2 context.
export function noWebgl2Notice(what: string): string {
  return `${what} cannot be drawn: this browser gave the page no WebGL 2. Turn on hardware acceleration, or try another browser.`
}

// New instances of the same layers, for a new Deck.
export function cloneLayers(layers: LayersList): LayersList {
  return layers.map((layer) =>
    Array.isArray(layer) ? cloneLayers(layer) : layer ? layer.clone({}) : layer,
  )
}
