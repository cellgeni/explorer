// An .h5ad file up to this size is downloaded whole when its host does not
// answer Range requests; a larger one needs Range support or a companion
// reference. Kept apart from h5adDataset.ts so diagnostics can use it without
// importing the reader.
export const H5AD_MAX_FILE_BYTES = 300 * 1024 * 1024

// A read that may only be by range (H5adDatasetOptions.rangeOnly) found the
// host does not answer range requests, so the file is not downloaded. Kept
// here so collection previews can catch it without importing the reader.
export class H5adRangeOnlyError extends Error {
  constructor() {
    super('H5AD file cannot be range-read, and is not downloaded whole here.')
    this.name = 'H5adRangeOnlyError'
  }
}
