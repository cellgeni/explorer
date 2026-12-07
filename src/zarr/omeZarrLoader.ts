import * as zarr from 'zarrita'
import {
  imagePixels,
  micrometers,
  tilesForBboxOnAxes,
  type BBox,
  type ImageFramePlacement,
  type ImagePixels,
  type TileIndex,
  type UnitsDescriptor,
} from '../data/coords'
import {
  DEFAULT_CHANNEL_COLORS,
  type ImagePyramidChannelInfo,
  type ImagePyramidChunkGrid,
  type ImagePyramidChunkRead,
  type ImagePyramidLoader,
  type ImagePyramidPixelArray,
  type ImagePyramidImageChoices,
  type ImagePyramidPlane,
  type ImagePyramidPositionNoun,
  type ImagePyramidPositions,
  type ImagePyramidTilePixels,
  type ImagePyramidTimeSeries,
  type ImagePyramidVolume,
  type ImagePyramidVolumeLevel,
  type ImagePyramidZStack,
} from '../data/imagePyramid'
import type { TileSamples, TileSampling } from '../data/tileSamples'
import { tileSamplesRaster, type TileRaster } from '../data/tileRaster'
import { micrometersPerLengthUnit } from '../data/lengthUnits'
import { timeUnitSymbol } from '../data/timeUnits'
import type { Array as ZarrArray, DataType } from 'zarrita'
import {
  consolidatedZarrStore,
  createZarrFetchStore,
  readConsolidatedZarrMetadata,
  ZarrChunkUnavailableError,
  zarrArrayMetadata,
  zarrChunkKey,
} from './zarrStores'
import type { ZarrChunkSource, ZarrChunkWindow } from '../workers/zarrDecodeMessages'
import { sharedZarrDecodePool, type ZarrDecodePool } from '../workers/zarrDecodePool'
import { isIcechunkUrl } from './icechunkUrl'
import { isZarrZipUrl } from './zarrZipUrl'
import { openWholeShardReader } from './wholeShardReads'
import { slabPlanes, volumeSlabs, type VolumeSlab } from './volumeSlabs'
import { checkedPlaneStride } from '../data/stackVolume'
import { isSupportedPixelArray, newPixelArray } from './omeZarrPixels'
import { throwIfAborted } from '../utils/abort'
import { defaultPersistentByteRangeCache } from '../data/persistentByteRangeCache'

const DEFAULT_TILE_SIZE = 256
// Chunks larger than this are served as several virtual tiles, so a 4096²
// chunk does not become a 64 MB bitmap. The decoded chunk is cached and shared
// by its tiles and by per-channel loaders.
const MAX_VIRTUAL_TILE_SIZE = 512
const DECODED_CHUNK_CACHE_MAX_BYTES = 256 * 1024 * 1024
const MAX_SOURCE_PIXEL_SCREEN_SIZE = 1.5
// Slabs of a volume read at once: enough to keep a browser's six connections
// to an HTTP/1.1 host busy when each slab is one request, few enough to keep
// decoded slabs small. Eight read a 1,937-plane sharded level from EBI in
// 2.3 s, four in 3.2 s.
const VOLUME_SLAB_CONCURRENCY = 8
// Planes a root loader keeps its derived loaders for, so a plane asked for
// again (by the shown image, a prefetch, or the replay of a played time point)
// gets the same loader, and its tile requests are not restarted.
const CACHED_PLANE_LOADERS = 16
const RGB_CHANNELS: readonly {
  readonly name: string
  readonly color: readonly [number, number, number]
}[] = [
  { name: 'Red', color: [255, 0, 0] },
  { name: 'Green', color: [0, 255, 0] },
  { name: 'Blue', color: [0, 0, 255] },
]

interface OpenOmeZarrImageOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  // Places level-0 pixels into an external coordinate system (for example a
  // SpatialData coordinate system). Replaces the multiscale-level
  // coordinateTransformations and axis units; per-level dataset scales still
  // apply.
  readonly planarTransform?: OmeZarrPlanarTransform
  // Opens the image group from an existing Zarr location (for example a
  // SpatialData store with consolidated metadata) instead of fetching `url`.
  readonly location?: zarr.Location<zarr.Readable>
  // Decodes tiles in workers; null decodes on the main thread. Defaults to the
  // shared pool when workers are available.
  readonly decodePool?: ZarrDecodePool | null
  // With `location`: the URL that names the image's channels and planes, and
  // keys its caches, in place of the opened URL without its selection. A
  // reader that presents another format as OME-Zarr (BigDataViewer) keeps its
  // own selection in it.
  readonly sourceUrl?: string
  // An axis of views shown one at a time, such as BigDataViewer's tiles and
  // angles, chosen with `p` as an ND2's stage positions are. OME-Zarr itself
  // has no such axis.
  readonly positionAxis?: {
    readonly name: string
    readonly names?: readonly (string | undefined)[]
    readonly noun?: ImagePyramidPositionNoun
  }
  // Other images of the file, shown in place of this one.
  readonly imageChoices?: ImagePyramidImageChoices
}

export interface OmeZarrPlanarTransform {
  readonly scaleX: number
  readonly scaleY: number
  readonly translateX: number
  readonly translateY: number
  // Flips or swaps the scaled frame's axes in the coordinate system (see
  // ImageFramePlacement); the translation is then the placement's.
  readonly placement?: ImageFramePlacement
}

interface OmeZarrImageSelection {
  readonly sourceUrl: string
  readonly channelIndex?: number
  readonly zIndex?: number
  readonly tIndex?: number
  readonly pIndex?: number
}

interface OmeZarrAxis {
  readonly name: string
  readonly type?: string
  readonly unit?: string
}

interface OmeZarrDatasetMetadata {
  readonly path: string
  readonly coordinateTransformations?: readonly unknown[]
}

interface OmeZarrMultiscaleMetadata {
  readonly axes?: readonly unknown[]
  readonly coordinateTransformations?: readonly unknown[]
  readonly datasets: readonly OmeZarrDatasetMetadata[]
}

interface OmeZarrOmeroChannel {
  readonly label?: string
  readonly color?: unknown
  readonly window?: {
    readonly start?: unknown
    readonly end?: unknown
    readonly min?: unknown
    readonly max?: unknown
  }
}

interface OmeZarrLevelMeta {
  readonly path: string
  readonly array: ZarrArray<DataType, zarr.Readable>
  readonly width: ImagePixels
  readonly height: ImagePixels
  readonly chunkWidth: number
  readonly chunkHeight: number
  readonly tileWidth: ImagePixels
  readonly tileHeight: ImagePixels
  readonly xMicrometersPerPixel: number
  readonly yMicrometersPerPixel: number
  // Plane spacing in the units of xMicrometersPerPixel, when known.
  readonly zVoxelSize?: number
}

interface OmeZarrLoaderOptions {
  readonly url: string
  readonly sourceUrl: string
  readonly levels: readonly OmeZarrLevelMeta[]
  readonly axes: readonly OmeZarrAxis[]
  readonly xAxis: number
  readonly yAxis: number
  readonly zAxis?: number
  readonly tAxis?: number
  readonly pAxis?: number
  readonly channelAxis?: number
  readonly selectedChannelIndex?: number
  // Index read on each axis other than x, y and channel, at level 0.
  readonly planeIndices: readonly number[]
  readonly channels: readonly ImagePyramidChannelInfo[]
  readonly zStack?: ImagePyramidZStack
  readonly timeSeries?: ImagePyramidTimeSeries
  readonly positions?: ImagePyramidPositions
  readonly imageChoices?: ImagePyramidImageChoices
  readonly units: UnitsDescriptor
  readonly origin?: { readonly x: number; readonly y: number }
  readonly placement?: ImageFramePlacement
  readonly decodePool?: ZarrDecodePool | null
}

export async function openOmeZarrImage(
  url: string,
  signal?: AbortSignal,
): Promise<OmeZarrImagePyramidLoader> {
  return openOmeZarrImageWithOptions(url, signal === undefined ? {} : { signal })
}

