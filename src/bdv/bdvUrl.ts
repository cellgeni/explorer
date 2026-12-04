// Whether a URL names a BigDataViewer dataset's XML (BigStitcher, Fiji's BDV
// export, Mastodon), a query or hash allowed, or Zenodo's `/content` after the
// file name. OME companion files (`.ome.xml`) are not BDV datasets. Kept apart
// from the loader so that detection does not load it.
export function isBdvUrl(url: string): boolean {
  return (
    /\.xml(?:\/content)?(?:$|[?#])/i.test(url) &&
    !/\.ome\.xml(?:\/content)?(?:$|[?#])/i.test(url)
  )
}
