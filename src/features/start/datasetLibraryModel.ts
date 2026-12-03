import type { DatasetReader } from '../../datasets/datasetReader'
import { PLATFORM_NAMES, type AppPlatformKind } from '../app-shell/platformAdapter'
import {
  DEFAULT_EXAMPLES_INDEX_URL,
  isCollectionExample,
  type Example,
} from './examplesIndex'
import type { RecentDataset } from './recentDatasets'
import type { S3Settings } from '../../utils/s3Address'
import type { ExamplesState } from './useExamplesIndex'

// Datasets to open with one click (plan 15.3-A): the example
// gallery and recent datasets, on the start screen and in the dataset menu.
export interface DatasetLibraryModel {
  readonly examples: ExamplesState
  // Where the gallery comes from, for the "couldn't be loaded" message.
  readonly examplesIndexUrl: string
  readonly onLoadExamples: () => void
  readonly onRetryExamples: () => void
  readonly recent: readonly RecentDataset[]
  readonly onRemoveRecent: (url: string) => void
  // Opens the dataset in place, as Load Dataset does, with the reader and S3
  // endpoint settings a recent dataset was opened with.
  readonly onOpen: (url: string, reader?: DatasetReader | null, s3?: S3Settings) => void
  // Opens the collection in place, in the place of any collection open.
  readonly onOpenCollection: (url: string) => void
}

// The address of a link that opens a dataset, on this deployment: a gallery
// card never uses the index's viewerUrl, so self-hosted copies stay on their
// own host.
export function datasetLinkHref(
  datasetUrl: string,
  pathname: string,
  reader: DatasetReader | null = null,
  s3?: S3Settings,
): string {
  const href = `${pathname}?dataset=${encodeURIComponent(datasetUrl)}${s3LinkQuery(s3)}`
  return reader === null ? href : `${href}&reader=${reader}`
}

// The S3 endpoint settings an S3 address is read with, for a link to it.
function s3LinkQuery(s3: S3Settings | undefined): string {
  if (s3 === undefined) return ''

  return [
    s3.endpoint === undefined ? '' : `&s3Endpoint=${encodeURIComponent(s3.endpoint)}`,
    s3.region === undefined ? '' : `&s3Region=${encodeURIComponent(s3.region)}`,
    s3.style === undefined ? '' : `&s3Style=${s3.style}`,
  ].join('')
}

// The address that opens a collection, on this deployment. A click in the
// viewer opens the collection in place (CollectionLink); the address is what
// a new tab, or a copied link, opens.
export function collectionLinkHref(
  collectionUrl: string,
  pathname: string,
  s3?: S3Settings,
): string {
  return `${pathname}?collection=${encodeURIComponent(collectionUrl)}${s3LinkQuery(s3)}`
}

// Whether a click on a link is the plain one that the app answers itself: a
// middle or modified click is left to the browser, which opens the link in a
// new tab or window.
export function isPlainLeftClick(event: {
  readonly button: number
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
}): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

// What an example card says it is: its platform, or a collection and its size.
export function exampleKindLabel(example: Example): string | null {
  if (!isCollectionExample(example)) return platformDisplayName(example.platform)

  const count = example.datasets
  if (count === undefined) return 'Collection'
  return `Collection of ${count.toLocaleString()} ${count === 1 ? 'dataset' : 'datasets'}`
}

// "Xenium" for 'xenium'; an unknown platform as written, capitalised.
export function platformDisplayName(platform: string | undefined): string | null {
  if (platform === undefined) return null
  if (Object.hasOwn(PLATFORM_NAMES, platform)) {
    return PLATFORM_NAMES[platform as AppPlatformKind]
  }
  return platform.charAt(0).toUpperCase() + platform.slice(1)
}

export function examplesUnavailableMessage(examplesIndexUrl: string): string {
  if (examplesIndexUrl === DEFAULT_EXAMPLES_INDEX_URL) {
    return "Examples couldn't be loaded from GitHub."
  }

  try {
    return `Examples couldn't be loaded from ${new URL(examplesIndexUrl).host}.`
  } catch {
    return "Examples couldn't be loaded."
  }
}
