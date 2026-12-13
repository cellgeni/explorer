import {
  DATASET_FILE_DEFAULTS,
  isAbsoluteUrl,
  manifestFileAbsent,
  manifestImageAttachment,
  manifestZchunkStoreUrl,
  resolveManifestPath,
  type DatasetFileRole,
  type DatasetImageAttachment,
  type DatasetManifestAbsentFile,
  type DatasetManifest,
  type DatasetManifestChannelSet,
  type DatasetManifestChannelSetting,
  type DatasetManifestCustomImage,
  type DatasetManifestFile,
  type DatasetManifestSegment,
} from '../datasets/datasetManifest'
import { dropDatasets } from '../datasets/datasetCache'
import { folderFileUrl } from '../utils/folderUrl'
import type { DatasetCollection } from '../datasets/datasetCollection'

// Manifests found by detection, per dataset URL, and null where detection
// found none. Readers only receive the dataset URL, so they look up relocated
// files here.
const datasetManifests = new Map<string, DatasetManifest | null>()

export function setDatasetManifest(
  baseUrl: string,
  manifest: DatasetManifest | undefined,
): void {
  const key = datasetUrlKey(baseUrl)
  const previous = datasetManifests.get(key)
  const next = manifest ?? null
  datasetManifests.set(key, next)

  // A dataset opened under another manifest holds the files that one named,
  // and its readers would find the new ones here, so it is opened afresh.
  // The first detection of a URL is the one its dataset opens with.
  if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(next)) {
    dropDatasets(key)
  }
}

export function datasetManifestFor(baseUrl: string): DatasetManifest | undefined {
  return datasetManifests.get(datasetUrlKey(baseUrl)) ?? undefined
}

// Images that collections pair with their datasets, per dataset URL. A
// collection's are registered when it is read, before any of its datasets is
// opened, and stay registered so a dataset keeps its image (and its cells
// their placement) after the collection closes; a later collection listing
// the same dataset replaces them.
const datasetImages = new Map<string, DatasetImageAttachment>()
// The custom image layers they list, and the channel settings and sets the
// collection gives their images, kept the same way.
const datasetCustomImages = new Map<string, readonly DatasetManifestCustomImage[]>()
const datasetChannelSettings = new Map<
  string,
  Readonly<Record<string, DatasetManifestChannelSetting>>
>()
const datasetChannelSets = new Map<string, readonly DatasetManifestChannelSet[]>()
// Segment Region's settings the collection gives them (plan 45, M2).
const datasetSegments = new Map<string, DatasetManifestSegment>()
// The 3D view's `Rendering` the collection gives them.
const datasetImageRenderings = new Map<string, string>()
// The SpatialData coordinate system a collection opens each store in.
const datasetStoreCoordinateSystems = new Map<string, string>()

export function registerCollectionDatasets(collection: DatasetCollection): void {
  const channelSettings = collection.defaults?.channelSettings
  const channelSets = collection.defaults?.channelSets
  const segment = collection.defaults?.segment
  const imageRendering = collection.defaults?.imageRendering

  for (const entry of collection.datasets) {
    const key = datasetUrlKey(entry.url)

    if (entry.image === undefined) {
      datasetImages.delete(key)
    } else {
      datasetImages.set(key, entry.image)
    }

    if (entry.customImages === undefined) {
      datasetCustomImages.delete(key)
    } else {
      datasetCustomImages.set(key, entry.customImages)
    }

    if (channelSettings === undefined) {
      datasetChannelSettings.delete(key)
    } else {
      datasetChannelSettings.set(key, channelSettings)
    }

    if (channelSets === undefined) {
      datasetChannelSets.delete(key)
    } else {
      datasetChannelSets.set(key, channelSets)
    }

    if (segment === undefined) {
      datasetSegments.delete(key)
    } else {
      datasetSegments.set(key, segment)
    }

    if (imageRendering === undefined) {
      datasetImageRenderings.delete(key)
    } else {
      datasetImageRenderings.set(key, imageRendering)
    }

    if (entry.storeCoordinateSystem === undefined) {
      datasetStoreCoordinateSystems.delete(key)
    } else {
      datasetStoreCoordinateSystems.set(key, entry.storeCoordinateSystem)
    }
  }
}

// The image a collection pairs with the dataset, else the one its H5AD
// manifest names. The manifest is known once detection has read it.
export function datasetImageFor(baseUrl: string): DatasetImageAttachment | undefined {
  return (
    collectionImageFor(baseUrl) ?? manifestImageAttachment(datasetManifestFor(baseUrl))
  )
}

// Only the collection's: the manifest belongs to the URL, so a dataset
// instance cached by URL already has its image.
export function collectionImageFor(baseUrl: string): DatasetImageAttachment | undefined {
  return datasetImages.get(datasetUrlKey(baseUrl))
}

// The custom image layers a collection lists for the dataset, which replace
// its manifest's.
export function collectionCustomImagesFor(
  baseUrl: string,
): readonly DatasetManifestCustomImage[] | undefined {
  return datasetCustomImages.get(datasetUrlKey(baseUrl))
}

