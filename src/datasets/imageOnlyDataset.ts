import { micrometers, micrometersPerPixelY } from '../data/coords'
import { noteExpectedFile } from '../data/hostResponses'
import { openImagePyramid, openImagePyramidOptions } from '../data/morphologyImage'
import type { FallbackNotice, FallbackNotifier } from '../data/fallbackNotice'
import type { GexResult } from '../data/gex'
import type { ImagePyramidLoader, ImagePyramidOpener } from '../data/imagePyramid'
import type {
  DatasetMeta,
  ElementBatch,
  ImageSource,
  SpatialDataset,
  SpatialElementId,
} from './spatialDataset'
import type { Annotation } from '../data/annotation'
import { urlFileName } from '../data/urlFileName'
import {
  byteProgressText,
  throttleByteProgress,
  type LoadStepReporter,
} from '../data/loadProgress'

export interface ImageOnlyDatasetOptions {
  readonly imageUrl: string
  // `.zchunkstore` sidecar named by the dataset manifest.
  readonly zchunkStoreUrl?: string
  readonly openImage?: ImagePyramidOpener
  // A PNG or JPEG at an address whose name does not say so, which detection
  // knew by its first bytes.
  readonly raster?: boolean
  // The load's step line: a PNG or JPEG is read whole before it is drawn,
  // so its bytes read are reported.
  readonly onProgress?: LoadStepReporter
}

export class ImageOnlyDataset implements SpatialDataset<SpatialElementId> {
  readonly imageUrl: string
  private readonly zchunkStoreUrl: string | undefined
  private readonly openImage: ImagePyramidOpener
  private readonly onProgress: LoadStepReporter | undefined
  private readonly raster: boolean
  private loaderPromise: Promise<ImagePyramidLoader> | null = null
  // What opening the image noted (a pixel size it assumed, say): the image
  // opens once, for meta() as well as the viewer.
  private openingNotices: FallbackNotice[] = []

  constructor(options: ImageOnlyDatasetOptions) {
    this.imageUrl = options.imageUrl
    this.zchunkStoreUrl = options.zchunkStoreUrl
    this.openImage = options.openImage ?? openImagePyramid
    this.onProgress = options.onProgress
    this.raster = options.raster === true
    // The user or a manifest named the image, so it should be there.
    noteExpectedFile(this.imageUrl)
  }

  async meta(): Promise<DatasetMeta> {
    const loader = await this.loader()
    const widthMicrometers = loader.imageWidth * loader.units.micrometersPerPixel
    const heightMicrometers = loader.imageHeight * micrometersPerPixelY(loader.units)

    return {
      platform: 'image',
      units: loader.units,
      extent: {
        minX: micrometers(0),
        maxX: micrometers(widthMicrometers),
        minY: micrometers(0),
        maxY: micrometers(heightMicrometers),
      },
      capabilities: { cellBoundaries: false },
      channels: loader.channels.map((channel) => ({
        id: channel.id,
        index: channel.index,
        name: channel.name,
        color: channel.color,
        contrast: channel.contrast,
        ...(channel.fileName === undefined ? {} : { fileName: channel.fileName }),
        ...(channel.purpose === undefined ? {} : { purpose: channel.purpose }),
      })),
    }
  }

  async elements(): Promise<ElementBatch<SpatialElementId>> {
    return { elements: [] }
  }

  async matrix(ids: readonly SpatialElementId[]): Promise<GexResult<SpatialElementId>> {
    return {
      geneNames: [],
      cells: new Map(ids.map((id) => [id, { geneNames: [], counts: [] }])),
    }
  }

  imageNotices(): readonly FallbackNotice[] {
    return this.openingNotices
  }

  async annotations(): Promise<readonly Annotation<SpatialElementId>[]> {
    return []
  }

  async image(): Promise<ImageSource> {
    return {
      kind: 'pyramid',
      loader: await this.loader(),
      openChannelLoader: (url, signal, onFallback) =>
        this.openSourceImage(url, signal, onFallback),
    }
  }

  // A failed open is not kept, so asking again opens the image again.
  private loader(): Promise<ImagePyramidLoader> {
    if (this.loaderPromise === null) {
      const notices: FallbackNotice[] = []
      this.openingNotices = notices
      const promise = this.openSourceImage(
        this.imageUrl,
        undefined,
        (notice) => {
          notices.push(notice)
        },
        this.readProgress(),
      )
      this.loaderPromise = promise
      promise.catch(() => {
        if (this.loaderPromise === promise) {
          this.loaderPromise = null
        }
      })
    }

    return this.loaderPromise
  }

  // The image and its channel files (`#ifd=N` or sibling files) open with the
  // manifest's sidecar.
  private openSourceImage(
    url: string,
    signal?: AbortSignal,
    onFallback?: FallbackNotifier,
    onReadProgress?: (received: number, total: number | undefined) => void,
  ): Promise<ImagePyramidLoader> {
    const options = openImagePyramidOptions(this.zchunkStoreUrl)
    const raster = this.raster && sameFile(url, this.imageUrl)

    return this.openImage(
      url,
      signal,
      onFallback,
      onReadProgress === undefined && !raster
        ? options
        : {
            ...options,
            ...(raster ? { raster } : {}),
            ...(onReadProgress === undefined ? {} : { onReadProgress }),
          },
    )
  }

  // "Reading slide.png: 45% of 12.3 MB", in place of the last such step.
  private readProgress():
    ((received: number, total: number | undefined) => void) | undefined {
    const report = this.onProgress

    if (report === undefined) {
      return undefined
    }

    const name = urlFileName(this.imageUrl)
    return throttleByteProgress((received, total) => {
      report(`Reading ${name}: ${byteProgressText(received, total)}`, {
        coalesceKey: `image-read:${this.imageUrl}`,
      })
    })
  }
}

// Whether two addresses name one file, whatever view of it their fragments
// choose.
function sameFile(url: string, other: string): boolean {
  return (url.split('#')[0] ?? url) === (other.split('#')[0] ?? other)
}
