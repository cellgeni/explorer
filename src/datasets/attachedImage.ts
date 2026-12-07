import * as zarr from 'zarrita'
import type { ImagePixelFrame } from '../data/coords'
import {
  imagePixelFrame,
  type ImagePyramidLoader,
  type ImagePyramidOpener,
} from '../data/imagePyramid'
import { openOmeZarrImageWithOptions } from '../zarr/omeZarrLoader'
import {
  isSpatialDataRootMetadata,
  openSpatialDataStore,
  readGroupAttrs,
  readSpatialDataCatalog,
  selectSpatialDataView,
  SpatialDataConsolidatedMetadataError,
  type SpatialDataStore,
} from './spatialDataCatalog'
import {
  planarTransformFromAffine,
  scaleAffine,
  type Affine2D,
} from './spatialDataTransforms'
import { declaredSpatialDataUnits } from './spatialDataUnits'

// Opens the image a collection or an H5AD manifest attaches to an AnnData
// table. An image group inside a SpatialData store (`<store>.zarr/images/he`)
// is placed as the SpatialData reader places it, by the element's
// transformation into the coordinate system the reader shows by default;
// anything else opens as a plain image, placed by its own pixel size.

export interface AttachedImageOptions {
  // The cells' or the polygons' coordinates are in the image's own pixels
  // (`image-pixels`), so the image stays at the origin, scaled by the
  // transformation's pixel size: its translation, flips and axis swaps would
  // put it away from those pixels.
  readonly inImagePixels: boolean
  readonly fetcher?: typeof fetch
  // Says how the image was placed, or why not by its store.
  readonly onProgress?: (message: string) => void
}

export interface OpenedAttachedImage {
  readonly loader: ImagePyramidLoader
  // Opens the image's other channels and planes the same way; absent for an
  // image opened as a plain one, whose channels the generic opener reads.
  readonly openChannelLoader?: ImagePyramidOpener
  // Where the image's pixels sit in the dataset, for what covers the image:
  // set for an image placed by a store's transformation, with the cells in
  // micrometres.
  readonly pixelFrame?: ImagePixelFrame
}

export async function openAttachedImage(
  url: string,
  options: AttachedImageOptions,
): Promise<OpenedAttachedImage> {
  const element = spatialDataImageElement(url)
  const placement = element === null ? null : await readPlacement(element, options)

  if (placement === null) {
    const [{ openImagePyramid }, { noteExpectedFile }] = await Promise.all([
      import('../data/morphologyImage'),
      import('../data/hostResponses'),
    ])

    // The file names the image, so it should be there.
    noteExpectedFile(url)
    return { loader: await openImagePyramid(url) }
  }

  const planar = planarTransformFromAffine(
    scaleAffine(placement.affine, placement.micrometersPerUnit),
  )
  const transform = options.inImagePixels
    ? {
        scaleX: planar.scaleX,
        scaleY: planar.scaleY,
        translateX: 0,
        translateY: 0,
      }
    : planar
  const location = zarr.root(placement.store).resolve(placement.path)
  const open: ImagePyramidOpener = (imageUrl, signal) =>
    openOmeZarrImageWithOptions(imageUrl, {
      planarTransform: transform,
      location,
      ...(signal === undefined ? {} : { signal }),
    })
  const loader = await open(url)
  const placed = `${placement.path} placed by its SpatialData transformation into coordinate system ${placement.coordinateSystem}, ${formatFactor(placement.micrometersPerUnit)} µm per unit (${placement.unitsDetail})`

  options.onProgress?.(
    options.inImagePixels
      ? `Attached image ${placed}; as coordinates are in image pixels, only its scale is used, and the image stays at the origin`
      : `Attached image ${placed}`,
  )

  return {
    loader,
    openChannelLoader: open,
    ...(options.inImagePixels ? {} : { pixelFrame: imagePixelFrame(loader) }),
  }
}

