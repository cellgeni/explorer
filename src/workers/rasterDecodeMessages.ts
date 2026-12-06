import type { RasterImage } from '../raster/rasterImage'

// A raster decode worker reads one PNG or JPEG over HTTP and exits: it
// fetches the file, decodes it, makes its halved levels and sends them back
// transferred.

export interface RasterDecodeWorkerRequest {
  readonly type: 'read'
  readonly url: string
  readonly maxDecodedBytes?: number
}

export type RasterDecodeWorkerResponse =
  | { readonly type: 'progress'; readonly received: number; readonly total?: number }
  | { readonly type: 'image'; readonly image: RasterImage }
  | { readonly type: 'error'; readonly error: string; readonly errorName?: string }