export async function openOmeZarrImageWithOptions(
  url: string,
  options: OpenOmeZarrImageOptions = {},
): Promise<OmeZarrImagePyramidLoader> {
  const parsedSelection = parseOmeZarrImageSelection(url)
  const selection =
    options.sourceUrl === undefined
      ? parsedSelection
      : { ...parsedSelection, sourceUrl: options.sourceUrl }
  const sourceUrl = options.sourceUrl ?? omeZarrImageRootUrl(parsedSelection.sourceUrl)
  const location = options.location ?? (await openImageStore(sourceUrl, options))
  const rootGroup = await zarr.open(location, {
    kind: 'group',
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  const group = await bioformats2rawImageGroup(rootGroup, options.signal)
  const declaredMultiscale = firstOmeZarrMultiscale(group.attrs)
  const planarTransform = options.planarTransform
  const multiscale: OmeZarrMultiscaleMetadata =
    planarTransform === undefined
      ? declaredMultiscale
      : {
          ...(declaredMultiscale.axes === undefined
            ? {}
            : { axes: declaredMultiscale.axes }),
          datasets: declaredMultiscale.datasets,
        }
  const firstDataset = multiscale.datasets[0]

  if (firstDataset === undefined) {
    throw new Error('OME-Zarr image does not declare any multiscale datasets.')
  }

  const firstArray = await zarr.open(group.resolve(firstDataset.path), {
    kind: 'array',
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  assertSupportedImageDataType(firstArray.dtype)
  const axes = normalizeAxes(multiscale.axes, firstArray)
  const xAxis = findRequiredAxis(axes, 'x')
  const yAxis = findRequiredAxis(axes, 'y')
  const channelAxis = findOptionalChannelAxis(axes)
  const zAxis = findOptionalZAxis(axes)
  const tAxis = findOptionalTAxis(axes)
  const positionAxisName = options.positionAxis?.name
  const pAxisIndex =
    positionAxisName === undefined
      ? -1
      : axes.findIndex((axis) => axis.name === positionAxisName)
  const pAxis = pAxisIndex >= 0 ? pAxisIndex : undefined
  const declaredLevels = await Promise.all(
    multiscale.datasets.map(async (dataset) => {
      const array =
        dataset === firstDataset
          ? firstArray
          : await zarr.open(group.resolve(dataset.path), {
              kind: 'array',
              ...(options.signal === undefined ? {} : { signal: options.signal }),
            })

      return levelMetaFromArray({
        array,
        axes,
        dataset,
        multiscale,
        path: dataset.path,
        xAxis,
        yAxis,
        ...(zAxis === undefined ? {} : { zAxis }),
        ...(planarTransform === undefined
          ? {}
          : {
              planarScale: { x: planarTransform.scaleX, y: planarTransform.scaleY },
            }),
      })
    }),
  )
  const levels = withImpliedLevelScales(declaredLevels, multiscale.datasets, zAxis)
  const baseLevel = levels[0]

  if (baseLevel === undefined) {
    throw new Error('OME-Zarr image did not load any multiscale levels.')
  }

  const units: UnitsDescriptor = {
    dataUnit: 'micrometer',
    imageUnit: 'pixel',
    micrometersPerPixel: micrometers(baseLevel.xMicrometersPerPixel),
    ...(baseLevel.yMicrometersPerPixel === baseLevel.xMicrometersPerPixel
      ? {}
      : { yMicrometersPerPixel: micrometers(baseLevel.yMicrometersPerPixel) }),
    origin: 'top-left',
    imageYAxis: 'down',
  }
  const planeIndices = initialPlaneIndices({
    axes,
    shape: firstArray.shape,
    attrs: group.attrs,
    zAxis,
    tAxis,
    pAxis,
    ...(selection.zIndex === undefined ? {} : { selectedZIndex: selection.zIndex }),
    ...(selection.tIndex === undefined ? {} : { selectedTIndex: selection.tIndex }),
    ...(selection.pIndex === undefined ? {} : { selectedPIndex: selection.pIndex }),
  })
  const sizeZ = zAxis === undefined ? 1 : (firstArray.shape[zAxis] ?? 1)
  const sizeT = tAxis === undefined ? 1 : (firstArray.shape[tAxis] ?? 1)
  const sizeP = pAxis === undefined ? 1 : (firstArray.shape[pAxis] ?? 1)
  const channels = buildOmeZarrChannels({
    array: firstArray,
    attrs: group.attrs,
    channelAxis,
    // Channel loaders read the plane this URL selects.
    sourceUrl: omeZarrSelectionUrl(selection.sourceUrl, selection),
    ...(sizeZ > 1 ? { sizeZ } : {}),
  })
  const micrometersPerPlane =
    zAxis === undefined
      ? undefined
      : micrometersPerPlaneForAxis({
          axis: zAxis,
          axes,
          dataset: firstDataset,
          multiscale,
        })
  const zStack: ImagePyramidZStack | undefined =
    zAxis === undefined || sizeZ <= 1 || channels.length === 0
      ? undefined
      : {
          sizeZ,
          ...(micrometersPerPlane === undefined ? {} : { micrometersPerPlane }),
          defaultZPlane: planeIndices[zAxis] ?? 0,
        }
  const timeStep =
    tAxis === undefined
      ? undefined
      : timeStepForAxis({ axis: tAxis, axes, dataset: firstDataset, multiscale })
  const timeSeries: ImagePyramidTimeSeries | undefined =
    tAxis === undefined || sizeT <= 1 || channels.length === 0
      ? undefined
      : {
          sizeT,
          defaultTimePoint: planeIndices[tAxis] ?? 0,
          ...(timeStep === undefined ? {} : { timeStep }),
        }
  const positionNames = options.positionAxis?.names
  const positions: ImagePyramidPositions | undefined =
    pAxis === undefined || sizeP <= 1 || channels.length === 0
      ? undefined
      : {
          sizeP,
          defaultPosition: planeIndices[pAxis] ?? 0,
          ...(positionNames?.some((name) => name !== undefined) === true
            ? { names: positionNames }
            : {}),
          ...(options.positionAxis?.noun === undefined
            ? {}
            : { noun: options.positionAxis.noun }),
        }

  return new OmeZarrImagePyramidLoader({
    url,
    sourceUrl,
    levels,
    axes,
    xAxis,
    yAxis,
    ...(zStack === undefined || zAxis === undefined ? {} : { zAxis }),
    ...(timeSeries === undefined || tAxis === undefined ? {} : { tAxis }),
    ...(positions === undefined || pAxis === undefined ? {} : { pAxis }),
    ...(channelAxis === undefined ? {} : { channelAxis }),
    ...(selection.channelIndex === undefined
      ? {}
      : { selectedChannelIndex: selection.channelIndex }),
    planeIndices,
    channels,
    ...(zStack === undefined ? {} : { zStack }),
    ...(timeSeries === undefined ? {} : { timeSeries }),
    ...(positions === undefined ? {} : { positions }),
    ...(options.imageChoices === undefined ? {} : { imageChoices: options.imageChoices }),
    units,
    ...(planarTransform === undefined
      ? {}
      : planarTransform.placement === undefined
        ? { origin: { x: planarTransform.translateX, y: planarTransform.translateY } }
        : { placement: planarTransform.placement }),
    decodePool:
      options.decodePool === undefined ? sharedZarrDecodePool() : options.decodePool,
  })
}

// Uses consolidated metadata when the image root has it, so opening each
// pyramid level needs no per-array metadata requests. An Icechunk repository's
// snapshot holds every node's metadata. A zipped store is read from the zip's
// directory, so it never requests files the zip lacks.
async function openImageStore(
  url: string,
  options: Pick<OpenOmeZarrImageOptions, 'fetcher' | 'signal'>,
): Promise<zarr.AsyncReadable> {
  if (isIcechunkUrl(url)) {
    const { openIcechunkRepository } = await import('./icechunkStore')
    const repository = await openIcechunkRepository(url, options)
    return consolidatedZarrStore(repository.store, repository.metadata)
  }

  const fetcherOption = options.fetcher === undefined ? {} : { fetcher: options.fetcher }
  const base = isZarrZipUrl(url)
    ? await openZippedImageStore(url, fetcherOption)
    : createZarrFetchStore(url, {
        ...fetcherOption,
        rangeCache: defaultPersistentByteRangeCache(),
      })
  const consolidated = await readConsolidatedZarrMetadata(
    base,
    options.signal === undefined ? {} : { signal: options.signal },
  )

  return consolidated === null
    ? base
    : consolidatedZarrStore(base, consolidated.knownMetadata)
}

async function openZippedImageStore(
  url: string,
  options: { readonly fetcher?: typeof fetch },
): Promise<zarr.AsyncReadable> {
  const { openZippedZarrStore } = await import('./zarrZipStore')
  return (await openZippedZarrStore(url, options)).store
}

// The multiscale group of an OME-Zarr store, the first series of a
// bioformats2raw store, for readers other than the image loader such as label
// tracing. `path` is the group's path in `store`, '' at its root.
// With `store`, from that store (a picked folder) in place of `url`'s.
export async function openOmeZarrMultiscaleGroup(
  url: string,
  options: Pick<OpenOmeZarrImageOptions, 'fetcher' | 'signal'> & {
    readonly store?: zarr.AsyncReadable
  } = {},
): Promise<{
  readonly store: zarr.AsyncReadable
  readonly path: string
  readonly attrs: Readonly<Record<string, unknown>>
}> {
  const store = options.store ?? (await openImageStore(omeZarrImageRootUrl(url), options))
  const rootGroup = await zarr.open(zarr.root(store), {
    kind: 'group',
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  const group = await bioformats2rawImageGroup(rootGroup, options.signal)
  firstOmeZarrMultiscale(group.attrs)

  return { store, path: group.path.replace(/^\/+|\/+$/g, ''), attrs: group.attrs }
}

export function omeZarrImageRootUrl(url: string): string {
  const parsedUrl = new URL(url)

  parsedUrl.hash = ''

  if (/\/zarr\.json$/i.test(parsedUrl.pathname)) {
    parsedUrl.pathname = parsedUrl.pathname.slice(0, -'/zarr.json'.length)
  } else if (/\/\.zattrs$/i.test(parsedUrl.pathname)) {
    parsedUrl.pathname = parsedUrl.pathname.slice(0, -'/.zattrs'.length)
  }

  parsedUrl.pathname = parsedUrl.pathname.replace(/\/+$/, '')
  return parsedUrl.toString()
}

export function omeZarrChannelSelectionUrl(url: string, channelIndex: number): string {
  return withHashParameter(url, 'c', channelIndex)
}

// The image read at index `zIndex` of its z axis.
export function omeZarrPlaneSelectionUrl(url: string, zIndex: number): string {
  return withHashParameter(url, 'z', zIndex)
}

// The image read at the z plane and time point a selection names; an index
// left out is the image's own.
function omeZarrSelectionUrl(
  url: string,
  selection: {
    readonly zIndex?: number | undefined
    readonly tIndex?: number | undefined
    readonly pIndex?: number | undefined
  },
): string {
  const withPosition =
    selection.pIndex === undefined ? url : withHashParameter(url, 'p', selection.pIndex)
  const withTime =
    selection.tIndex === undefined
      ? withPosition
      : withHashParameter(withPosition, 't', selection.tIndex)

  return selection.zIndex === undefined
    ? withTime
    : withHashParameter(withTime, 'z', selection.zIndex)
}

function withHashParameter(url: string, name: string, value: number): string {
  const parsedUrl = new URL(url)
  const params = new URLSearchParams(
    parsedUrl.hash.startsWith('#') ? parsedUrl.hash.slice(1) : parsedUrl.hash,
  )

  params.set(name, value.toString())
  parsedUrl.hash = params.toString()
  return parsedUrl.toString()
}

export class OmeZarrImagePyramidLoader implements ImagePyramidLoader {
  readonly url: string
  readonly units: UnitsDescriptor
  readonly tileWidth: ImagePixels
  readonly tileHeight: ImagePixels
  readonly numLevels: number
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly channels: readonly ImagePyramidChannelInfo[]
  readonly zStack?: ImagePyramidZStack
  readonly timeSeries?: ImagePyramidTimeSeries
  readonly positions?: ImagePyramidPositions
  readonly imageChoices?: ImagePyramidImageChoices
  readonly placement?: ImageFramePlacement
  // A z-stack's volume can be read at every so many planes (volumeLevels).
  readonly volumePlaneStrides = true
  private readonly options: OmeZarrLoaderOptions
  // The loader `atPlane` derives planes from: this one, unless it was derived.
  private readonly root: OmeZarrImagePyramidLoader
  // On the root: loaders derived for other planes, by plane, most recent last.
  private readonly planeLoaders = new Map<string, OmeZarrImagePyramidLoader>()
  private readonly levels: readonly OmeZarrLevelMeta[]
  private readonly axes: readonly OmeZarrAxis[]
  private readonly xAxis: number
  private readonly yAxis: number
  private readonly zAxis: number | undefined
  private readonly tAxis: number | undefined
  private readonly pAxis: number | undefined
  private readonly channelAxis: number | undefined
  private readonly selectedChannelIndex: number | undefined
  private readonly planeIndices: readonly number[]
  private readonly originX: number
  private readonly originY: number
  private readonly sourceKey: string
  private readonly decodePool: ZarrDecodePool | null

  constructor(options: OmeZarrLoaderOptions, root?: OmeZarrImagePyramidLoader) {
    const firstLevel = options.levels[0]

    if (firstLevel === undefined) {
      throw new Error('OME-Zarr image requires at least one pyramid level.')
    }

    this.options = options
    this.root = root ?? this
    this.url = options.url
    this.levels = options.levels
    this.axes = options.axes
    this.xAxis = options.xAxis
    this.yAxis = options.yAxis
    this.zAxis = options.zAxis
    this.tAxis = options.tAxis
    this.pAxis = options.pAxis
    this.channelAxis = options.channelAxis
    this.selectedChannelIndex = options.selectedChannelIndex
    this.planeIndices = options.planeIndices
    this.channels = options.channels

    if (options.zStack !== undefined) {
      this.zStack = options.zStack
    }

    if (options.timeSeries !== undefined) {
      this.timeSeries = options.timeSeries
    }

    if (options.positions !== undefined) {
      this.positions = options.positions
    }

    if (options.imageChoices !== undefined) {
      this.imageChoices = options.imageChoices
    }

    if (options.placement !== undefined) {
      this.placement = options.placement
    }

    this.units = options.units
    this.tileWidth = firstLevel.tileWidth
    this.tileHeight = firstLevel.tileHeight
    this.numLevels = options.levels.length
    this.imageWidth = firstLevel.width
    this.imageHeight = firstLevel.height
    this.originX = options.origin?.x ?? 0
    this.originY = options.origin?.y ?? 0
    this.sourceKey = options.sourceUrl
    this.decodePool = options.decodePool ?? null
  }

  // Planes are derived from the loader that was opened, so its own plane maps
  // back to it, and to its URL and caches.
  atPlane(plane: ImagePyramidPlane): OmeZarrImagePyramidLoader {
    const root = this.root

    if (root !== this) {
      const z = plane.z ?? this.planeIndexOn(this.zAxis)
      const t = plane.t ?? this.planeIndexOn(this.tAxis)
      const p = plane.p ?? this.planeIndexOn(this.pAxis)

      return root.atPlane({
        ...(z === undefined ? {} : { z }),
        ...(t === undefined ? {} : { t }),
        ...(p === undefined ? {} : { p }),
      })
    }

    const shape = this.levelMetaFor(0).array.shape
    const planeIndices = [...this.planeIndices]
    const select = (axis: number | undefined, index: number | undefined) => {
      if (axis !== undefined && index !== undefined && Number.isFinite(index)) {
        planeIndices[axis] = Math.min(
          Math.max(0, Math.round(index)),
          Math.max(0, (shape[axis] ?? 1) - 1),
        )
      }
    }

    select(this.zAxis, plane.z)
    select(this.tAxis, plane.t)
    select(this.pAxis, plane.p)

    if (planeIndices.every((index, axis) => index === this.planeIndices[axis])) {
      return this
    }

    const z = this.zAxis === undefined ? undefined : planeIndices[this.zAxis]
    const t = this.tAxis === undefined ? undefined : planeIndices[this.tAxis]
    const p = this.pAxis === undefined ? undefined : planeIndices[this.pAxis]
    const key = planeIndices.join(',')
    const known = this.planeLoaders.get(key)

    if (known !== undefined) {
      this.planeLoaders.delete(key)
      this.planeLoaders.set(key, known)
      return known
    }

    const { zStack, timeSeries, positions } = this.options
    const loader = new OmeZarrImagePyramidLoader(
      {
        ...this.options,
        url: omeZarrSelectionUrl(this.url, { zIndex: z, tIndex: t, pIndex: p }),
        planeIndices,
        ...(zStack === undefined || z === undefined
          ? {}
          : { zStack: { ...zStack, defaultZPlane: z } }),
        ...(timeSeries === undefined || t === undefined
          ? {}
          : { timeSeries: { ...timeSeries, defaultTimePoint: t } }),
        ...(positions === undefined || p === undefined
          ? {}
          : { positions: { ...positions, defaultPosition: p } }),
      },
      root,
    )

    this.planeLoaders.set(key, loader)

    for (const oldest of this.planeLoaders.keys()) {
      if (this.planeLoaders.size <= CACHED_PLANE_LOADERS) {
        break
      }

      this.planeLoaders.delete(oldest)
    }

    return loader
  }

  private planeIndexOn(axis: number | undefined): number | undefined {
    return axis === undefined ? undefined : this.planeIndices[axis]
  }

  bestLevel(deckScale: number): number {
    for (let level = this.numLevels - 1; level >= 0; level -= 1) {
      const meta = this.levelMetaFor(level)
      const sourcePixelScreenSize = meta.xMicrometersPerPixel * deckScale

      if (sourcePixelScreenSize <= MAX_SOURCE_PIXEL_SCREEN_SIZE) {
        return level
      }
    }

    return 0
  }

  tilesForBbox(level: number, bbox: BBox): readonly TileIndex[] {
    const meta = this.levelMetaFor(level)
    // The image extent is the one tileBounds clips tiles to.
    const baseLevel = this.levelMetaFor(0)

    return tilesForBboxOnAxes(
      bbox,
      {
        origin: this.originX,
        imageExtent: baseLevel.width * baseLevel.xMicrometersPerPixel,
        micrometersPerPixel: meta.xMicrometersPerPixel,
        tileSize: meta.tileWidth,
        tileCount: Math.ceil(meta.width / meta.tileWidth),
      },
      {
        origin: this.originY,
        imageExtent: baseLevel.height * baseLevel.yMicrometersPerPixel,
        micrometersPerPixel: meta.yMicrometersPerPixel,
        tileSize: meta.tileHeight,
        tileCount: Math.ceil(meta.height / meta.tileHeight),
      },
    )
  }

  tilesForLevel(level: number): readonly TileIndex[] {
    const meta = this.levelMetaFor(level)
    const tiles: TileIndex[] = []
    const nCols = Math.ceil(meta.width / meta.tileWidth)
    const nRows = Math.ceil(meta.height / meta.tileHeight)

    for (let row = 0; row < nRows; row += 1) {
      for (let col = 0; col < nCols; col += 1) {
        tiles.push({ col, row })
      }
    }

    return tiles
  }

  tileBounds(level: number, col: number, row: number): BBox {
    const meta = this.levelMetaFor(level)
    const left = col * meta.tileWidth * meta.xMicrometersPerPixel
    const right = (col + 1) * meta.tileWidth * meta.xMicrometersPerPixel
    const top = row * meta.tileHeight * meta.yMicrometersPerPixel
    const bottom = (row + 1) * meta.tileHeight * meta.yMicrometersPerPixel
    const baseLevel = this.levelMetaFor(0)
    const imageWidthMicrometers = baseLevel.width * baseLevel.xMicrometersPerPixel
    const imageHeightMicrometers = baseLevel.height * baseLevel.yMicrometersPerPixel

    return {
      minX: micrometers(this.originX + Math.max(0, left)),
      maxX: micrometers(this.originX + Math.min(imageWidthMicrometers, right)),
      minY: micrometers(this.originY + Math.max(0, top)),
      maxY: micrometers(this.originY + Math.min(imageHeightMicrometers, bottom)),
    }
  }

  tileSourceSize(
    level: number,
    col: number,
    row: number,
  ): {
    readonly width: ImagePixels
    readonly height: ImagePixels
  } {
    const meta = this.levelMetaFor(level)
    const width = imagePixels(
      Math.max(1, Math.min(meta.tileWidth, meta.width - col * meta.tileWidth)),
    )
    const height = imagePixels(
      Math.max(1, Math.min(meta.tileHeight, meta.height - row * meta.tileHeight)),
    )

    return { width, height }
  }

  async loadTilePixels(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<ImagePyramidTilePixels> {
    const meta = this.levelMetaFor(level)
    const selection = this.tileSelection(meta, col, row)
    const fromChunk = await this.loadTilePixelsFromChunk(meta, selection, signal)

    if (fromChunk !== null) {
      return fromChunk
    }

    const chunk = await getSelection(meta.array, selection.projection, signal)

    if (typeof chunk === 'number' || typeof chunk === 'bigint') {
      throw new Error('OME-Zarr tile selection unexpectedly returned a scalar.')
    }

    return copyTilePixels({
      chunk,
      height: selection.height,
      outputAxes: selection.outputAxes,
      width: selection.width,
    })
  }

  // Empty unless the image is a z-stack. Each level takes every plane, or
  // every `planeStride`th from the first. A level with fewer planes than the
  // first (z reduced too) takes as many fewer of its own, so that the levels
  // of a stride take about the same planes of the stack.
  volumeLevels(planeStride = 1): readonly ImagePyramidVolumeLevel[] {
    const zAxis = this.zAxis

    if (zAxis === undefined) {
      return []
    }

    const stride = checkedPlaneStride(planeStride)
    const baseDepth = this.levelMetaFor(0).array.shape[zAxis] ?? 1

    return this.levels.map((meta, level) => {
      const depth = meta.array.shape[zAxis] ?? 1
      const levelStride = levelPlaneStride(stride, depth, baseDepth)

      return {
        level,
        width: meta.width,
        height: meta.height,
        depth: Math.ceil(depth / levelStride),
        voxelSize: {
          x: meta.xMicrometersPerPixel,
          y: meta.yMicrometersPerPixel,
          ...(meta.zVoxelSize === undefined ? {} : { z: meta.zVoxelSize * levelStride }),
        },
        ...(levelStride === 1 ? {} : { planeStride: levelStride }),
      }
    })
  }

  // Reads every plane of the level, or every `planeStride`th (volumeLevels),
  // in slabs one chunk deep, so each chunk is decoded once, several slabs at
  // a time; a chunk with no plane to read is not read. A sharded level whose
  // slabs take whole shards is read a shard deep, one request per shard,
  // unless the stride leaves so much of a shard unread that its chunks are
  // quicker to read one by one (volumeSlabs).
  async loadVolume(
    level: number,
    signal?: AbortSignal,
    onProgress?: (planesRead: number) => void,
    planeStride = 1,
  ): Promise<ImagePyramidVolume> {
    const zAxis = this.zAxis

    if (zAxis === undefined) {
      throw new Error('This OME-Zarr image has no z axis to show in 3D.')
    }

    const volumeLevel = this.volumeLevels(planeStride).find(
      (candidate) => candidate.level === level,
    )

    if (volumeLevel === undefined) {
      throw new Error(
        `The OME-Zarr image has no level ${level.toString()} to show in 3D.`,
      )
    }

    const meta = this.levelMetaFor(level)
    const { width, height, depth } = volumeLevel
    const stride = volumeLevel.planeStride ?? 1
    const stackDepth = meta.array.shape[zAxis] ?? 1
    const projectionFor = (slab: VolumeSlab) =>
      this.axes.map((_axis, axis) =>
        axis === zAxis
          ? zarr.slice(slab.start, slab.stop, slab.step)
          : axis === this.xAxis || axis === this.yAxis
            ? zarr.slice(null)
            : axis === this.channelAxis
              ? (this.selectedChannelIndex ?? 0)
              : this.planeIndexAt(meta, axis),
      )
    const shardReader = await openWholeShardReader(meta.array)
    throwIfAborted(signal)
    const shardDepth = shardReader?.shardShape[zAxis] ?? 0
    const wholeShards =
      shardReader !== null &&
      shardDepth > 0 &&
      shardReader.covers(
        projectionFor({ start: 0, stop: Math.min(stackDepth, shardDepth), step: 1 }),
      )
        ? shardReader
        : null
    const chunkSize = (axis: number) => Math.max(1, meta.array.chunks[axis] ?? 1)
    // A shard's extent along an axis, cut to the array.
    const shardSize = (axis: number) =>
      Math.min(wholeShards?.shardShape[axis] ?? 1, meta.array.shape[axis] ?? 1)
    const slabs = volumeSlabs({
      depth: stackDepth,
      planeStride: stride,
      chunkDepth: chunkSize(zAxis),
      ...(wholeShards === null
        ? {}
        : {
            shards: {
              depth: shardDepth,
              planeBytes:
                shardSize(this.xAxis) *
                shardSize(this.yAxis) *
                dataTypeBytes(meta.array.dtype),
              planeChunks:
                Math.ceil(shardSize(this.xAxis) / chunkSize(this.xAxis)) *
                Math.ceil(shardSize(this.yAxis) / chunkSize(this.yAxis)),
            },
          }),
    })
    let data: ImagePyramidPixelArray | null = null
    let planesRead = 0
    // Once a slab fails the volume cannot be shown, so no more are started,
    // and those still being read are dropped.
    let failed = false

    const readSlab = async (slabToRead: VolumeSlab): Promise<void> => {
      const projection = projectionFor(slabToRead)
      const slab =
        wholeShards?.covers(projection) === true
          ? await wholeShards.get(projection, signal)
          : await getSelection(meta.array, projection, signal)
      throwIfAborted(signal)

      if (failed) {
        return
      }

      if (typeof slab === 'number' || typeof slab === 'bigint') {
        throw new Error('OME-Zarr volume selection unexpectedly returned a scalar.')
      }

      if (!isSupportedPixelArray(slab.data)) {
        throw new Error('Unsupported OME-Zarr image dtype for the 3D view.')
      }

      data ??= newPixelArray(slab.data, width * height * depth)
      planesRead += copySlabPixels({
        slab: { data: slab.data, stride: slab.stride },
        outputAxes: projection.flatMap((index, axis) =>
          typeof index === 'number' ? [] : [axis],
        ),
        axes: { x: this.xAxis, y: this.yAxis, z: zAxis },
        target: data,
        width,
        height,
        planes: slabToRead,
        planeStride: stride,
      })
      onProgress?.(planesRead)
    }

    let next = 0
    await Promise.all(
      Array.from(
        { length: Math.min(VOLUME_SLAB_CONCURRENCY, slabs.length) },
        async () => {
          while (!failed && next < slabs.length) {
            const slab = slabs[next]
            next += 1

            if (slab === undefined) {
              continue
            }

            try {
              await readSlab(slab)
            } catch (error) {
              failed = true
              throw error
            }
          }
        },
      ),
    )

    if (data === null) {
      throw new Error('OME-Zarr volume has no planes.')
    }

    return { data, width, height, depth }
  }

  // The tile's samples, read once for every window and colour it is drawn
  // in.
  async loadTile(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<TileRaster> {
    const fromWorker = await this.loadTileInWorker(level, col, row, signal)

    if (fromWorker !== null) {
      return fromWorker
    }

    const tile = await this.loadTilePixels(level, col, row, signal)
    return tileSamplesRaster(tile.pixels, tile.width, tile.height)
  }

  // Auto-contrast samples of a tile, taken in the worker that caches its
  // chunk. Returns null when workers are unavailable or cannot handle the
  // tile, so the caller samples decoded pixels on the main thread.
  async sampleTilePixels(
    level: number,
    col: number,
    row: number,
    sampling: TileSampling,
    signal?: AbortSignal,
  ): Promise<TileSamples | null> {
    const target = await this.workerChunkTarget(level, col, row)

    if (target === null) {
      return null
    }

    try {
      const tile = await target.pool.sampleTile({ ...target.request, sampling })
      throwIfAborted(signal)
      return tile
    } catch (error) {
      if (isFinalWorkerError(error)) {
        throw error
      }

      return null
    }
  }

  // A level's chunks, which Cell Query's image measurements read whole
  // (plan 26).
  chunkGrid(level: number): ImagePyramidChunkGrid {
    const meta = this.levelMetaFor(level)
    const elements = meta.array.chunks.reduce((product, size) => product * size, 1)

    return {
      chunkWidth: meta.chunkWidth,
      chunkHeight: meta.chunkHeight,
      chunkBytes: elements * dataTypeBytes(meta.array.dtype),
      micrometersPerPixel: meta.xMicrometersPerPixel,
      micrometersPerPixelY: meta.yMicrometersPerPixel,
    }
  }

  // The chunk at a column and row of the level's chunks, holding the loader's
  // channel and plane, as stored: a decode worker reads the rest.
  async readChunk(
    level: number,
    col: number,
    row: number,
    signal?: AbortSignal,
  ): Promise<ImagePyramidChunkRead> {
    const meta = this.levelMetaFor(level)
    const arrayMetadata = await zarrArrayMetadata(meta.array)

    if (arrayMetadata === null) {
      throw new Error("This image's chunks cannot be read one at a time (it is sharded).")
    }

    throwIfAborted(signal)
    const chunkShape = meta.array.chunks
    const coords: number[] = []
    const fixedAxes: { readonly axis: number; readonly index: number }[] = []

    for (let axis = 0; axis < this.axes.length; axis += 1) {
      if (axis === this.xAxis || axis === this.yAxis) {
        coords.push(axis === this.xAxis ? col : row)
        continue
      }

      const index =
        axis === this.channelAxis
          ? (this.selectedChannelIndex ?? 0)
          : this.planeIndexAt(meta, axis)
      const size = chunkShape[axis] ?? 1
      coords.push(Math.floor(index / size))
      fixedAxes.push({ axis, index: index % size })
    }

    const chunkKey = zarrChunkKey(arrayMetadata.metadata, coords)
    const arrayPath = meta.array.path === '/' ? '' : meta.array.path
    const bytes = await meta.array.store.get(
      `${arrayPath}/${chunkKey}` as `/${string}`,
      signal === undefined ? undefined : { signal },
    )
    throwIfAborted(signal)

    return {
      source: { ...arrayMetadata, chunkKey, coords },
      bytes,
      window: {
        xAxis: this.xAxis,
        yAxis: this.yAxis,
        x0: 0,
        y0: 0,
        width: Math.min(meta.chunkWidth, meta.width - col * meta.chunkWidth),
        height: Math.min(meta.chunkHeight, meta.height - row * meta.chunkHeight),
        fixedAxes,
      },
    }
  }

  // Reads a tile's samples in a worker that caches its chunk. Returns null
  // when workers are unavailable or cannot handle the tile, so the caller
  // decodes on the main thread.
  private async loadTileInWorker(
    level: number,
    col: number,
    row: number,
    signal: AbortSignal | undefined,
  ): Promise<TileRaster | null> {
    const target = await this.workerChunkTarget(level, col, row)

    if (target === null) {
      return null
    }

    try {
      const tile = await target.pool.readTile(target.request)
      throwIfAborted(signal)
      return tile
    } catch (error) {
      if (isFinalWorkerError(error)) {
        throw error
      }

      return null
    }
  }

  // The decode pool and the chunk a tile lies in, or null when there is no
  // pool or the tile straddles chunks.
  private async workerChunkTarget(
    level: number,
    col: number,
    row: number,
  ): Promise<{
    readonly pool: ZarrDecodePool
    readonly request: {
      readonly cacheKey: string
      readonly source: ZarrChunkSource
      readonly loadBytes: () => Promise<Uint8Array | undefined>
      readonly window: ZarrChunkWindow
    }
  } | null> {
    const pool = this.decodePool
    const meta = this.levelMetaFor(level)
    const selection = this.tileSelection(meta, col, row)
    const placement = this.chunkPlacement(meta, selection)

    if (pool === null || placement === null) {
      return null
    }

    const arrayMetadata = await zarrArrayMetadata(meta.array)

    if (arrayMetadata === null) {
      return null
    }

    const chunkKey = zarrChunkKey(arrayMetadata.metadata, placement.coords)
    const arrayPath = meta.array.path === '/' ? '' : meta.array.path

    return {
      pool,
      request: {
        cacheKey: placement.cacheKey,
        source: { ...arrayMetadata, chunkKey, coords: placement.coords },
        loadBytes: () =>
          Promise.resolve(
            meta.array.store.get(`${arrayPath}/${chunkKey}` as `/${string}`),
          ),
        window: {
          xAxis: this.xAxis,
          yAxis: this.yAxis,
          x0: placement.x0,
          y0: placement.y0,
          width: selection.width,
          height: selection.height,
          fixedAxes: placement.fixedAxes,
        },
      },
    }
  }

  // Chunk coordinates and in-chunk origin of a tile that lies inside one
  // chunk, or null for tiles that straddle chunks.
  private chunkPlacement(
    meta: OmeZarrLevelMeta,
    selection: ReturnType<OmeZarrImagePyramidLoader['tileSelection']>,
  ): {
    readonly coords: readonly number[]
    readonly cacheKey: string
    readonly x0: number
    readonly y0: number
    readonly fixedAxes: readonly { readonly axis: number; readonly index: number }[]
  } | null {
    const chunkCol = Math.floor(selection.xStart / meta.chunkWidth)
    const chunkRow = Math.floor(selection.yStart / meta.chunkHeight)

    if (
      Math.floor((selection.xStart + selection.width - 1) / meta.chunkWidth) !==
        chunkCol ||
      Math.floor((selection.yStart + selection.height - 1) / meta.chunkHeight) !==
        chunkRow
    ) {
      return null
    }

    const chunkShape = meta.array.chunks
    const coords = selection.projection.map((index, axis) =>
      axis === this.xAxis
        ? chunkCol
        : axis === this.yAxis
          ? chunkRow
          : Math.floor((index as number) / (chunkShape[axis] ?? 1)),
    )
    const fixedAxes = selection.projection.flatMap((index, axis) =>
      axis === this.xAxis || axis === this.yAxis
        ? []
        : [{ axis, index: (index as number) % (chunkShape[axis] ?? 1) }],
    )

    return {
      coords,
      cacheKey: `${this.sourceKey}\n${meta.path}\n${coords.join(',')}`,
      x0: selection.xStart - chunkCol * meta.chunkWidth,
      y0: selection.yStart - chunkRow * meta.chunkHeight,
      fixedAxes,
    }
  }

  // Copies a tile that lies inside one chunk from the shared decoded-chunk
  // cache. Returns null for tiles that straddle chunks.
  private async loadTilePixelsFromChunk(
    meta: OmeZarrLevelMeta,
    selection: ReturnType<OmeZarrImagePyramidLoader['tileSelection']>,
    signal: AbortSignal | undefined,
  ): Promise<ImagePyramidTilePixels | null> {
    const placement = this.chunkPlacement(meta, selection)

    if (placement === null) {
      return null
    }

    const chunkShape = meta.array.chunks
    const chunkCol = placement.coords[this.xAxis] ?? 0
    const chunkRow = placement.coords[this.yAxis] ?? 0
    const chunk = await decodedChunk(placement.cacheKey, meta.array, placement.coords)
    throwIfAborted(signal)

    const data = chunk.data

    if (!isSupportedPixelArray(data)) {
      throw new Error('Unsupported OME-Zarr image dtype for tile rendering.')
    }

    let offset = 0

    selection.projection.forEach((index, axis) => {
      if (axis !== this.xAxis && axis !== this.yAxis) {
        offset +=
          ((index as number) % (chunkShape[axis] ?? 1)) * (chunk.stride[axis] ?? 0)
      }
    })

    const xStride = chunk.stride[this.xAxis] ?? 1
    const yStride = chunk.stride[this.yAxis] ?? meta.chunkWidth
    const x0 = selection.xStart - chunkCol * meta.chunkWidth
    const y0 = selection.yStart - chunkRow * meta.chunkHeight
    const pixels = newPixelArray(data, selection.width * selection.height)

    for (let y = 0; y < selection.height; y += 1) {
      const sourceRow = offset + (y0 + y) * yStride + x0 * xStride
      const targetRow = y * selection.width

      for (let x = 0; x < selection.width; x += 1) {
        pixels[targetRow + x] = data[sourceRow + x * xStride] ?? 0
      }
    }

    return { pixels, width: selection.width, height: selection.height }
  }

  private tileSelection(
    meta: OmeZarrLevelMeta,
    col: number,
    row: number,
  ): {
    readonly projection: (number | zarr.Slice)[]
    readonly outputAxes: readonly ('x' | 'y')[]
    readonly xStart: number
    readonly yStart: number
    readonly width: number
    readonly height: number
  } {
    const xStart = col * meta.tileWidth
    const yStart = row * meta.tileHeight
    const width = Math.max(1, Math.min(meta.tileWidth, meta.width - xStart))
    const height = Math.max(1, Math.min(meta.tileHeight, meta.height - yStart))
    const projection: (number | zarr.Slice)[] = []
    const outputAxes: ('x' | 'y')[] = []

    for (let axis = 0; axis < this.axes.length; axis += 1) {
      if (axis === this.xAxis) {
        projection.push(zarr.slice(xStart, xStart + width))
        outputAxes.push('x')
        continue
      }

      if (axis === this.yAxis) {
        projection.push(zarr.slice(yStart, yStart + height))
        outputAxes.push('y')
        continue
      }

      if (axis === this.channelAxis) {
        projection.push(this.selectedChannelIndex ?? 0)
        continue
      }

      projection.push(this.planeIndexAt(meta, axis))
    }

    return {
      projection,
      outputAxes,
      xStart,
      yStart,
      width,
      height,
    }
  }

  // The level-0 plane index on `axis` at a level, which may be downsampled
  // along it.
  private planeIndexAt(meta: OmeZarrLevelMeta, axis: number): number {
    const index = this.planeIndices[axis] ?? 0
    const baseSize = this.levelMetaFor(0).array.shape[axis] ?? 1
    const size = meta.array.shape[axis] ?? 1

    return size === baseSize
      ? index
      : Math.min(size - 1, Math.floor((index * size) / baseSize))
  }

  private levelMetaFor(level: number): OmeZarrLevelMeta {
    const meta = this.levels[level]

    if (meta === undefined) {
      throw new Error(`No OME-Zarr metadata for level ${level}.`)
    }

    return meta
  }
}

function parseOmeZarrImageSelection(url: string): OmeZarrImageSelection {
  const parsedUrl = new URL(url)
  const hash = parsedUrl.hash.startsWith('#') ? parsedUrl.hash.slice(1) : parsedUrl.hash
  const params = new URLSearchParams(hash)
  const channelIndex = hashParameterIndex(params.get('c') ?? params.get('channel'))
  const zIndex = hashParameterIndex(params.get('z'))
  const tIndex = hashParameterIndex(params.get('t'))
  const pIndex = hashParameterIndex(params.get('p'))
  parsedUrl.hash = ''

  return {
    sourceUrl: parsedUrl.toString(),
    ...(channelIndex === undefined ? {} : { channelIndex }),
    ...(zIndex === undefined ? {} : { zIndex }),
    ...(tIndex === undefined ? {} : { tIndex }),
    ...(pIndex === undefined ? {} : { pIndex }),
  }
}

function hashParameterIndex(value: string | null): number | undefined {
  if (value === null || value.trim() === '') {
    return undefined
  }

  const index = Number(value)
  return Number.isInteger(index) && index >= 0 ? index : undefined
}

// bioformats2raw writes each image series to its own group under a root that
// carries only `bioformats2raw.layout`. The `OME` group's `series` attribute
// lists the series paths; without it they are 0, 1, ... The first series is
// opened.
async function bioformats2rawImageGroup(
  root: zarr.Group<zarr.Readable>,
  signal: AbortSignal | undefined,
): Promise<zarr.Group<zarr.Readable>> {
  const metadataRoot = objectRecord(root.attrs.ome) ?? root.attrs

  if (
    metadataRoot.multiscales !== undefined ||
    metadataRoot['bioformats2raw.layout'] === undefined
  ) {
    return root
  }

  const openOptions = {
    kind: 'group',
    ...(signal === undefined ? {} : { signal }),
  } as const
  let seriesPath = '0'

  try {
    const omeGroup = await zarr.open(root.resolve('OME'), openOptions)
    const series = (objectRecord(omeGroup.attrs.ome) ?? omeGroup.attrs).series

    if (Array.isArray(series) && typeof series[0] === 'string' && series[0] !== '') {
      seriesPath = series[0]
    }
  } catch (error) {
    if (signal?.aborted === true) {
      throw error
    }
    // Without a readable OME group, the first series is at 0.
  }

  return zarr.open(root.resolve(seriesPath), openOptions)
}

function firstOmeZarrMultiscale(
  attrs: Readonly<Record<string, unknown>>,
): OmeZarrMultiscaleMetadata {
  const metadataRoot = objectRecord(attrs.ome) ?? attrs
  const multiscales = metadataRoot.multiscales

  if (!Array.isArray(multiscales) || multiscales.length === 0) {
    throw new Error('Not a supported OME-Zarr image: missing multiscales metadata.')
  }

  const multiscale = objectRecord(multiscales[0])

  if (multiscale === null || !Array.isArray(multiscale.datasets)) {
    throw new Error('Not a supported OME-Zarr image: invalid multiscales metadata.')
  }

  return {
    ...(Array.isArray(multiscale.axes) ? { axes: multiscale.axes } : {}),
    ...(Array.isArray(multiscale.coordinateTransformations)
      ? { coordinateTransformations: multiscale.coordinateTransformations }
      : {}),
    datasets: multiscale.datasets.map((dataset, index) => {
      const record = objectRecord(dataset)
      const path = typeof record?.path === 'string' ? record.path : undefined

      if (path === undefined || path.length === 0) {
        throw new Error(`OME-Zarr multiscale dataset ${index} is missing a path.`)
      }

      return {
        path,
        ...(Array.isArray(record?.coordinateTransformations)
          ? { coordinateTransformations: record.coordinateTransformations }
          : {}),
      }
    }),
  }
}

function normalizeAxes(
  rawAxes: readonly unknown[] | undefined,
  array: ZarrArray<DataType, zarr.Readable>,
): readonly OmeZarrAxis[] {
  const axes =
    rawAxes === undefined || rawAxes.length === 0
      ? axesFromArray(array)
      : rawAxes.map((axis, index) => normalizeAxis(axis, index))

  if (axes.length !== array.shape.length) {
    throw new Error(
      `OME-Zarr axis count ${axes.length} does not match array rank ${array.shape.length}.`,
    )
  }

  return axes
}

function axesFromArray(
  array: ZarrArray<DataType, zarr.Readable>,
): readonly OmeZarrAxis[] {
  if (array.dimensionNames !== undefined && array.dimensionNames.length > 0) {
    return array.dimensionNames.map((name) => ({
      name,
      ...(spatialAxisName(name) ? { type: 'space' } : {}),
      ...(name === 'c' ? { type: 'channel' } : {}),
      ...(name === 't' ? { type: 'time' } : {}),
    }))
  }

  if (array.shape.length < 2) {
    throw new Error('OME-Zarr image arrays must have at least x and y axes.')
  }

  // OME-Zarr 0.1 and 0.2 have no axes; their arrays are always t, c, z, y, x.
  if (array.shape.length === 5) {
    return [
      { name: 't', type: 'time' },
      { name: 'c', type: 'channel' },
      { name: 'z', type: 'space' },
      { name: 'y', type: 'space' },
      { name: 'x', type: 'space' },
    ]
  }

  return array.shape.map((_size, index) => {
    if (index === array.shape.length - 1) {
      return { name: 'x', type: 'space' }
    }

    if (index === array.shape.length - 2) {
      return { name: 'y', type: 'space' }
    }

    if (index === array.shape.length - 3) {
      return { name: 'c', type: 'channel' }
    }

    return { name: `axis${index}` }
  })
}

function normalizeAxis(axis: unknown, index: number): OmeZarrAxis {
  if (typeof axis === 'string') {
    return {
      name: axis,
      ...(spatialAxisName(axis) ? { type: 'space' } : {}),
      ...(axis === 'c' ? { type: 'channel' } : {}),
    }
  }

  const record = objectRecord(axis)
  const name = typeof record?.name === 'string' ? record.name : `axis${index}`
  const type = typeof record?.type === 'string' ? record.type : undefined
  const unit = typeof record?.unit === 'string' ? record.unit : undefined

  return {
    name,
    ...(type === undefined ? {} : { type }),
    ...(unit === undefined ? {} : { unit }),
  }
}

// The index read on each axis other than x and y. On z: the plane the URL
// selects, else the one OMERO rendering settings open on
// (`omero.rdefs.defaultZ`), else the middle plane, as for other z-stacks. On t:
// the time point the URL selects, else `omero.rdefs.defaultT`, else 0.
// bioformats2raw sets defaultZ to the middle of a z-stack, whose first plane
// can be nearly empty.
function initialPlaneIndices(options: {
  readonly axes: readonly OmeZarrAxis[]
  readonly shape: readonly number[]
  readonly attrs: Readonly<Record<string, unknown>>
  readonly zAxis: number | undefined
  readonly tAxis: number | undefined
  readonly pAxis?: number | undefined
  readonly selectedZIndex?: number
  readonly selectedTIndex?: number
  readonly selectedPIndex?: number
}): readonly number[] {
  const { attrs } = options
  const omero = objectRecord(attrs.omero) ?? objectRecord(objectRecord(attrs.ome)?.omero)
  const rdefs = objectRecord(omero?.rdefs)

  return options.axes.map((_axis, index) => {
    const size = options.shape[index] ?? 1
    const preferred =
      index === options.zAxis
        ? [options.selectedZIndex, rdefs?.defaultZ, Math.floor((size - 1) / 2)]
        : index === options.tAxis
          ? [options.selectedTIndex, rdefs?.defaultT]
          : index === options.pAxis
            ? [options.selectedPIndex]
            : []

    return (
      preferred.find(
        (value): value is number =>
          typeof value === 'number' &&
          Number.isInteger(value) &&
          value >= 0 &&
          value < size,
      ) ?? 0
    )
  })
}

function findRequiredAxis(axes: readonly OmeZarrAxis[], name: 'x' | 'y'): number {
  const index = axes.findIndex((axis) => axis.name.toLowerCase() === name)

  if (index >= 0) {
    return index
  }

  throw new Error(`Not a supported OME-Zarr image: missing ${name} spatial axis.`)
}

function findOptionalZAxis(axes: readonly OmeZarrAxis[]): number | undefined {
  const index = axes.findIndex((axis) => axis.name.toLowerCase() === 'z')

  return index >= 0 ? index : undefined
}

// The first axis named `t` or typed `time` (plan 28-D1).
function findOptionalTAxis(axes: readonly OmeZarrAxis[]): number | undefined {
  const index = axes.findIndex(
    (axis) => axis.name.toLowerCase() === 't' || axis.type === 'time',
  )

  return index >= 0 ? index : undefined
}

function findOptionalChannelAxis(axes: readonly OmeZarrAxis[]): number | undefined {
  const index = axes.findIndex(
    (axis) => axis.name.toLowerCase() === 'c' || axis.type === 'channel',
  )

  return index >= 0 ? index : undefined
}

function levelMetaFromArray(options: {
  readonly array: ZarrArray<DataType, zarr.Readable>
  readonly axes: readonly OmeZarrAxis[]
  readonly dataset: OmeZarrDatasetMetadata
  readonly multiscale: OmeZarrMultiscaleMetadata
  readonly path: string
  readonly xAxis: number
  readonly yAxis: number
  readonly zAxis?: number
  readonly planarScale?: { readonly x: number; readonly y: number }
}): OmeZarrLevelMeta {
  const chunkShape = options.array.chunks
  const xScale = micrometersPerPixelForAxis({
    axis: options.xAxis,
    axes: options.axes,
    dataset: options.dataset,
    multiscale: options.multiscale,
    ...(options.planarScale === undefined ? {} : { planarScale: options.planarScale.x }),
  })
  const yScale = micrometersPerPixelForAxis({
    axis: options.yAxis,
    axes: options.axes,
    dataset: options.dataset,
    multiscale: options.multiscale,
    ...(options.planarScale === undefined ? {} : { planarScale: options.planarScale.y }),
  })

  const zScale =
    options.zAxis === undefined
      ? undefined
      : zVoxelSizeForAxis({
          axis: options.zAxis,
          axes: options.axes,
          dataset: options.dataset,
          multiscale: options.multiscale,
          xAxis: options.xAxis,
          planar: options.planarScale !== undefined,
        })

  const chunkWidth = positiveDimension(
    chunkShape[options.xAxis] ?? DEFAULT_TILE_SIZE,
    'tile width',
  )
  const chunkHeight = positiveDimension(
    chunkShape[options.yAxis] ?? DEFAULT_TILE_SIZE,
    'tile height',
  )

  return {
    path: options.path,
    array: options.array,
    width: imagePixels(positiveDimension(options.array.shape[options.xAxis], 'width')),
    height: imagePixels(positiveDimension(options.array.shape[options.yAxis], 'height')),
    chunkWidth,
    chunkHeight,
    tileWidth: imagePixels(virtualTileSize(chunkWidth)),
    tileHeight: imagePixels(virtualTileSize(chunkHeight)),
    xMicrometersPerPixel: xScale,
    yMicrometersPerPixel: yScale,
    ...(zScale === undefined ? {} : { zVoxelSize: zScale }),
  }
}

// OME-Zarr 0.1 to 0.3 give levels no scale, so a level's pixel size follows
// from its shape: a level half as wide as level 0 has pixels twice as wide.
function withImpliedLevelScales(
  levels: readonly OmeZarrLevelMeta[],
  datasets: readonly OmeZarrDatasetMetadata[],
  zAxis: number | undefined,
): readonly OmeZarrLevelMeta[] {
  const base = levels[0]

  if (base === undefined) {
    return levels
  }

  const baseDepth = zAxis === undefined ? undefined : base.array.shape[zAxis]

  return levels.map((level, index) => {
    if (
      index === 0 ||
      hasScaleTransformation(datasets[index]?.coordinateTransformations)
    ) {
      return level
    }

    const depth = zAxis === undefined ? undefined : level.array.shape[zAxis]

    return {
      ...level,
      xMicrometersPerPixel: (base.xMicrometersPerPixel * base.width) / level.width,
      yMicrometersPerPixel: (base.yMicrometersPerPixel * base.height) / level.height,
      ...(base.zVoxelSize === undefined ||
      baseDepth === undefined ||
      depth === undefined ||
      depth <= 0
        ? {}
        : { zVoxelSize: (base.zVoxelSize * baseDepth) / depth }),
    }
  })
}

function hasScaleTransformation(
  transformations: readonly unknown[] | undefined,
): boolean {
  return (
    transformations?.some((transformation) => {
      const record = objectRecord(transformation)
      return record?.type === 'scale' && Array.isArray(record.scale)
    }) ?? false
  )
}

function micrometersPerPixelForAxis(options: {
  readonly axis: number
  readonly axes: readonly OmeZarrAxis[]
  readonly dataset: OmeZarrDatasetMetadata
  readonly multiscale: OmeZarrMultiscaleMetadata
  readonly planarScale?: number
}): number {
  const scale =
    scaleForAxis(options.axis, options.multiscale.coordinateTransformations) *
    scaleForAxis(options.axis, options.dataset.coordinateTransformations)
  const unitMultiplier =
    options.planarScale ?? micrometerMultiplierForUnit(options.axes[options.axis]?.unit)
  const value = scale * unitMultiplier

  return Number.isFinite(value) && value > 0 ? value : 1
}

function scaleForAxis(
  axis: number,
  transformations: readonly unknown[] | undefined,
): number {
  if (transformations === undefined) {
    return 1
  }

  let scale = 1

  for (const transformation of transformations) {
    const record = objectRecord(transformation)

    if (record?.type !== 'scale' || !Array.isArray(record.scale)) {
      continue
    }

    const value = record.scale[axis]

    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      scale *= value
    }
  }

  return scale
}

// Micrometers between planes along `axis`, when the axis declares a length
// unit. bioformats2raw writes a z scale of 1 without a unit when the physical
// plane spacing is unknown.
function micrometersPerPlaneForAxis(options: {
  readonly axis: number
  readonly axes: readonly OmeZarrAxis[]
  readonly dataset: OmeZarrDatasetMetadata
  readonly multiscale: OmeZarrMultiscaleMetadata
}): number | undefined {
  const unitMultiplier = micrometersPerLengthUnit(options.axes[options.axis]?.unit)

  if (unitMultiplier === undefined) {
    return undefined
  }

  const value =
    scaleForAxis(options.axis, options.multiscale.coordinateTransformations) *
    scaleForAxis(options.axis, options.dataset.coordinateTransformations) *
    unitMultiplier

  return Number.isFinite(value) && value > 0 ? value : undefined
}

// Time between points along `axis`, when the axis declares a time unit, in
// that unit's symbol (plan 28-D3).
function timeStepForAxis(options: {
  readonly axis: number
  readonly axes: readonly OmeZarrAxis[]
  readonly dataset: OmeZarrDatasetMetadata
  readonly multiscale: OmeZarrMultiscaleMetadata
}): { readonly value: number; readonly unit: string } | undefined {
  const unit = timeUnitSymbol(options.axes[options.axis]?.unit)

  if (unit === undefined) {
    return undefined
  }

  const value =
    scaleForAxis(options.axis, options.multiscale.coordinateTransformations) *
    scaleForAxis(options.axis, options.dataset.coordinateTransformations)

  return Number.isFinite(value) && value > 0 ? { value, unit } : undefined
}

// Plane spacing at a level in the units of the x and y pixel sizes: micrometres
// when z has a length unit, or the store's own units when no spatial axis has
// one (x and y are then read as micrometres too). Unknown when only x and y
// have units, as in bioformats2raw output without a z spacing.
function zVoxelSizeForAxis(options: {
  readonly axis: number
  readonly axes: readonly OmeZarrAxis[]
  readonly dataset: OmeZarrDatasetMetadata
  readonly multiscale: OmeZarrMultiscaleMetadata
  readonly xAxis: number
  // Set when x and y are placed by a SpatialData transform.
  readonly planar: boolean
}): number | undefined {
  const unitMultiplier =
    micrometersPerLengthUnit(options.axes[options.axis]?.unit) ??
    (!options.planar &&
    micrometersPerLengthUnit(options.axes[options.xAxis]?.unit) === undefined
      ? 1
      : undefined)

  if (unitMultiplier === undefined) {
    return undefined
  }

  const value =
    scaleForAxis(options.axis, options.multiscale.coordinateTransformations) *
    scaleForAxis(options.axis, options.dataset.coordinateTransformations) *
    unitMultiplier

  return Number.isFinite(value) && value > 0 ? value : undefined
}

function micrometerMultiplierForUnit(unit: string | undefined): number {
  return micrometersPerLengthUnit(unit) ?? 1
}

function buildOmeZarrChannels(options: {
  readonly array: ZarrArray<DataType, zarr.Readable>
  readonly attrs: Readonly<Record<string, unknown>>
  readonly channelAxis: number | undefined
  readonly sourceUrl: string
  // Plane count of a z-stack, whose channels list their planes.
  readonly sizeZ?: number
}): readonly ImagePyramidChannelInfo[] {
  // An image without a channel axis is one grayscale channel, as a
  // single-sample TIFF is, so that a z-stack of it lists its planes.
  const grayscale = options.channelAxis === undefined
  const channelCount = grayscale ? 1 : (options.array.shape[options.channelAxis] ?? 0)

  if (!Number.isInteger(channelCount) || channelCount <= 0) {
    return []
  }

  const omero =
    objectRecord(options.attrs.omero) ??
    objectRecord(objectRecord(options.attrs.ome)?.omero)
  const omeroChannels = Array.isArray(omero?.channels)
    ? omero.channels.map((channel) => objectRecord(channel) ?? {})
    : []
  const nativeRgb = isNativeRgbChannelSet(
    channelCount,
    omeroChannels,
    options.array.dtype,
  )
  const dtypeContrast = contrastForDataType(options.array.dtype)
  const zPlanes =
    options.sizeZ === undefined
      ? undefined
      : Array.from({ length: options.sizeZ }, (_value, zIndex) => ({ zIndex }))

  return Array.from({ length: channelCount }, (_value, index) => {
    const omeroChannel = omeroChannels[index] as OmeZarrOmeroChannel | undefined
    const rgbChannel = nativeRgb ? RGB_CHANNELS[index] : undefined
    const defaultColor = grayscale
      ? undefined
      : DEFAULT_CHANNEL_COLORS[index % DEFAULT_CHANNEL_COLORS.length]
    const color = rgbChannel?.color ??
      parseOmeroColor(omeroChannel?.color) ??
      defaultColor ?? [255, 255, 255]
    const omeroLabel =
      typeof omeroChannel?.label === 'string' && omeroChannel.label.trim() !== ''
        ? omeroChannel.label.trim()
        : undefined
    // An RGB image keeps its channels' own names, but not R, G, B or the
    // channel indices SpatialData writes.
    const ownName =
      rgbChannel === undefined ||
      (omeroLabel !== String(index) && !isRgbChannelLabel(omeroLabel ?? '', rgbChannel))
        ? omeroLabel
        : undefined
    const name = ownName ?? rgbChannel?.name ?? `Channel ${index + 1}`

    return {
      id: `Channel:${index}`,
      index,
      name,
      color,
      contrast: contrastFromOmeroWindow(omeroChannel?.window) ?? dtypeContrast,
      ...(index === 0
        ? {}
        : { sourceUrl: omeZarrChannelSelectionUrl(options.sourceUrl, index) }),
      ...(zPlanes === undefined ? {} : { zPlanes }),
      ...(nativeRgb ? { alphaFromIntensity: false } : {}),
    }
  })
}

// Three 8-bit channels without channel names or colors, or labelled or
// coloured R, G and B, are treated as an RGB image (for example H&E).
// SpatialData writes the channel coordinate as the omero label, so
// default-named images carry labels 0, 1, 2. Other dtypes are fluorescence,
// whatever their colours.
function isNativeRgbChannelSet(
  channelCount: number,
  omeroChannels: readonly Record<string, unknown>[],
  dtype: DataType,
): boolean {
  if (channelCount !== RGB_CHANNELS.length || dtype !== 'uint8') {
    return false
  }

  if (
    omeroChannels.length === 0 ||
    omeroChannels.every((channel, index) => isUnnamedOmeroChannel(channel, index))
  ) {
    return true
  }

  return RGB_CHANNELS.every((channel, index) => {
    const omeroChannel = omeroChannels[index]
    const label = typeof omeroChannel?.label === 'string' ? omeroChannel.label : ''

    return (
      isRgbChannelLabel(label, channel) ||
      colorsEqual(parseOmeroColor(omeroChannel?.color), channel.color)
    )
  })
}

// 'Red' or 'R' for the red channel, in any case.
function isRgbChannelLabel(
  label: string,
  channel: (typeof RGB_CHANNELS)[number],
): boolean {
  const normalizedLabel = label.trim().toLowerCase()

  return (
    normalizedLabel === channel.name.toLowerCase() ||
    normalizedLabel === channel.name.charAt(0).toLowerCase()
  )
}

function isUnnamedOmeroChannel(channel: Record<string, unknown>, index: number): boolean {
  const label = channel.label
  const unnamed =
    label === undefined ||
    label === null ||
    label === index ||
    (typeof label === 'string' && (label.trim() === '' || label.trim() === String(index)))

  return unnamed && parseOmeroColor(channel.color) === undefined
}

function contrastFromOmeroWindow(
  window: OmeZarrOmeroChannel['window'] | undefined,
): { readonly min: number; readonly max: number } | undefined {
  const min = finiteNumber(window?.start) ?? finiteNumber(window?.min)
  const max = finiteNumber(window?.end) ?? finiteNumber(window?.max)

  if (min === undefined || max === undefined || max <= min) {
    return undefined
  }

  return { min, max }
}

// The data types tiles and volumes are drawn from (isSupportedPixelArray).
const SUPPORTED_IMAGE_DATA_TYPES: readonly DataType[] = [
  'uint8',
  'uint16',
  'uint32',
  'int8',
  'int16',
  'int32',
  'float32',
  'float64',
]

// Checked at open, so an image of another type, such as numpy's default int64,
// says so once instead of failing every tile.
function assertSupportedImageDataType(dtype: DataType): void {
  if (!SUPPORTED_IMAGE_DATA_TYPES.includes(dtype)) {
    throw new Error(
      `OME-Zarr images of data type ${dtype} cannot be shown. Supported data types: ${SUPPORTED_IMAGE_DATA_TYPES.join(', ')}.`,
    )
  }
}

function contrastForDataType(dtype: DataType): {
  readonly min: number
  readonly max: number
} {
  switch (dtype) {
    case 'uint8':
    case 'int8':
      return { min: 0, max: 255 }
    case 'float32':
    case 'float64':
    case 'float16':
      return { min: 0, max: 1 }
    default:
      return { min: 0, max: 65_535 }
  }
}

// Bytes per element of a zarrita data type, such as 2 for uint16.
function dataTypeBytes(dtype: DataType): number {
  const bits = /(\d+)$/.exec(dtype)?.[1]
  return bits === undefined ? 1 : Math.max(1, Number(bits) / 8)
}

// Splits a chunk dimension into the fewest equal tiles of at most
// MAX_VIRTUAL_TILE_SIZE pixels.
function virtualTileSize(chunkSize: number): number {
  return Math.ceil(chunkSize / Math.ceil(chunkSize / MAX_VIRTUAL_TILE_SIZE))
}

interface DecodedChunkEntry {
  readonly promise: Promise<zarr.Chunk<DataType>>
  bytes: number
}

const decodedChunks = new Map<string, DecodedChunkEntry>()
let decodedChunkBytes = 0

// Decoded chunks shared by virtual tiles, channels, and loaders of the same
// source. Requests are not aborted individually because other tiles wait on
// the same chunk.
function decodedChunk(
  key: string,
  array: ZarrArray<DataType, zarr.Readable>,
  coords: readonly number[],
): Promise<zarr.Chunk<DataType>> {
  const existing = decodedChunks.get(key)

  if (existing !== undefined) {
    decodedChunks.delete(key)
    decodedChunks.set(key, existing)
    return existing.promise
  }

  const entry: DecodedChunkEntry = {
    promise: array.getChunk([...coords]),
    bytes: 0,
  }
  decodedChunks.set(key, entry)
  entry.promise.then(
    (chunk) => {
      if (decodedChunks.get(key) !== entry) {
        return
      }

      entry.bytes = chunkByteLength(chunk)
      decodedChunkBytes += entry.bytes
      evictDecodedChunks()
    },
    () => {
      if (decodedChunks.get(key) === entry) {
        decodedChunks.delete(key)
      }
    },
  )
  return entry.promise
}

function evictDecodedChunks(): void {
  for (const [key, entry] of decodedChunks) {
    if (decodedChunkBytes <= DECODED_CHUNK_CACHE_MAX_BYTES || decodedChunks.size <= 1) {
      return
    }

    if (entry.bytes === 0) {
      continue
    }

    decodedChunks.delete(key)
    decodedChunkBytes -= entry.bytes
  }
}

function chunkByteLength(chunk: zarr.Chunk<DataType>): number {
  const data = chunk.data as { readonly byteLength?: unknown; readonly length?: unknown }
  return typeof data.byteLength === 'number'
    ? data.byteLength
    : typeof data.length === 'number'
      ? data.length * 8
      : 0
}

// A selection, such as a slab of a volume or a tile that straddles chunks.
// Reads of a shard share its index read, which zarrita cancels only once every
// read waiting on it has been cancelled.
function getSelection(
  array: ZarrArray<DataType, zarr.Readable>,
  projection: (zarr.Slice | number)[],
  signal: AbortSignal | undefined,
) {
  return zarr.get(array, projection, signal === undefined ? {} : { signal })
}

// Store errors and aborts are final; worker failures fall back to the main
// thread.
function isFinalWorkerError(error: unknown): boolean {
  return (
    error instanceof ZarrChunkUnavailableError ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

function copyTilePixels(options: {
  readonly chunk: zarr.Chunk<DataType>
  readonly outputAxes: readonly ('x' | 'y')[]
  readonly width: number
  readonly height: number
}): ImagePyramidTilePixels {
  const yOutputIndex = options.outputAxes.indexOf('y')
  const xOutputIndex = options.outputAxes.indexOf('x')

  if (xOutputIndex < 0 || yOutputIndex < 0) {
    throw new Error('OME-Zarr tile selection did not include x and y axes.')
  }

  const data = options.chunk.data

  if (!isSupportedPixelArray(data)) {
    throw new Error('Unsupported OME-Zarr image dtype for tile rendering.')
  }

  const pixels = newPixelArray(data, options.width * options.height)
  const xStride = options.chunk.stride[xOutputIndex] ?? 1
  const yStride = options.chunk.stride[yOutputIndex] ?? options.width

  for (let y = 0; y < options.height; y += 1) {
    for (let x = 0; x < options.width; x += 1) {
      const sourceIndex = y * yStride + x * xStride
      pixels[y * options.width + x] = data[sourceIndex] ?? 0
    }
  }

  return {
    pixels,
    width: options.width,
    height: options.height,
  }
}

// Copies the planes of a slab that the volume takes (those `planeStride`
// apart from the first plane of the level), whose output axes are in array
// order, into a volume stored plane after plane, each row by row. Returns
// the planes copied.
function copySlabPixels(options: {
  readonly slab: {
    readonly data: ImagePyramidPixelArray
    readonly stride: readonly number[]
  }
  // The array axis of each slab axis.
  readonly outputAxes: readonly number[]
  readonly axes: { readonly x: number; readonly y: number; readonly z: number }
  readonly target: ImagePyramidPixelArray
  readonly width: number
  readonly height: number
  // The level's planes the slab holds.
  readonly planes: VolumeSlab
  readonly planeStride: number
}): number {
  const { slab, target, width, height, planes, planeStride } = options
  const strideOf = (axis: number) => slab.stride[options.outputAxes.indexOf(axis)] ?? 0
  const xStride = strideOf(options.axes.x)
  const yStride = strideOf(options.axes.y)
  const zStride = strideOf(options.axes.z)
  const planeSize = width * height
  const rowsInOrder = xStride === 1 && yStride === width
  let copied = 0

  for (let index = 0; index < slabPlanes(planes); index += 1) {
    const z = planes.start + index * planes.step

    if (z % planeStride !== 0) {
      continue
    }

    const output = z / planeStride
    const source = index * zStride

    if (rowsInOrder) {
      target.set(slab.data.subarray(source, source + planeSize), output * planeSize)
    } else {
      for (let y = 0; y < height; y += 1) {
        const sourceRow = source + y * yStride
        const row = (output * height + y) * width

        for (let x = 0; x < width; x += 1) {
          target[row + x] = slab.data[sourceRow + x * xStride] ?? 0
        }
      }
    }

    copied += 1
  }

  return copied
}

// A level's own plane stride for every `stride`th plane of the first level:
// as many fewer where it has fewer planes, and at least 1.
function levelPlaneStride(stride: number, depth: number, baseDepth: number): number {
  return depth === baseDepth
    ? stride
    : Math.max(1, Math.round((stride * depth) / Math.max(1, baseDepth)))
}

function parseOmeroColor(color: unknown): readonly [number, number, number] | undefined {
  if (typeof color !== 'string') {
    return undefined
  }

  const hex = color.trim().replace(/^#/, '')

  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    return undefined
  }

  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ]
}

function colorsEqual(
  left: readonly [number, number, number] | undefined,
  right: readonly [number, number, number],
): boolean {
  return (
    left !== undefined &&
    left[0] === right[0] &&
    left[1] === right[1] &&
    left[2] === right[2]
  )
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function positiveDimension(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`OME-Zarr image has invalid ${label}.`)
  }

  return Math.floor(value)
}

function spatialAxisName(name: string): boolean {
  const normalized = name.toLowerCase()
  return normalized === 'x' || normalized === 'y' || normalized === 'z'
}
