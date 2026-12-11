import { isJpegFile } from './jpegFile'
import { isPngFile } from './pngFormat'

// Whether a URL names a PNG or JPEG file, a query or hash allowed, or
// Zenodo's `/content` after the file name. A gzipped copy (`.png.gz`, as GEO
// publishes Visium images) is not one. Kept apart from the loader so that
// detection does not load it.
export function isPngUrl(url: string): boolean {
  return /\.png(?:\/content)?(?:$|[?#])/i.test(url)
}

export function isJpegUrl(url: string): boolean {
  return /\.(?:jpe?g|jfif)(?:\/content)?(?:$|[?#])/i.test(url)
}

export function isRasterImageUrl(url: string): boolean {
  return isPngUrl(url) || isJpegUrl(url)
}

// A PNG or JPEG from its first bytes (8 are enough), for an address whose
// name does not say what it is; null for anything else.
export function sniffRasterKind(bytes: Uint8Array): 'png' | 'jpeg' | null {
  if (isPngFile(bytes)) {
    return 'png'
  }

  return isJpegFile(bytes) ? 'jpeg' : null
}
