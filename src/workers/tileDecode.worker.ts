/// <reference lib="webworker" />

import { decodeJpegTileBitmap } from '../codecs/jpeg'
import { normaliseToRgba } from '../codecs/jpeg2000'
import { decodeTiffStripBand } from '../codecs/tiffStrips'
import { decodeTiffTilePixels, TIFF_COMPRESSION_JPEG } from '../codecs/tiffTile'
import type {
  TileDecodeRequest,
  TileDecodeResponse,
  TileDecodeWorkerRequest,
  TileLabelTraceRequest,
  TilePixelsRequest,
  TileStripBandRequest,
  WorkerDecodedTile,
} from './tileDecodeMessages'
import { handleTileMeasureRequest } from './tileMeasureCore'
import { handleTileSamplesRequest } from './tileSamplesCore'
import { traceTiffLabelTile } from './tiffLabelTraceCore'

const workerScope = self as DedicatedWorkerGlobalScope

workerScope.onmessage = (event: MessageEvent<TileDecodeWorkerRequest>) => {
  const request = event.data

  if ('sampling' in request) {
    void handleTileSamplesRequest(request, (response, transfer) => {
      workerScope.postMessage(response, transfer)
    })
    return
  }

  if ('measure' in request) {
    void handleTileMeasureRequest(request, (response, transfer) => {
      workerScope.postMessage(response, transfer)
    })
    return
  }

  if ('stripRows' in request) {
    void decodeStripBand(request)
    return
  }

  if ('labelTrace' in request) {
    void traceLabelTile(request)
    return
  }

  if ('pixels' in request) {
    void decodePixels(request)
    return
  }

  void decodeTile(request)
}

async function decodeStripBand(request: TileStripBandRequest): Promise<void> {
  try {
    const band = await decodeTiffStripBand(new Uint8Array(request.bytes), request)
    const response: TileDecodeResponse = { id: request.id, ok: true, band: band.buffer }

    workerScope.postMessage(response, [band.buffer])
  } catch (cause) {
    const response: TileDecodeResponse = {
      id: request.id,
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    }

    workerScope.postMessage(response)
  }
}

async function decodePixels(request: TilePixelsRequest): Promise<void> {
  try {
    const decoded = await decodeTiffTilePixels(new Uint8Array(request.bytes), request)
    const response: TileDecodeResponse = {
      id: request.id,
      ok: true,
      pixels: decoded.pixels,
      width: decoded.width,
      height: decoded.height,
      samplesPerPixel: decoded.samplesPerPixel ?? 1,
    }

    workerScope.postMessage(response, [decoded.pixels.buffer])
  } catch (cause) {
    const response: TileDecodeResponse = {
      id: request.id,
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    }

    workerScope.postMessage(response)
  }
}

async function traceLabelTile(request: TileLabelTraceRequest): Promise<void> {
  try {
    const trace = await traceTiffLabelTile(new Uint8Array(request.bytes), request)
    const response: TileDecodeResponse = { id: request.id, ok: true, trace }

    workerScope.postMessage(response, [
      trace.labels.buffer,
      trace.edgeOffsets.buffer,
      trace.edges.buffer,
      trace.bounds.buffer,
      trace.pixelCounts.buffer,
    ])
  } catch (cause) {
    const response: TileDecodeResponse = {
      id: request.id,
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    }

    workerScope.postMessage(response)
  }
}

async function decodeTile(request: TileDecodeRequest): Promise<void> {
  try {
    const bytes = new Uint8Array(request.bytes)
    const tile =
      bytes.byteLength === 0
        ? await emptyTile(request)
        : ((await browserDecodedJpegTile(bytes, request)) ??
          (await decodedTile(bytes, request)))
    const response: TileDecodeResponse = { id: request.id, ok: true, ...tile }

    workerScope.postMessage(response, [tile.bitmap])
  } catch (cause) {
    const response: TileDecodeResponse = {
      id: request.id,
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    }

    workerScope.postMessage(response)
  }
}

async function decodedTile(
  bytes: Uint8Array,
  request: TileDecodeRequest,
): Promise<WorkerDecodedTile> {
  const decoded = await decodeTiffTilePixels(bytes, request)
  const rgba = normaliseToRgba(
    decoded.pixels,
    decoded.width,
    decoded.height,
    request.displayWindow,
    {
      ...(request.color === undefined ? {} : { color: request.color }),
      ...(request.alphaFromIntensity === undefined
        ? {}
        : { alphaFromIntensity: request.alphaFromIntensity }),
      ...(decoded.samplesPerPixel === undefined
        ? {}
        : { samplesPerPixel: decoded.samplesPerPixel }),
    },
  )
  const imageDataArray: Uint8ClampedArray<ArrayBuffer> = new Uint8ClampedArray(rgba.rgba)
  const bitmap = await createImageBitmap(
    new ImageData(imageDataArray, decoded.width, decoded.height),
  )

  return {
    bitmap,
    width: decoded.width,
    height: decoded.height,
    lo: rgba.lo,
    hi: rgba.hi,
  }
}

// 8-bit RGB JPEG tiles (H&E slides) are drawn as stored, so the browser's
// decoder makes the bitmap directly. Undefined for other tiles, or when the
// browser cannot decode this one.
async function browserDecodedJpegTile(
  bytes: Uint8Array,
  request: TileDecodeRequest,
): Promise<WorkerDecodedTile | undefined> {
  const bitsPerSample = request.bitsPerSample ?? [8, 8, 8]

  if (
    request.compression !== TIFF_COMPRESSION_JPEG ||
    (request.samplesPerPixel ?? bitsPerSample.length) !== 3 ||
    (request.planarConfiguration ?? 1) !== 1 ||
    !bitsPerSample.every((bits) => bits === 8)
  ) {
    return undefined
  }

  const bitmap = await decodeJpegTileBitmap({
    bytes,
    ...(request.jpegTables === undefined ? {} : { tables: request.jpegTables }),
    ...(request.photometric === undefined ? {} : { photometric: request.photometric }),
  })

  return bitmap === undefined
    ? undefined
    : { bitmap, width: bitmap.width, height: bitmap.height, lo: 0, hi: 255 }
}

// A tile the file leaves out (zero bytes) is drawn transparent.
async function emptyTile(request: TileDecodeRequest): Promise<WorkerDecodedTile> {
  const width = Math.max(1, request.tileWidth ?? 1)
  const height = Math.max(1, request.tileHeight ?? 1)
  const maxSample = (request.bitsPerSample?.[0] ?? 8) <= 8 ? 255 : 65_535
  const bitmap = await createImageBitmap(new ImageData(width, height))

  return {
    bitmap,
    width,
    height,
    lo: request.displayWindow?.lo ?? 0,
    hi: request.displayWindow?.hi ?? maxSample,
  }
}
