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
