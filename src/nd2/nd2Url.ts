// Whether a URL names an ND2 file, a query or hash allowed. Kept apart from
// the loader so that detection does not load it.
export function isNd2Url(url: string): boolean {
  return /\.nd2(?:$|[?#])/i.test(url)
}
