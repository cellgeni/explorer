// Opens a BigDataViewer dataset (its XML, or its HDF5 file) as an image:
// through bdvDataset.ts, which presents each image of the dataset as OME-Zarr,
// and the OME-Zarr loader, which shows it. `#image=`, `#c=`, `#z=`, `#t=` and `#p=` in the URL
// select an image (where the dataset's setups differ in size), a channel, a z
// plane, a timepoint and a view (tile, angle, illumination), each counted
// from 0.
import * as zarr from 'zarrita'
import { releaseWithDatasets } from '../data/datasetResources'
import { notifyFallback, type FallbackNotifier } from '../data/fallbackNotice'
import type { ImagePyramidImageChoices, ImagePyramidLoader } from '../data/imagePyramid'
import type { PersistentByteRangeCache } from '../data/persistentByteRangeCache'
import { abortable } from '../utils/abortable'
import { openOmeZarrImageWithOptions } from '../zarr/omeZarrLoader'
import { BdvDataset, BdvNotBdvError } from './bdvDataset'
import { isBdvHdf5CandidateUrl, isBdvUrl } from './bdvUrl'

export { isBdvHdf5CandidateUrl, isBdvUrl }

// Datasets kept open, by the URL they were opened by (the XML's or the HDF5
// file's): their HDF5 files and chunk indexes.
const OPEN_DATASET_LIMIT = 4
const openDatasets = new Map<string, Promise<BdvDataset>>()
releaseWithDatasets(openDatasets)

// Tests open different fake datasets at one URL.
export function clearOpenBdvDatasets(): void {
  openDatasets.clear()
}

export interface OpenBdvImageOptions {
  readonly fetcher?: typeof fetch
  readonly byteRangeCache?: PersistentByteRangeCache | null
}

export async function openBdvImage(
  url: string,
  signal?: AbortSignal,
  onFallback?: FallbackNotifier,
  options: OpenBdvImageOptions = {},
): Promise<ImagePyramidLoader> {
  const { datasetUrl, image } = parseBdvSelection(url)
  const dataset = await abortable(openBdvDataset(datasetUrl, options), signal)

  for (const notice of dataset.notices) {
    notifyFallback(onFallback, {
      source: 'BigDataViewer dataset',
      message: notice.message,
      coalesceKey: `bdv:${datasetUrl}:${notice.key}`,
    })
  }

  const group = dataset.groups[image]

  if (group === undefined) {
    throw new Error(
      `The BigDataViewer dataset has ${dataset.groups.length.toString()} images; image ${image.toString()} does not exist.`,
    )
  }

  const store = await abortable(dataset.store(group.index), signal)
  const sourceUrl = bdvImageUrl(datasetUrl, group.index)

  return openOmeZarrImageWithOptions(url, {
    location: zarr.root(store),
    sourceUrl,
    ...(signal === undefined ? {} : { signal }),
    ...(group.viewNames.length > 1
      ? { positionAxis: { name: 'p', names: group.viewNames, noun: group.viewNoun } }
      : {}),
    ...(dataset.groups.length > 1
      ? { imageChoices: imageChoices(datasetUrl, dataset, group.index) }
      : {}),
  })
}

// Whether an `.h5` is a BigDataViewer HDF5 file, for detection; the dataset
// opened to tell is kept for the image. Only a file that is not one answers
// false: other failures, such as the network's, are thrown.
export async function isBdvHdf5File(
  url: string,
  signal?: AbortSignal,
  options: OpenBdvImageOptions = {},
): Promise<boolean> {
  try {
    await abortable(openBdvDataset(url, options), signal)
    return true
  } catch (error) {
    if (error instanceof BdvNotBdvError) {
      return false
    }

    throw error
  }
}

function openBdvDataset(
  datasetUrl: string,
  options: OpenBdvImageOptions,
): Promise<BdvDataset> {
  const known = openDatasets.get(datasetUrl)

  if (known !== undefined) {
    openDatasets.delete(datasetUrl)
    openDatasets.set(datasetUrl, known)
    return known
  }

  const promise = BdvDataset.open(datasetUrl, options)
  openDatasets.set(datasetUrl, promise)
  promise.catch(() => {
    if (openDatasets.get(datasetUrl) === promise) {
      openDatasets.delete(datasetUrl)
    }
  })

  for (const oldest of openDatasets.keys()) {
    if (openDatasets.size <= OPEN_DATASET_LIMIT) {
      break
    }

    openDatasets.delete(oldest)
  }

  return promise
}

// The dataset's images whose setups differ in size or pyramid (an EM image
// and light microscopy channels), each opened on its own.
function imageChoices(
  datasetUrl: string,
  dataset: BdvDataset,
  selected: number,
): ImagePyramidImageChoices {
  return {
    label: 'Image',
    title:
      'The images of this BigDataViewer dataset whose setups differ in size or voxel size. Each opens as a dataset of its own.',
    selected,
    choices: dataset.groups.map((group) => ({
      label: group.label,
      url: bdvImageUrl(datasetUrl, group.index),
      title: `Setups ${group.setupIds.join(', ')}`,
    })),
  }
}

// The URL that opens one image of the dataset: the dataset's for the first.
function bdvImageUrl(datasetUrl: string, image: number): string {
  if (image === 0) {
    return datasetUrl
  }

  const parsed = new URL(datasetUrl)
  parsed.hash = `image=${image.toString()}`
  return parsed.toString()
}

function parseBdvSelection(url: string): {
  readonly datasetUrl: string
  readonly image: number
} {
  const parsed = new URL(url)
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''))
  const image = Number(params.get('image') ?? '0')
  parsed.hash = ''

  return {
    datasetUrl: parsed.toString(),
    image: Number.isInteger(image) && image >= 0 ? image : 0,
  }
}
