// Whether a URL names a Leica LIF file, a query or hash allowed, or Zenodo's
// `/content` after the file name. Kept apart from the loader so that
// detection does not load it.
export function isLifUrl(url: string): boolean {
  return /\.lif(?:\/content)?(?:$|[?#])/i.test(url)
}
