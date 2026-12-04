// Whether a URL names a Zeiss CZI file, a query or hash allowed, or Zenodo's
// `/content` after the file name. Kept apart from the loader so that
// detection does not load it.
export function isCziUrl(url: string): boolean {
  return /\.czi(?:\/content)?(?:$|[?#])/i.test(url)
}