// An image element of a SpatialData store, named by the URL's path:
// `<store>.zarr/images/<name>`. The store is the URL up to `.zarr`.
export function spatialDataImageElement(
  url: string,
): { readonly storeUrl: string; readonly name: string } | null {
  let parsed: URL

  try {
    parsed = new URL(url)
  } catch {
    return null
  }

  const match = /^(.*\.zarr)\/images\/([^/]+)\/*$/i.exec(parsed.pathname)

  if (match?.[1] === undefined || match[2] === undefined) {
    return null
  }

  parsed.hash = ''
  parsed.pathname = match[1]

  try {
    return { storeUrl: parsed.toString(), name: decodeURIComponent(match[2]) }
  } catch {
    return null
  }
}

// An image the viewer cannot place as its store says, which it does not draw
// as it would be misplaced.
export class AttachedImagePlacementError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AttachedImagePlacementError'
  }
}

interface SpatialDataImagePlacement {
  readonly store: SpatialDataStore
  readonly path: string
  // Element pixels -> coordinate-system units.
  readonly affine: Affine2D
  readonly coordinateSystem: string
  readonly micrometersPerUnit: number
  readonly unitsDetail: string
}

// How the store places the image element, or null to open the group on its
// own: the store is not SpatialData, or does not say in micrometres where the
// image goes. A note says why for a SpatialData store; a store that is not
// one, which is a plain OME-Zarr folder with an `images` group, needs none.
// An image the viewer cannot draw is refused.
async function readPlacement(
  element: { readonly storeUrl: string; readonly name: string },
  options: AttachedImageOptions,
): Promise<SpatialDataImagePlacement | null> {
  const path = `images/${element.name}`
  const own = (reason: string): null => {
    options.onProgress?.(
      `Attached image ${path} is placed by its own scale and units, not its store's transformation: ${reason}`,
    )
    return null
  }

  try {
    const { store, zarrFormat } = await openSpatialDataStore(
      element.storeUrl,
      options.fetcher === undefined ? {} : { fetcher: options.fetcher },
    )

    if (!isSpatialDataRootMetadata(await readGroupAttrs(store, zarrFormat, ''))) {
      return null
    }

    const catalog = await readSpatialDataCatalog(store, zarrFormat)
    const image = catalog.elements.find(
      (candidate) => candidate.kind === 'images' && candidate.path === path,
    )

    if (image === undefined) {
      return own('the store has no such image element')
    }

    // The coordinate system the SpatialData reader shows first.
    const view = selectSpatialDataView(catalog, { image: element.name })
    const transform = image.transforms.find(
      (candidate) => candidate.coordinateSystem === view.coordinateSystem,
    )

    if (transform === undefined) {
      return own(
        `it has no transformation into coordinate system ${view.coordinateSystem}`,
      )
    }

    // Only the units the store declares turn the coordinate system's units
    // into micrometres.
    const units = declaredSpatialDataUnits(
      catalog.elements
        .filter((candidate) => candidate.kind !== 'tables')
        .map((candidate) => candidate.attrs),
      view.coordinateSystem,
    )

    if (units === null) {
      return own(`coordinate system ${view.coordinateSystem} declares no length unit`)
    }

    const placed = view.images.find((candidate) => candidate.element.path === path)

    if (placed === undefined) {
      // As for the SpatialData reader, which leaves out an image whose
      // transformation cannot be undone.
      throw new AttachedImagePlacementError(
        `The attached image ${path} is placed into coordinate system ${view.coordinateSystem} by a transformation that flattens it to a line or a point, so it cannot be drawn.`,
      )
    }

    return {
      store,
      path,
      affine: placed.affine,
      coordinateSystem: view.coordinateSystem,
      micrometersPerUnit: units.micrometersPerUnit,
      unitsDetail: units.detail,
    }
  } catch (error) {
    if (error instanceof SpatialDataConsolidatedMetadataError) {
      return null
    }

    // A cancelled load and an image that cannot be placed reach the caller.
    // A store that cannot be read is no reason to leave the image out: it
    // opens on its own, with a note.
    if (
      error instanceof AttachedImagePlacementError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }

    return own(error instanceof Error ? error.message : String(error))
  }
}

function formatFactor(value: number): string {
  return value.toLocaleString(undefined, { maximumSignificantDigits: 4 })
}
