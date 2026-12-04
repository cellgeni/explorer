// Opens a BigDataViewer dataset (its XML) as an image: through bdvDataset.ts,
// which presents each image of the dataset as OME-Zarr, and the OME-Zarr
// loader, which shows it. `#image=`, `#c=`, `#z=`, `#t=` and `#p=` in the URL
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
import { BdvDataset } from './bdvDataset'
import { isBdvUrl } from './bdvUrl'

export { isBdvUrl }

// Datasets kept open, by XML URL: their HDF5 files and chunk indexes.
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
  const { xmlUrl, image } = parseBdvSelection(url)
  const dataset = await abortable(openBdvDataset(xmlUrl, options), signal)

  for (const notice of dataset.notices) {
    notifyFallback(onFallback, {
      source: 'BigDataViewer dataset',
      message: notice.message,
      coalesceKey: `bdv:${xmlUrl}:${notice.key}`,
    })
  }

  const group = dataset.groups[image]

  if (group === undefined) {
    throw new Error(
      `The BigDataViewer dataset has ${dataset.groups.length.toString()} images; image ${image.toString()} does not exist.`,
    )
  }

  const store = await abortable(dataset.store(group.index), signal)
  const sourceUrl = bdvImageUrl(xmlUrl, group.index)

  return openOmeZarrImageWithOptions(url, {
    location: zarr.root(store),
    sourceUrl,
    ...(signal === undefined ? {} : { signal }),
    ...(group.viewNames.length > 1
      ? { positionAxis: { name: 'p', names: group.viewNames, noun: group.viewNoun } }
      : {}),
    ...(dataset.groups.length > 1
      ? { imageChoices: imageChoices(xmlUrl, dataset, group.index) }
      : {}),
  })
}

function openBdvDataset(
  xmlUrl: string,
  options: OpenBdvImageOptions,
): Promise<BdvDataset> {
  const known = openDatasets.get(xmlUrl)

  if (known !== undefined) {
    openDatasets.delete(xmlUrl)
    openDatasets.set(xmlUrl, known)
    return known
  }

  const promise = BdvDataset.open(xmlUrl, options)
  openDatasets.set(xmlUrl, promise)
  promise.catch(() => {
    if (openDatasets.get(xmlUrl) === promise) {
      openDatasets.delete(xmlUrl)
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
  xmlUrl: string,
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
      url: bdvImageUrl(xmlUrl, group.index),
      title: `Setups ${group.setupIds.join(', ')}`,
    })),
  }
}

// The URL that opens one image of the dataset: the XML's for the first.
function bdvImageUrl(xmlUrl: string, image: number): string {
  if (image === 0) {
    return xmlUrl
  }

  const parsed = new URL(xmlUrl)
  parsed.hash = `image=${image.toString()}`
  return parsed.toString()
}

function parseBdvSelection(url: string): {
  readonly xmlUrl: string
  readonly image: number
} {
  const parsed = new URL(url)
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''))
  const image = Number(params.get('image') ?? '0')
  parsed.hash = ''

  return {
    xmlUrl: parsed.toString(),
    image: Number.isInteger(image) && image >= 0 ? image : 0,
  }
}
