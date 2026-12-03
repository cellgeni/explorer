import { fetchWithS3Access } from './s3Access'

// The fetch the app reads dataset files with, wherever a reader is given
// none (plan 37, M2). A read of a bucket this tab has credentials for goes
// out presigned (s3Access.ts); every other read goes to the page's fetch at
// the time of the call, unchanged, so the zip-folder wrapper
// (installZipFolderFetch) still answers the files of a registered zip. The
// page's own fetch is not replaced: what reads with credentials is what
// reads through here.
export const datasetFetch: typeof fetch = (input, init) =>
  fetchWithS3Access(input, init, (...args) => globalThis.fetch(...args))
