import { fetchWithS3Access } from './s3Access'

// The fetch the app reads dataset files with, wherever a reader is given
// none (plan 37, M2). A read of a bucket this tab has credentials for goes
// out presigned (s3Access.ts); every other read goes to the page's fetch at
// the time of the call, unchanged, so the zip-folder wrapper
// (installZipFolderFetch) still answers the files of a registered zip. The
// page's own fetch is not replaced: what reads with credentials is what
// reads through here.
//
// A file in a registered zip folder (zipFolder.ts) is answered on the page
// from the zip, whose own reads come back through here: its address is passed
// to the page's fetch unsigned, though it may be under a private bucket.
export const datasetFetch: typeof fetch = (input, init) =>
  answeredOnPage(input)
    ? init === undefined
      ? globalThis.fetch(input)
      : globalThis.fetch(input, init)
    : fetchWithS3Access(input, init, (...args) => globalThis.fetch(...args))

let answeredOnPage: (input: RequestInfo | URL) => boolean = () => false

// Names the addresses the page's own fetch answers (installZipFolderFetch).
export function answerDatasetFetchOnPage(
  answers: (input: RequestInfo | URL) => boolean,
): void {
  answeredOnPage = answers
}