// The channel settings a collection gives the dataset's image.
export function collectionChannelSettingsFor(
  baseUrl: string,
): Readonly<Record<string, DatasetManifestChannelSetting>> | undefined {
  return datasetChannelSettings.get(datasetUrlKey(baseUrl))
}

// The coordinate system a collection opens the dataset's SpatialData store
// in, over its manifest's.
export function collectionStoreCoordinateSystemFor(baseUrl: string): string | undefined {
  return datasetStoreCoordinateSystems.get(datasetUrlKey(baseUrl))
}

// The channel sets a collection gives the dataset's image (plan 44).
export function collectionChannelSetsFor(
  baseUrl: string,
): readonly DatasetManifestChannelSet[] | undefined {
  return datasetChannelSets.get(datasetUrlKey(baseUrl))
}

// Segment Region's settings a collection gives the dataset, which replace its
// manifest's (plan 45, M2).
export function collectionSegmentFor(
  baseUrl: string,
): DatasetManifestSegment | undefined {
  return datasetSegments.get(datasetUrlKey(baseUrl))
}

// The 3D view's `Rendering` a collection gives the dataset, which replaces its
// manifest's.
export function collectionImageRenderingFor(baseUrl: string): string | undefined {
  return datasetImageRenderings.get(datasetUrlKey(baseUrl))
}

// For tests.
export function clearCollectionDatasets(): void {
  datasetImages.clear()
  datasetCustomImages.clear()
  datasetChannelSettings.clear()
  datasetChannelSets.clear()
  datasetSegments.clear()
  datasetImageRenderings.clear()
  datasetStoreCoordinateSystems.clear()
}

// URL of a file inside a dataset. Relative paths resolve against the
// manifest's root when the dataset has one, as detection resolves them, so a
// path is probed and read at one URL; absolute URLs pass through.
export function datasetFileUrl(baseUrl: string, path: string): string {
  if (isAbsoluteUrl(path)) {
    return path
  }

  const rootUrl = datasetManifestFor(baseUrl)?.rootUrl

  return rootUrl === undefined
    ? folderFileUrl(baseUrl, path)
    : resolveManifestPath(rootUrl, path)
}

// URL of a standard dataset file, following the manifest when it relocates it.
export function datasetFileUrlFor(baseUrl: string, role: DatasetFileRole): string {
  return (
    manifestFileFor(baseUrl, role)?.url ??
    datasetFileUrl(baseUrl, DATASET_FILE_DEFAULTS[role])
  )
}

// Whether the dataset's manifest declares the file absent (null), so it is
// neither looked for nor offered.
export function datasetFileAbsent(
  baseUrl: string,
  key: DatasetManifestAbsentFile | DatasetFileRole,
): boolean {
  return manifestFileAbsent(datasetManifestFor(baseUrl), key)
}

// Whether a `.zchunkstore` sidecar at `url` lies in a dataset whose manifest
// declares it has none, so the locations derived from a TIFF's URL are not
// asked for.
export function zchunkStoreDeclaredAbsent(url: string): boolean {
  for (const manifest of datasetManifests.values()) {
    // The root without the query a host may grant it by.
    const root = manifest?.rootUrl.replace(/[?#].*$/, '').replace(/\/*$/, '/')

    if (
      root !== undefined &&
      url.startsWith(root) &&
      manifestFileAbsent(manifest ?? undefined, 'morphologyZchunkstore')
    ) {
      return true
    }
  }

  return false
}

// Name to show for a standard dataset file in messages: the manifest path when
// the manifest relocates it, else the standard name.
export function datasetFileLabelFor(baseUrl: string, role: DatasetFileRole): string {
  return manifestFileFor(baseUrl, role)?.path ?? DATASET_FILE_DEFAULTS[role]
}

// A Xenium file that has no standard name (morphology image, projections),
// when the manifest provides one.
export function xeniumManifestFileFor(
  baseUrl: string,
  key: 'morphology' | 'umap' | 'tsne',
): DatasetManifestFile | undefined {
  const manifest = datasetManifestFor(baseUrl)
  return manifest?.platform === 'xenium' ? manifest.files[key] : undefined
}

// Whether a Xenium run has no morphology image, as its manifest declares:
// the image is absent, or experiment.xenium (which names it) is and the
// manifest names no image instead.
export function xeniumMorphologyAbsent(baseUrl: string): boolean {
  return (
    datasetFileAbsent(baseUrl, 'morphology') ||
    (datasetFileAbsent(baseUrl, 'experiment') &&
      xeniumManifestFileFor(baseUrl, 'morphology') === undefined)
  )
}

// `.zchunkstore` sidecar for the dataset's TIFF image, when the manifest
// names one.
export function zchunkStoreUrlFor(baseUrl: string): string | undefined {
  return manifestZchunkStoreUrl(datasetManifestFor(baseUrl))
}

function manifestFileFor(
  baseUrl: string,
  role: DatasetFileRole,
): DatasetManifestFile | undefined {
  const manifest = datasetManifestFor(baseUrl)

  if (manifest?.platform === 'xenium' || manifest?.platform === 'visium-hd') {
    const files: Readonly<Partial<Record<string, DatasetManifestFile>>> = manifest.files
    return files[role]
  }

  return undefined
}

function datasetUrlKey(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}
