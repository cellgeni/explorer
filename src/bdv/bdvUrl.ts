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

// An `.h5` URL (or Zenodo's `.h5/content`), which may be a BigDataViewer HDF5
// file: only its contents tell, since a 10x feature-barcode matrix is an `.h5`
// too.
export function isBdvHdf5CandidateUrl(url: string): boolean {
  return /\.h5(?:\/content)?(?:$|[?#])/i.test(url)
}
