/// <reference lib="webworker" />

import { decodeJpegTileBitmap } from '../codecs/jpeg'
import { normaliseToRgba } from '../codecs/jpeg2000'
import { decodeTiffStripBand } from '../codecs/tiffStrips'
import { decodeTiffTilePixels, TIFF_COMPRESSION_JPEG } from '../codecs/tiffTile'
import {
  tileRasterTransfer,
  tileSamplesRaster,
  type TileRaster,
} from '../data/tileRaster'
import type {
  TileDecodeRequest,
  TileDecodeResponse,
  TileDecodeWorkerRequest,
  TileLabelIdsRequest,
  TileLabelTraceRequest,
  TilePixelsRequest,
  TileStripBandRequest,
} from './tileDecodeMessages'
import { handleTileMeasureRequest } from './tileMeasureCore'
import { handleTileSamplesRequest } from './tileSamplesCore'
import { tiffLabelIdTile, traceTiffLabelTile } from './tiffLabelTraceCore'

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

  if ('labelIds' in request) {
    void labelIdTile(request)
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

async function labelIdTile(request: TileLabelIdsRequest): Promise<void> {
  try {
    const ids = await tiffLabelIdTile(new Uint8Array(request.bytes), request)
    const response: TileDecodeResponse = { id: request.id, ok: true, ids }

    workerScope.postMessage(response, [ids.labels.buffer, ids.slots.buffer])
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
    const raster: TileRaster =
      bytes.byteLength === 0
        ? emptyTile(request)
        : ((await browserDecodedJpegTile(bytes, request)) ??
          (await decodedTile(bytes, request)))
    const response: TileDecodeResponse = { id: request.id, ok: true, raster }

    workerScope.postMessage(response, tileRasterTransfer(raster))
  } catch (cause) {
    const response: TileDecodeResponse = {
      id: request.id,
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    }

    workerScope.postMessage(response)
  }
}

// A channel's samples as decoded, which the canvas windows and colours as it
// draws; an RGB tile as a bitmap.
async function decodedTile(
  bytes: Uint8Array,
  request: TileDecodeRequest,
): Promise<TileRaster> {
  const decoded = await decodeTiffTilePixels(bytes, request)
  const samplesPerPixel = decoded.samplesPerPixel ?? 1

  if (samplesPerPixel < 3) {
    return tileSamplesRaster(
      samplesPerPixel === 1
        ? decoded.pixels
        : firstSamples(decoded.pixels, samplesPerPixel),
      decoded.width,
      decoded.height,
    )
  }

  const rgba = normaliseToRgba(decoded.pixels, decoded.width, decoded.height, undefined, {
    samplesPerPixel,
  })
  const imageDataArray: Uint8ClampedArray<ArrayBuffer> = new Uint8ClampedArray(rgba.rgba)
  const bitmap = await createImageBitmap(
    new ImageData(imageDataArray, decoded.width, decoded.height),
  )

  return { kind: 'bitmap', bitmap, width: decoded.width, height: decoded.height }
}

// The first sample of each pixel of interleaved samples.
function firstSamples(
  pixels: Uint8Array | Uint16Array,
  samplesPerPixel: number,
): Uint8Array | Uint16Array {
  const first =
    pixels instanceof Uint16Array
      ? new Uint16Array(Math.floor(pixels.length / samplesPerPixel))
      : new Uint8Array(Math.floor(pixels.length / samplesPerPixel))

  for (let index = 0; index < first.length; index += 1) {
    first[index] = pixels[index * samplesPerPixel] ?? 0
  }

  return first
}

// 8-bit RGB JPEG tiles (H&E slides) are drawn as stored, so the browser's
// decoder makes the bitmap directly. Undefined for other tiles, or when the
// browser cannot decode this one.
async function browserDecodedJpegTile(
  bytes: Uint8Array,
  request: TileDecodeRequest,
): Promise<TileRaster | undefined> {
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
    : { kind: 'bitmap', bitmap, width: bitmap.width, height: bitmap.height }
}

// A tile the file leaves out (zero bytes) is drawn transparent.
function emptyTile(request: TileDecodeRequest): TileRaster {
  return {
    kind: 'empty',
    width: Math.max(1, request.tileWidth ?? 1),
    height: Math.max(1, request.tileHeight ?? 1),
  }
}
