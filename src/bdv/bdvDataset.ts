// A BigDataViewer dataset (an XML and the HDF5 files it names) presented as
// OME-Zarr images, which the OME-Zarr loader then shows: tiles, z planes, time
// points, channels and the 3D view come from there.
//
// BDV stores each view setup (one channel of one tile, angle and
// illumination) at each timepoint as its own pyramid, `t{T}/s{S}/{level}/cells`
// of z, y, x. Setups of the same size, voxel size, pyramid and data type
// form one image: an array per level of (t, p, c, z, y, x), where c is the
// setups' channel and p their view (the other attributes that vary), with
// axes of one entry left out. Setups that differ (an EM and a light
// microscopy image) are separate images, opened one at a time. Tiles whose
// registrations only shift them are one mosaic (bdvMosaic.ts)
// rather than views, and channels take the colours and ranges of the
// display settings BigDataViewer saved beside the XML.
//
// An array chunk is a bundle of the file's chunks under it (bdvChunkCodec.ts),
// larger than BDV's 32 × 32 × 4 so a tile is not a thousand pixels; each file
// chunk is located through the HDF5 chunk index when its tile is first read.
import type * as zarr from 'zarrita'
import type { ImagePyramidPositionNoun } from '../data/imagePyramid'
import { micrometersPerLengthUnit } from '../data/lengthUnits'
import { urlFileName } from '../data/urlFileName'
import { zenodoFilePath } from '../tiff/omeCompanion'
import { retryingFetch } from '../data/fetchRetry'
import type { PersistentByteRangeCache } from '../data/persistentByteRangeCache'
import {
  Hdf5File,
  Hdf5SignatureError,
  Hdf5UnsupportedError,
  type Hdf5Dataset,
} from '../hdf5/hdf5File'
import { createHdf5HttpSource } from '../hdf5/hdf5HttpSource'
import { hdf5FilterName } from '../hdf5/hdf5Filters'
import { SUPPORTED_HDF5_FILTERS } from '../hdf5/hdf5File'
import {
  BDV_CHUNK_CODEC,
  BDV_N5_CODEC,
  encodeBdvChunkBundle,
  type BdvChunkBundleHeader,
} from './bdvChunkCodec'
import {
  bdvN5BlockPath,
  bdvN5DataType,
  encodeBdvN5Envelope,
  parseBdvN5Level,
  type BdvN5Level,
} from './bdvN5'
import {
  bdvMosaicLevel,
  bdvTileChunks,
  bdvTilePlacement,
  type BdvTileOffset,
} from './bdvMosaic'
import {
  bdvSettingsUrl,
  decodeBdvXmlText,
  parseBdvSettingsXml,
  parseBdvXml,
  type BdvSetupDisplay,
  type BdvSpimData,
  type BdvViewSetup,
} from './bdvXml'
import { isBdvHdf5CandidateUrl } from './bdvUrl'
import {
  bdvZarrChunkKey,
  bdvZarrDataTypeName,
  bdvZarrResolutions,
  parseBdvZarrArray,
  parseBdvZarrMultiscale,
  sameBdvZarrEncoding,
  type BdvZarrArray,
  type BdvZarrMultiscale,
} from './bdvZarr'

// An array chunk aims for no more bytes than this, and no more than this many
// pixels on a side.
const TARGET_CHUNK_BYTES = 8 * 1024 * 1024
const MAX_CHUNK_SIDE = 512
// Attributes that tell views apart, in the order their names are joined.
const VIEW_ATTRIBUTE_ORDER = ['tile', 'angle', 'illumination']
const VIEW_ATTRIBUTE_LABELS: Readonly<Record<string, string>> = {
  tile: 'Tile',
  angle: 'Angle',
  illumination: 'Illumination',
}
const VIEW_ATTRIBUTE_PLURALS: Readonly<Record<string, string>> = {
  tile: 'tiles',
  angle: 'angles',
  illumination: 'illuminations',
}

export interface BdvDatasetOptions {
  readonly fetcher?: typeof fetch
  readonly byteRangeCache?: PersistentByteRangeCache | null
}

export interface BdvChannel {
  readonly name: string
  // From the display settings, where they give them.
  readonly color?: readonly [number, number, number]
  readonly window?: { readonly min: number; readonly max: number }
}

export interface BdvImageGroup {
  readonly index: number
  // What the image shows, for the image choice control.
  readonly label: string
  readonly setupIds: readonly number[]
  readonly channels: readonly BdvChannel[]
  // Names of the views, shown one at a time.
  readonly viewNames: readonly string[]
  // What the views are: tiles, angles or illuminations where only that
  // attribute varies, and views where more than one does.
  readonly viewNoun: ImagePyramidPositionNoun
  // The setup of each view and channel; undefined where the dataset has none.
  readonly grid: readonly (readonly (number | undefined)[])[]
  // Micrometres per voxel, x, y, z; undefined when the XML gives no length unit.
  readonly voxelMicrometers?: readonly [number, number, number]
  // Set when the image's tiles are placed by their registrations: the setups
  // of each view and channel, in drawing order, and where each starts.
  readonly mosaic?: {
    readonly tiles: readonly (readonly (readonly number[])[])[]
    readonly offsets: ReadonlyMap<number, BdvTileOffset>
  }
}

export interface BdvLevel {
  // Downsampling of level 0, x, y, z.
  readonly factors: readonly [number, number, number]
  // z, y, x: the mosaic's, for a mosaic.
  readonly shape: readonly [number, number, number]
  readonly chunk: readonly [number, number, number]
  // A mosaic's tiles: their size and their corners at the level.
  readonly tileShape?: readonly [number, number, number]
  readonly tileOffsets?: ReadonlyMap<number, BdvTileOffset>
  // Set for an N5 level: its array chunks are its blocks.
  readonly n5?: true
  // Set for an OME-Zarr level: its array chunks are its chunks, decoded as
  // the first view's array says.
  readonly zarr?: BdvZarrArray
}

export interface BdvGroupLayout {
  readonly levels: readonly BdvLevel[]
  // Zarr v2 dtype: little-endian, or as an OME-Zarr dataset stores it.
  readonly dtype: string
  readonly elementSize: number
}

export interface BdvCells {
  readonly file: Hdf5File
  readonly dataset: Hdf5Dataset
}

// Something about the dataset the viewer should mention.
export interface BdvNotice {
  readonly message: string
  readonly key: string
}

// An `.h5` that is not a BigDataViewer HDF5 file (a 10x feature-barcode
// matrix, say), for detection to try the address as something else.
export class BdvNotBdvError extends Error {
  override readonly name = 'BdvNotBdvError'
}

export class BdvDataset {
  readonly xmlUrl: string
  readonly spim: BdvSpimData
  readonly timepoints: readonly number[]
  readonly groups: readonly BdvImageGroup[]
  readonly notices: readonly BdvNotice[]
  // The HDF5 file, or for an N5 dataset undefined.
  private readonly main: Hdf5File | undefined
  private readonly mainUrl: string
  // The N5 folder, ending in a slash, for an N5 dataset.
  private readonly n5Url: string | undefined
  private readonly n5Levels = new Map<string, Promise<BdvN5Level | undefined>>()
  // The OME-Zarr folder, ending in a slash, for an OME-Zarr dataset, and the
  // multiscale images and level arrays read from it.
  private readonly zarrUrl: string | undefined
  private readonly zarrCaches: BdvZarrCaches = { groups: new Map(), arrays: new Map() }
  private readonly options: BdvDatasetOptions
  private readonly setupInfo: ReadonlyMap<number, BdvSetupInfo>
  private readonly partitionFiles = new Map<string, Promise<Hdf5File>>()
  private readonly cellsByView = new Map<string, Promise<BdvCells | undefined>>()
  private readonly layouts = new Map<number, Promise<BdvGroupLayout>>()

  private constructor(options: {
    readonly xmlUrl: string
    readonly spim: BdvSpimData
    readonly main: Hdf5File | undefined
    readonly mainUrl: string
    readonly n5Url?: string
    readonly zarr?: { readonly url: string; readonly caches: BdvZarrCaches }
    readonly setupInfo: ReadonlyMap<number, BdvSetupInfo>
    readonly groups: readonly BdvImageGroup[]
    readonly notices: readonly BdvNotice[]
    readonly datasetOptions: BdvDatasetOptions
  }) {
    this.xmlUrl = options.xmlUrl
    this.spim = options.spim
    this.timepoints = options.spim.timepoints
    this.main = options.main
    this.mainUrl = options.mainUrl
    this.n5Url = options.n5Url
    this.zarrUrl = options.zarr?.url
    this.zarrCaches = options.zarr?.caches ?? this.zarrCaches
    this.setupInfo = options.setupInfo
    this.groups = options.groups
    this.notices = options.notices
    this.options = options.datasetOptions
  }

  // Opens a dataset by its XML, or by its HDF5 file: through the XML beside it
  // when there is one that names the file, else from the file alone.
  static async open(url: string, options: BdvDatasetOptions = {}): Promise<BdvDataset> {
    if (isBdvHdf5CandidateUrl(url)) {
      return BdvDataset.openHdf5(url, options)
    }

    const fetcher = retryingFetch(
      options.fetcher === undefined ? {} : { fetcher: options.fetcher },
    )
    const response = await fetcher(url)

    if (!response.ok) {
      throw new Error(`${url} could not be read (HTTP ${response.status.toString()}).`)
    }

    const spim = parseBdvXml(
      decodeBdvXmlText(new Uint8Array(await response.arrayBuffer())),
    )
    const notices: BdvNotice[] = []
    const settings = await readBdvSettings(url, fetcher, notices)

    return BdvDataset.fromSpim(url, spim, options, undefined, { settings, notices })
  }

  // An HDF5 file opened by itself. BigDataViewer writes `<name>.xml` beside
  // `<name>.h5`; without it, the setups and timepoints are the file's `s{SS}`
  // and `t{TTTTT}` groups, with no voxel sizes, names or attributes.
  private static async openHdf5(
    url: string,
    options: BdvDatasetOptions,
  ): Promise<BdvDataset> {
    const sibling = await siblingXml(url, options)

    if (sibling !== undefined) {
      return BdvDataset.fromSpim(sibling.url, sibling.spim, options)
    }

    const name = urlFileName(url)
    let file: Hdf5File
    let members: readonly string[]

    try {
      file = await Hdf5File.open(createHdf5HttpSource(url, sourceOptions(options)))
      members = (await file.members('/')) ?? []
    } catch (cause) {
      if (cause instanceof Hdf5SignatureError || cause instanceof Hdf5UnsupportedError) {
        throw new BdvNotBdvError(`${name} is not a BigDataViewer HDF5 file.`, { cause })
      }

      throw cause
    }

    const ids = (pattern: RegExp) =>
      members
        .flatMap((member) => {
          const id = pattern.exec(member)?.[1]
          return id === undefined ? [] : [Number(id)]
        })
        .sort((left, right) => left - right)
    const setupIds = ids(/^s(\d+)$/)
    const timepoints = ids(/^t(\d+)$/)
    const firstTimepoint = timepoints[0]

    if (setupIds.length === 0 || firstTimepoint === undefined) {
      throw new BdvNotBdvError(
        `${name} is not a BigDataViewer HDF5 file: it has no s00 and t00000 groups.`,
      )
    }

    // Each setup's size, from its first timepoint's cells, so that setups of
    // other sizes are other images.
    const setups = await Promise.all(
      setupIds.map(async (id): Promise<BdvViewSetup> => {
        const cells = await file.dataset(
          `t${pad(firstTimepoint, 5)}/s${pad(id, 2)}/0/cells`,
        )
        const [z, y, x] = cells?.shape ?? []

        return {
          id,
          attributes: new Map(),
          ...(x === undefined || y === undefined || z === undefined
            ? {}
            : { size: [x, y, z] as const }),
        }
      }),
    )
    const xmlName = name.replace(/\.h5$/i, '.xml')

    return BdvDataset.fromSpim(
      url,
      {
        imageLoaderFormat: 'bdv.hdf5',
        hdf5: { path: name, type: 'relative' },
        partitions: [],
        basePath: { path: '.', type: 'relative' },
        setups,
        attributeNames: new Map(),
        timepoints,
        missingViews: new Set(),
        registrations: new Map(),
      },
      options,
      {
        file,
        url,
        notices: [
          {
            key: 'no-xml',
            message: `${name} has no BigDataViewer XML beside it (${xmlName}), so its voxel size is unknown (the scale bar counts pixels), and each setup is shown as a channel: only the XML tells channels from tiles and angles.`,
          },
        ],
      },
    )
  }

  private static async fromSpim(
    xmlUrl: string,
    spim: BdvSpimData,
    options: BdvDatasetOptions,
    // The HDF5 file when it was opened by itself.
    opened?: {
      readonly file: Hdf5File
      readonly url: string
      readonly notices: readonly BdvNotice[]
    },
    // The display settings beside the XML, and what reading them noticed.
    displays?: {
      readonly settings: ReadonlyMap<number, BdvSetupDisplay>
      readonly notices: readonly BdvNotice[]
    },
  ): Promise<BdvDataset> {
    if (BDV_N5_FORMATS.has(spim.imageLoaderFormat)) {
      return BdvDataset.fromN5(xmlUrl, spim, options, displays)
    }

    if (spim.imageLoaderFormat === BDV_ZARR_FORMAT) {
      return BdvDataset.fromZarr(xmlUrl, spim, options, displays)
    }

    if (spim.imageLoaderFormat !== 'bdv.hdf5') {
      throw new Hdf5UnsupportedError(unreadLoaderMessage(spim.imageLoaderFormat))
    }

    if (spim.hdf5 === undefined) {
      throw new Error('The BigDataViewer XML does not name its HDF5 file.')
    }

    if (spim.setups.length === 0) {
      throw new Error('The BigDataViewer XML lists no view setups.')
    }

    const notices: BdvNotice[] = [
      ...(opened?.notices ?? []),
      ...(displays?.notices ?? []),
    ]
    const mainUrl =
      opened?.url ?? resolveBdvPath(xmlUrl, spim, spim.hdf5.path, spim.hdf5.type, notices)
    const main =
      opened?.file ??
      (await Hdf5File.open(createHdf5HttpSource(mainUrl, sourceOptions(options))))
    const setupInfo = new Map(
      await Promise.all(
        spim.setups.map(
          async (setup) => [setup.id, await readSetupInfo(main, setup)] as const,
        ),
      ),
    )
    const groups = groupSetups(spim, setupInfo, notices, displays?.settings ?? new Map())

    return new BdvDataset({
      xmlUrl,
      spim,
      main,
      mainUrl,
      setupInfo,
      groups,
      notices,
      datasetOptions: options,
    })
  }

  // A dataset stored as N5: each setup's `attributes.json` gives its
  // downsampling factors and data type, as BigDataViewer's N5 loader reads
  // them. Its tiles are not placed by their registrations.
  private static async fromN5(
    xmlUrl: string,
    spim: BdvSpimData,
    options: BdvDatasetOptions,
    displays:
      | {
          readonly settings: ReadonlyMap<number, BdvSetupDisplay>
          readonly notices: readonly BdvNotice[]
        }
      | undefined,
  ): Promise<BdvDataset> {
    if (spim.n5 === undefined) {
      throw new Error('The BigDataViewer XML does not name its N5 folder.')
    }

    if (spim.setups.length === 0) {
      throw new Error('The BigDataViewer XML lists no view setups.')
    }

    const notices: BdvNotice[] = [...(displays?.notices ?? [])]
    const folder = resolveBdvPath(xmlUrl, spim, spim.n5.path, spim.n5.type, notices)
    const n5Url = folder.endsWith('/') ? folder : `${folder}/`
    const fetcher = retryingFetch(
      options.fetcher === undefined ? {} : { fetcher: options.fetcher },
    )
    const setupInfo = new Map(
      await Promise.all(
        spim.setups.map(async (setup) => {
          const attributes = await readStoreJson(
            fetcher,
            `${n5Url}setup${setup.id.toString()}/attributes.json`,
          )

          return [setup.id, n5SetupInfo(attributes, setup.id)] as const
        }),
      ),
    )
    const groups = groupSetups(
      spim,
      setupInfo,
      notices,
      displays?.settings ?? new Map(),
      {
        placeTiles: false,
      },
    )

    return new BdvDataset({
      xmlUrl,
      spim,
      main: undefined,
      mainUrl: n5Url,
      n5Url,
      setupInfo,
      groups,
      notices,
      datasetOptions: options,
    })
  }

  // A dataset stored as OME-Zarr: each setup's levels, chunks and type come
  // from the multiscale image of its first view. Its tiles are not placed by
  // their registrations.
  private static async fromZarr(
    xmlUrl: string,
    spim: BdvSpimData,
    options: BdvDatasetOptions,
    displays:
      | {
          readonly settings: ReadonlyMap<number, BdvSetupDisplay>
          readonly notices: readonly BdvNotice[]
        }
      | undefined,
  ): Promise<BdvDataset> {
    const loader = spim.zarr

    if (loader === undefined) {
      throw new Error('The BigDataViewer XML does not name its OME-Zarr folder.')
    }

    if (loader.s3Bucket !== undefined) {
      throw new Hdf5UnsupportedError(
        `The BigDataViewer XML names its images in the S3 bucket ${loader.s3Bucket}, which is not read: its files must be on the XML's own host.`,
      )
    }

    if (loader.zarrVersion === 3) {
      throw new Hdf5UnsupportedError(
        'This BigDataViewer dataset stores its images in Zarr v3; OME-Zarr in Zarr v2 is read.',
      )
    }

    if (spim.setups.length === 0) {
      throw new Error('The BigDataViewer XML lists no view setups.')
    }

    const notices: BdvNotice[] = [...(displays?.notices ?? [])]
    const folder = resolveBdvPath(xmlUrl, spim, loader.path, loader.type, notices)
    const zarrUrl = folder.endsWith('/') ? folder : `${folder}/`
    const fetcher = retryingFetch(
      options.fetcher === undefined ? {} : { fetcher: options.fetcher },
    )
    const caches: BdvZarrCaches = { groups: new Map(), arrays: new Map() }
    const setupInfo = new Map(
      await Promise.all(
        spim.setups.map(async (setup) => {
          const timepoint = spim.timepoints.find((candidate) =>
            loader.groups.has(`${candidate.toString()}:${setup.id.toString()}`),
          )
          const group =
            timepoint === undefined
              ? undefined
              : loader.groups.get(`${timepoint.toString()}:${setup.id.toString()}`)

          if (group === undefined) {
            throw new Error(
              `The BigDataViewer XML names no OME-Zarr group for setup ${setup.id.toString()}.`,
            )
          }

          const multiscale = await readZarrGroup(
            fetcher,
            zarrUrl,
            group.path,
            caches,
            false,
          )
          const first = multiscale?.levels[0]
          const array =
            multiscale === undefined || first === undefined
              ? undefined
              : await readZarrArray(
                  fetcher,
                  zarrUrl,
                  group.path,
                  multiscale,
                  first.path,
                  caches,
                )

          if (multiscale === undefined || array === undefined) {
            throw new Error(
              `The BigDataViewer OME-Zarr folder has no full-resolution level for setup ${setup.id.toString()}.`,
            )
          }

          const [chunkZ = 1, chunkY = 1, chunkX = 1] = array.chunks.slice(-3)
          const info: BdvSetupInfo = {
            resolutions: bdvZarrResolutions(multiscale),
            subdivisions: [[chunkX, chunkY, chunkZ]],
            dataType: bdvZarrDataTypeName(array.dtype),
          }

          return [setup.id, info] as const
        }),
      ),
    )
    const groups = groupSetups(
      spim,
      setupInfo,
      notices,
      displays?.settings ?? new Map(),
      {
        placeTiles: false,
      },
    )

    return new BdvDataset({
      xmlUrl,
      spim,
      main: undefined,
      mainUrl: zarrUrl,
      zarr: { url: zarrUrl, caches },
      setupInfo,
      groups,
      notices,
      datasetOptions: options,
    })
  }

  // A view's multiscale image; undefined for a view the XML or the folder
  // does not have.
  private async zarrView(
    timepoint: number,
    setup: number,
  ): Promise<
    | {
        readonly path: string
        readonly indices: readonly number[]
        readonly multiscale: BdvZarrMultiscale
      }
    | undefined
  > {
    const group = this.spim.zarr?.groups.get(
      `${timepoint.toString()}:${setup.toString()}`,
    )

    if (
      group === undefined ||
      this.spim.missingViews.has(`${timepoint.toString()}:${setup.toString()}`)
    ) {
      return undefined
    }

    const multiscale = await readZarrGroup(
      this.storeFetcher(),
      this.zarrUrl ?? '',
      group.path,
      this.zarrCaches,
      true,
    )
    return multiscale === undefined ? undefined : { ...group, multiscale }
  }

  // A view's level array; undefined where the view or level is missing.
  private async zarrLevel(
    timepoint: number,
    setup: number,
    level: number,
  ): Promise<
    | {
        readonly path: string
        readonly levelPath: string
        readonly indices: readonly number[]
        readonly multiscale: BdvZarrMultiscale
        readonly array: BdvZarrArray
      }
    | undefined
  > {
    const view = await this.zarrView(timepoint, setup)
    const levelPath = view?.multiscale.levels[level]?.path

    if (view === undefined || levelPath === undefined) {
      return undefined
    }

    const array = await readZarrArray(
      this.storeFetcher(),
      this.zarrUrl ?? '',
      view.path,
      view.multiscale,
      levelPath,
      this.zarrCaches,
    )
    return array === undefined ? undefined : { ...view, levelPath, array }
  }

  // An OME-Zarr chunk of a view as it is stored; undefined for a view, level
  // or chunk the folder does not have. A view whose array decodes otherwise
  // than the image's first is an error.
  async zarrChunk(
    timepoint: number,
    setup: number,
    level: number,
    expected: BdvZarrArray,
    chunk: readonly [number, number, number],
  ): Promise<Uint8Array | undefined> {
    const found = await this.zarrLevel(timepoint, setup, level)

    if (found === undefined) {
      return undefined
    }

    const where = `${found.path}/${found.levelPath}`

    if (!sameBdvZarrEncoding(found.array, expected)) {
      throw new Error(
        `The OME-Zarr array ${where} is stored differently from the first view's (its type, chunks or compression), which the viewer cannot show together.`,
      )
    }

    const key = bdvZarrChunkKey({
      axes: found.multiscale.axes,
      array: found.array,
      indices: found.indices,
      chunk,
      where,
    })
    const url = `${this.zarrUrl ?? ''}${encodeStorePath(where)}/${key}`
    const response = await this.storeFetcher()(url)

    if (isMissingFile(response)) {
      return undefined
    }

    if (!response.ok) {
      throw new Error(`${url} could not be read (HTTP ${response.status.toString()}).`)
    }

    return new Uint8Array(await response.arrayBuffer())
  }

  // An N5 level's attributes; undefined where the folder has none.
  n5Level(
    timepoint: number,
    setup: number,
    level: number,
  ): Promise<BdvN5Level | undefined> {
    const key = `${timepoint.toString()}:${setup.toString()}:${level.toString()}`
    const known = this.n5Levels.get(key)

    if (known !== undefined) {
      return known
    }

    const path = `setup${setup.toString()}/timepoint${timepoint.toString()}/s${level.toString()}`
    const promise = (async () => {
      if (this.spim.missingViews.has(`${timepoint.toString()}:${setup.toString()}`)) {
        return undefined
      }

      const attributes = await readStoreJson(
        this.storeFetcher(),
        `${this.n5Url ?? ''}${path}/attributes.json`,
        true,
      )
      return attributes === undefined ? undefined : parseBdvN5Level(attributes, path)
    })()

    this.n5Levels.set(key, promise)
    promise.catch(() => this.n5Levels.delete(key))
    return promise
  }

  // An N5 block's file, in the envelope that names its view's compression;
  // undefined for a view the folder does not have or a block never written.
  async n5Block(
    timepoint: number,
    setup: number,
    level: number,
    block: readonly [number, number, number],
  ): Promise<Uint8Array | undefined> {
    const attributes = await this.n5Level(timepoint, setup, level)

    if (attributes === undefined) {
      return undefined
    }

    const url = `${this.n5Url ?? ''}${bdvN5BlockPath(setup, timepoint, level, block)}`
    const response = await this.storeFetcher()(url)

    if (isMissingFile(response)) {
      return undefined
    }

    if (!response.ok) {
      throw new Error(`${url} could not be read (HTTP ${response.status.toString()}).`)
    }

    return encodeBdvN5Envelope(
      attributes.compression,
      new Uint8Array(await response.arrayBuffer()),
    )
  }

  private storeFetcher(): typeof fetch {
    return retryingFetch(
      this.options.fetcher === undefined ? {} : { fetcher: this.options.fetcher },
    )
  }

  // The cells of a view at a level, from the main file or the partition that
  // holds it; undefined for a view the files do not have.
  cells(timepoint: number, setup: number, level: number): Promise<BdvCells | undefined> {
    const key = `${timepoint.toString()}:${setup.toString()}:${level.toString()}`
    const known = this.cellsByView.get(key)

    if (known !== undefined) {
      return known
    }

    const promise = (async (): Promise<BdvCells | undefined> => {
      if (this.spim.missingViews.has(`${timepoint.toString()}:${setup.toString()}`)) {
        return undefined
      }

      const place = this.viewPlace(timepoint, setup)
      const file = await place.file
      const dataset = await file.dataset(
        `t${pad(place.timepoint, 5)}/s${pad(place.setup, 2)}/${level.toString()}/cells`,
      )
      return dataset === undefined ? undefined : { file, dataset }
    })()

    this.cellsByView.set(key, promise)
    promise.catch(() => this.cellsByView.delete(key))
    return promise
  }

  private viewPlace(
    timepoint: number,
    setup: number,
  ): {
    readonly file: Promise<Hdf5File>
    readonly timepoint: number
    readonly setup: number
  } {
    for (const partition of this.spim.partitions) {
      const t = partition.timepoints.indexOf(timepoint)
      const s = partition.setups.indexOf(setup)

      if (t < 0 || s < 0) {
        continue
      }

      const url = resolveBdvPath(
        this.xmlUrl,
        this.spim,
        partition.path,
        partition.pathType,
        [],
      )
      let file = this.partitionFiles.get(url)

      if (file === undefined) {
        file = Hdf5File.open(createHdf5HttpSource(url, sourceOptions(this.options)))
        this.partitionFiles.set(url, file)
        file.catch(() => this.partitionFiles.delete(url))
      }

      return {
        file,
        timepoint: partition.timepointsMapped[t] ?? timepoint,
        setup: partition.setupsMapped[s] ?? setup,
      }
    }

    if (this.main === undefined) {
      throw new Error('The BigDataViewer dataset has no HDF5 file.')
    }

    return { file: Promise.resolve(this.main), timepoint, setup }
  }

  // The levels and data type of an image, from the first view the files hold.
  layout(groupIndex: number): Promise<BdvGroupLayout> {
    const known = this.layouts.get(groupIndex)

    if (known !== undefined) {
      return known
    }

    const promise = this.readLayout(groupIndex)
    this.layouts.set(groupIndex, promise)
    promise.catch(() => this.layouts.delete(groupIndex))
    return promise
  }

  private async readLayout(groupIndex: number): Promise<BdvGroupLayout> {
    if (this.n5Url !== undefined) {
      return this.readN5Layout(groupIndex)
    }

    if (this.zarrUrl !== undefined) {
      return this.readZarrLayout(groupIndex)
    }

    const group = this.requireGroup(groupIndex)
    const firstSetup = group.setupIds[0]
    const info = firstSetup === undefined ? undefined : this.setupInfo.get(firstSetup)

    if (firstSetup === undefined || info === undefined) {
      throw new Error('The BigDataViewer image has no setups.')
    }

    const view = await this.firstView(group)

    if (view === undefined) {
      throw new Error('The BigDataViewer HDF5 file holds none of the image’s views.')
    }

    const levels = await Promise.all(
      info.resolutions.map(async (factors, level) => {
        const cells = await this.cells(view.timepoint, view.setup, level)

        if (cells === undefined) {
          return undefined
        }

        return { factors, cells }
      }),
    )
    // Levels stop at the first the file does not have.
    const missing = levels.findIndex((level) => level === undefined)
    const present = missing < 0 ? levels : levels.slice(0, missing)
    const first = present[0]

    if (first === undefined) {
      throw new Error('The BigDataViewer HDF5 file has no full-resolution level.')
    }

    const { dtype, elementSize } = zarrDataType(first.cells.dataset, info.dataType)

    return {
      dtype,
      elementSize,
      levels: present.flatMap((level) => {
        if (level === undefined) {
          return []
        }

        const { dataset } = level.cells
        assertReadableCells(dataset)
        const [z = 1, y = 1, x = 1] = dataset.shape
        const tileShape: [number, number, number] = [z, y, x]
        const fileChunk =
          dataset.layout.kind === 'chunked' ? dataset.layout.chunkDims : [z, y, x]
        const mosaic =
          group.mosaic === undefined
            ? undefined
            : bdvMosaicLevel({
                offsets: group.mosaic.offsets,
                tileShape,
                factors: level.factors,
              })
        const shape = mosaic?.shape ?? tileShape

        return [
          {
            factors: level.factors,
            shape,
            chunk: arrayChunk(
              shape,
              [fileChunk[0] ?? 1, fileChunk[1] ?? 1, fileChunk[2] ?? 1],
              elementSize,
            ),
            ...(mosaic === undefined ? {} : { tileShape, tileOffsets: mosaic.offsets }),
          },
        ]
      }),
    }
  }

  // An N5 image's levels: each level's dataset at the first view the folder
  // holds, its blocks as array chunks.
  private async readN5Layout(groupIndex: number): Promise<BdvGroupLayout> {
    const group = this.requireGroup(groupIndex)
    const firstSetup = group.setupIds[0]
    const info = firstSetup === undefined ? undefined : this.setupInfo.get(firstSetup)

    if (firstSetup === undefined || info === undefined) {
      throw new Error('The BigDataViewer image has no setups.')
    }

    const candidates = this.timepoints
      .slice(0, 4)
      .flatMap((timepoint) => group.setupIds.map((setup) => ({ timepoint, setup })))
      .slice(0, 16)
    let view: { readonly timepoint: number; readonly setup: number } | undefined

    for (const candidate of candidates) {
      if ((await this.n5Level(candidate.timepoint, candidate.setup, 0)) !== undefined) {
        view = candidate
        break
      }
    }

    if (view === undefined) {
      throw new Error('The BigDataViewer N5 folder holds none of the image’s views.')
    }

    const found = view
    const levels = await Promise.all(
      info.resolutions.map((_factors, level) =>
        this.n5Level(found.timepoint, found.setup, level),
      ),
    )
    // Levels stop at the first the folder does not have.
    const missing = levels.findIndex((level) => level === undefined)
    const present = (missing < 0 ? levels : levels.slice(0, missing)).flatMap((level) =>
      level === undefined ? [] : [level],
    )
    const first = present[0]

    if (first === undefined) {
      throw new Error('The BigDataViewer N5 folder has no full-resolution level.')
    }

    const { dtype, size } = bdvN5DataType(first.dataType)

    return {
      dtype,
      elementSize: size,
      levels: present.map((level, index) => ({
        factors: info.resolutions[index] ?? [1, 1, 1],
        shape: level.shape,
        chunk: level.blockShape,
        n5: true as const,
      })),
    }
  }

  // An OME-Zarr image's levels: each level's array at the first view the
  // folder holds, its chunks as array chunks.
  private async readZarrLayout(groupIndex: number): Promise<BdvGroupLayout> {
    const group = this.requireGroup(groupIndex)
    const firstSetup = group.setupIds[0]
    const info = firstSetup === undefined ? undefined : this.setupInfo.get(firstSetup)

    if (firstSetup === undefined || info === undefined) {
      throw new Error('The BigDataViewer image has no setups.')
    }

    const candidates = this.timepoints
      .slice(0, 4)
      .flatMap((timepoint) => group.setupIds.map((setup) => ({ timepoint, setup })))
      .slice(0, 16)
    let view: { readonly timepoint: number; readonly setup: number } | undefined

    for (const candidate of candidates) {
      if ((await this.zarrLevel(candidate.timepoint, candidate.setup, 0)) !== undefined) {
        view = candidate
        break
      }
    }

    if (view === undefined) {
      throw new Error(
        'The BigDataViewer OME-Zarr folder holds none of the image’s views.',
      )
    }

    const found = view
    const levels = await Promise.all(
      info.resolutions.map((_factors, level) =>
        this.zarrLevel(found.timepoint, found.setup, level),
      ),
    )
    // Levels stop at the first the folder does not have.
    const missing = levels.findIndex((level) => level === undefined)
    const present = (missing < 0 ? levels : levels.slice(0, missing)).flatMap((level) =>
      level === undefined ? [] : [level.array],
    )
    const first = present[0]

    if (first === undefined) {
      throw new Error('The BigDataViewer OME-Zarr folder has no full-resolution level.')
    }

    const stored = present.find((array) => array.dtype !== first.dtype)

    if (stored !== undefined) {
      throw new Error(
        `The BigDataViewer OME-Zarr levels store ${first.dtype} and ${stored.dtype} samples; the viewer reads levels of one type.`,
      )
    }

    return {
      dtype: first.dtype,
      elementSize: first.elementSize,
      levels: present.map((array, index) => {
        const [depth = 1, height = 1, width = 1] = array.shape.slice(-3)
        const [chunkZ = 1, chunkY = 1, chunkX = 1] = array.chunks.slice(-3)

        return {
          factors: info.resolutions[index] ?? [1, 1, 1],
          shape: [depth, height, width],
          chunk: [chunkZ, chunkY, chunkX],
          zarr: array,
        }
      }),
    }
  }

  private async firstView(
    group: BdvImageGroup,
  ): Promise<{ readonly timepoint: number; readonly setup: number } | undefined> {
    // The first timepoint's setups first, then later timepoints; a few tries.
    const candidates = this.timepoints
      .slice(0, 4)
      .flatMap((timepoint) => group.setupIds.map((setup) => ({ timepoint, setup })))

    for (const candidate of candidates.slice(0, 16)) {
      if ((await this.cells(candidate.timepoint, candidate.setup, 0)) !== undefined) {
        return candidate
      }
    }

    return undefined
  }

  private requireGroup(index: number): BdvImageGroup {
    const group = this.groups[index]

    if (group === undefined) {
      throw new Error(`The BigDataViewer dataset has no image ${index.toString()}.`)
    }

    return group
  }

  // The image as a Zarr v2 store holding one OME-Zarr multiscale image.
  async store(groupIndex: number): Promise<zarr.AsyncReadable> {
    const group = this.requireGroup(groupIndex)
    const layout = await this.layout(groupIndex)
    return new BdvGroupStore(this, group, layout)
  }

  get mainFileUrl(): string {
    return this.mainUrl
  }
}

// The image loader formats BigDataViewer reads N5 with: a folder beside the
// XML, and the same named by a URI (`bdv.n5.cloud`).
const BDV_N5_FORMATS: ReadonlySet<string> = new Set(['bdv.n5', 'bdv.n5.cloud'])

// The image loader format of BigStitcher's OME-Zarr datasets.
const BDV_ZARR_FORMAT = 'bdv.multimg.zarr'

function unreadLoaderMessage(format: string): string {
  return `This BigDataViewer dataset stores its images as "${format}"; HDF5 (bdv.hdf5), N5 (bdv.n5, bdv.n5.cloud) and OME-Zarr (bdv.multimg.zarr) are read.`
}

// A host's answer for a file it does not have: 404, or S3's 403.
function isMissingFile(response: Response): boolean {
  return response.status === 404 || response.status === 403
}

// An N5 or Zarr group's or array's metadata; undefined for one the host does
// not have, when `optional`.
async function readStoreJson(
  fetcher: typeof fetch,
  url: string,
  optional = false,
): Promise<unknown> {
  const response = await fetcher(url)

  if (optional && isMissingFile(response)) {
    return undefined
  }

  if (!response.ok) {
    throw new Error(`${url} could not be read (HTTP ${response.status.toString()}).`)
  }

  return JSON.parse(new TextDecoder().decode(await response.arrayBuffer())) as unknown
}

interface BdvZarrCaches {
  // By group path: its multiscale image, or undefined where it is missing.
  readonly groups: Map<string, Promise<BdvZarrMultiscale | undefined>>
  // By `${group}/${level}`: the level's array.
  readonly arrays: Map<string, Promise<BdvZarrArray | undefined>>
}

// A Zarr path's parts, encoded for a URL.
function encodeStorePath(path: string): string {
  return path
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .map(encodeURIComponent)
    .join('/')
}

// A view group's multiscale image, read once per group; undefined for a
// group the folder does not have, when `optional`.
function readZarrGroup(
  fetcher: typeof fetch,
  zarrUrl: string,
  path: string,
  caches: BdvZarrCaches,
  optional: boolean,
): Promise<BdvZarrMultiscale | undefined> {
  const known = caches.groups.get(path)

  if (known !== undefined) {
    return known
  }

  const promise = (async () => {
    const attributes = await readStoreJson(
      fetcher,
      `${zarrUrl}${encodeStorePath(path)}/.zattrs`,
      optional,
    )
    return attributes === undefined ? undefined : parseBdvZarrMultiscale(attributes, path)
  })()

  caches.groups.set(path, promise)
  promise.catch(() => caches.groups.delete(path))
  return promise
}

// A level's array, read once; undefined for a level the folder does not have.
function readZarrArray(
  fetcher: typeof fetch,
  zarrUrl: string,
  groupPath: string,
  multiscale: BdvZarrMultiscale,
  levelPath: string,
  caches: BdvZarrCaches,
): Promise<BdvZarrArray | undefined> {
  const where = `${groupPath}/${levelPath}`
  const known = caches.arrays.get(where)

  if (known !== undefined) {
    return known
  }

  const promise = (async () => {
    const metadata = await readStoreJson(
      fetcher,
      `${zarrUrl}${encodeStorePath(where)}/.zarray`,
      true,
    )
    return metadata === undefined
      ? undefined
      : parseBdvZarrArray(metadata, multiscale.axes, where)
  })()

  caches.arrays.set(where, promise)
  promise.catch(() => caches.arrays.delete(where))
  return promise
}

// A setup's levels and data type from its N5 group's attributes: the
// downsampling factors (x, y, z) of each level and its block size.
function n5SetupInfo(attributes: unknown, setup: number): BdvSetupInfo {
  const record =
    typeof attributes === 'object' && attributes !== null
      ? (attributes as Record<string, unknown>)
      : {}
  const triples = (value: unknown) =>
    Array.isArray(value)
      ? value.flatMap((entry) =>
          Array.isArray(entry) &&
          entry.length === 3 &&
          entry.every((item) => typeof item === 'number' && item > 0)
            ? [[entry[0], entry[1], entry[2]] as [number, number, number]]
            : [],
        )
      : []
  const resolutions = triples(record.downsamplingFactors)
  const blockSize = triples([record.blockSize])

  if (resolutions.length === 0) {
    throw new Error(
      `The BigDataViewer N5 folder gives no downsampling factors for setup ${setup.toString()}.`,
    )
  }

  return {
    resolutions,
    subdivisions: blockSize,
    ...(typeof record.dataType === 'string' ? { dataType: record.dataType } : {}),
  }
}

// The display settings BigDataViewer saved beside the XML, by setup; none
// when there are none. A host's 403 for a missing file (S3) or 404 is none;
// another failure, or settings that cannot be read, is a notice.
async function readBdvSettings(
  xmlUrl: string,
  fetcher: typeof fetch,
  notices: BdvNotice[],
): Promise<ReadonlyMap<number, BdvSetupDisplay>> {
  const url = bdvSettingsUrl(xmlUrl)

  if (url === undefined) {
    return new Map()
  }

  const name = urlFileName(url)

  try {
    const response = await fetcher(url)

    if (response.status === 403 || response.status === 404) {
      return new Map()
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status.toString()}`)
    }

    return parseBdvSettingsXml(new TextDecoder().decode(await response.arrayBuffer()))
  } catch (error) {
    notices.push({
      key: 'settings',
      message: `${name} could not be read (${error instanceof Error ? error.message : String(error)}), so channels take the default colours and ranges.`,
    })
    return new Map()
  }
}

// --- Setups and images --------------------------------------------------------

interface BdvSetupInfo {
  readonly resolutions: readonly (readonly [number, number, number])[]
  readonly subdivisions: readonly (readonly [number, number, number])[]
  // From the setup group's `dataType` attribute; undefined for BDV's legacy
  // files, whose int16 cells hold uint16 values.
  readonly dataType?: string
}

async function readSetupInfo(file: Hdf5File, setup: BdvViewSetup): Promise<BdvSetupInfo> {
  const group = `s${pad(setup.id, 2)}`
  const [resolutions, subdivisions, dataType] = await Promise.all([
    file.dataset(`${group}/resolutions`),
    file.dataset(`${group}/subdivisions`),
    file.stringAttribute(group, 'dataType'),
  ])

  if (resolutions === undefined) {
    throw new Error(
      `The BigDataViewer HDF5 file has no ${group}/resolutions for setup ${setup.id.toString()}.`,
    )
  }

  const triples = (values: readonly number[]) =>
    Array.from({ length: Math.floor(values.length / 3) }, (_value, index) => {
      const triple: readonly [number, number, number] = [
        values[index * 3] ?? 1,
        values[index * 3 + 1] ?? 1,
        values[index * 3 + 2] ?? 1,
      ]
      return triple
    })

  return {
    resolutions: triples(await file.readNumbers(resolutions)),
    subdivisions:
      subdivisions === undefined ? [] : triples(await file.readNumbers(subdivisions)),
    ...(dataType === undefined || dataType === '' ? {} : { dataType }),
  }
}

function groupSetups(
  spim: BdvSpimData,
  setupInfo: ReadonlyMap<number, BdvSetupInfo>,
  notices: BdvNotice[],
  displays: ReadonlyMap<number, BdvSetupDisplay>,
  options: { readonly placeTiles: boolean } = { placeTiles: true },
): readonly BdvImageGroup[] {
  const byKey = new Map<string, BdvViewSetup[]>()

  for (const setup of [...spim.setups].sort((left, right) => left.id - right.id)) {
    const info = setupInfo.get(setup.id)
    const key = JSON.stringify([
      setup.size,
      setup.voxelSize,
      info?.resolutions,
      info?.subdivisions,
      info?.dataType,
    ])
    const list = byKey.get(key) ?? []
    list.push(setup)
    byKey.set(key, list)
  }

  return [...byKey.values()].map((setups, index) =>
    imageGroup(spim, setups, index, notices, displays, options.placeTiles),
  )
}

function imageGroup(
  spim: BdvSpimData,
  setups: readonly BdvViewSetup[],
  index: number,
  notices: BdvNotice[],
  displays: ReadonlyMap<number, BdvSetupDisplay>,
  placeTiles: boolean,
): BdvImageGroup {
  const channelIds = distinct(setups.map((setup) => setup.attributes.get('channel')))
  const variedAttributes = [
    ...new Set(setups.flatMap((setup) => [...setup.attributes.keys()])),
  ]
    .filter((name) => name !== 'channel')
    .filter(
      (name) => distinct(setups.map((setup) => setup.attributes.get(name))).length > 1,
    )
    .sort(
      (left, right) =>
        attributeRank(left) - attributeRank(right) || left.localeCompare(right),
    )
  // Tiles whose registrations at the first timepoint only shift them are one
  // image; the other attributes stay views.
  const firstTimepoint = spim.timepoints[0] ?? 0
  const registered =
    placeTiles && variedAttributes.includes('tile')
      ? bdvTilePlacement(
          new Map(
            setups.map((setup) => [
              setup.id,
              spim.registrations.get(
                `${firstTimepoint.toString()}:${setup.id.toString()}`,
              ),
            ]),
          ),
        )
      : undefined
  // Tiles registered at one place (as a plain export leaves them) stay views.
  const tileCorners = new Map(
    setups.map((setup) => {
      const offset = registered?.offsets.get(setup.id)
      return [
        setup.attributes.get('tile'),
        `${String(offset?.x)},${String(offset?.y)},${String(offset?.z)}`,
      ]
    }),
  )
  const placement =
    registered !== undefined && new Set(tileCorners.values()).size === tileCorners.size
      ? registered
      : undefined
  const viewAttributes =
    placement === undefined
      ? variedAttributes
      : variedAttributes.filter((name) => name !== 'tile')
  // Setups without a channel attribute are each their own channel.
  const channelOf = (setup: BdvViewSetup) =>
    channelIds.length === 1 && channelIds[0] === undefined
      ? String(setup.id)
      : String(setup.attributes.get('channel'))
  const viewOf = (setup: BdvViewSetup) =>
    JSON.stringify(viewAttributes.map((name) => setup.attributes.get(name) ?? null))
  const channelKeys = distinctStrings(setups.map(channelOf))
  const viewKeys = distinctStrings(setups.map(viewOf)).sort(compareViewKeys)
  const setupsOf = (view: string, channel: string) =>
    setups
      .filter((setup) => viewOf(setup) === view && channelOf(setup) === channel)
      .sort(
        (left, right) =>
          (left.attributes.get('tile') ?? left.id) -
            (right.attributes.get('tile') ?? right.id) || left.id - right.id,
      )
      .map((setup) => setup.id)
  const grid = viewKeys.map((view) =>
    channelKeys.map((channel) => setupsOf(view, channel)[0]),
  )
  const channels = channelKeys.map((key) => {
    const display = displays.get(
      setups.find((setup) => channelOf(setup) === key)?.id ?? Number.NaN,
    )

    return {
      name: channelName(
        spim,
        setups,
        key,
        channelIds[0] === undefined && channelIds.length === 1,
      ),
      ...(display?.color === undefined ? {} : { color: display.color }),
      ...(display?.min === undefined ||
      display.max === undefined ||
      !(display.max > display.min)
        ? {}
        : { window: { min: display.min, max: display.max } }),
    }
  })

  if (placement !== undefined) {
    const tiles = distinct(setups.map((setup) => setup.attributes.get('tile'))).length

    notices.push({
      key: `mosaic:${index.toString()}`,
      message: `The dataset's ${tiles.toString()} tiles are placed where their registrations put them, a later tile over an earlier one where they overlap.`,
    })
  }
  const viewNames = viewKeys.map((key) => {
    const values = JSON.parse(key) as (number | null)[]
    return viewAttributes
      .map((name, position) => {
        const value = values[position]
        const valueName =
          value === null || value === undefined
            ? '–'
            : (spim.attributeNames.get(name)?.get(value) ?? String(value))
        return `${VIEW_ATTRIBUTE_LABELS[name] ?? name} ${valueName}`
      })
      .join(', ')
  })
  const first = setups[0]
  const voxel = first?.voxelSize
  const micrometersPerUnit =
    voxel === undefined ? undefined : micrometersPerLengthUnit(voxel.unit)

  if (voxel !== undefined && micrometersPerUnit === undefined) {
    notices.push({
      key: `unit:${voxel.unit}`,
      message: `The XML gives voxel sizes in "${voxel.unit}", which is not a length unit, so the scale bar counts voxels.`,
    })
  }

  return {
    index,
    label: channels.map((channel) => channel.name).join(', '),
    setupIds: setups.map((setup) => setup.id),
    channels,
    viewNames,
    viewNoun: viewNoun(viewAttributes),
    grid,
    ...(placement === undefined
      ? {}
      : {
          mosaic: {
            tiles: viewKeys.map((view) =>
              channelKeys.map((channel) => setupsOf(view, channel)),
            ),
            offsets: placement.offsets,
          },
        }),
    ...(voxel === undefined || micrometersPerUnit === undefined
      ? {}
      : {
          voxelMicrometers: [
            voxel.size[0] * micrometersPerUnit,
            voxel.size[1] * micrometersPerUnit,
            voxel.size[2] * micrometersPerUnit,
          ],
        }),
  }
}

// A channel's name: the channel attribute's name, or the setup's own name
// where the attribute only numbers it.
function channelName(
  spim: BdvSpimData,
  setups: readonly BdvViewSetup[],
  key: string,
  bySetup: boolean,
): string {
  if (bySetup) {
    const setup = setups.find((candidate) => String(candidate.id) === key)
    return setup?.name ?? `Setup ${key}`
  }

  const attributeName = spim.attributeNames.get('channel')?.get(Number(key))

  if (attributeName !== undefined && !/^\d+$/.test(attributeName)) {
    return attributeName
  }

  const names = distinctStrings(
    setups
      .filter((setup) => String(setup.attributes.get('channel')) === key)
      .map((setup) => setup.name ?? ''),
  )
  const only = names.length === 1 ? names[0] : undefined

  return only !== undefined && only !== '' && !/^\d+$/.test(only)
    ? only
    : `Channel ${attributeName ?? key}`
}

function viewNoun(viewAttributes: readonly string[]): ImagePyramidPositionNoun {
  const [only] = viewAttributes
  const plural = only === undefined ? undefined : VIEW_ATTRIBUTE_PLURALS[only]

  return viewAttributes.length === 1 && only !== undefined && plural !== undefined
    ? { singular: only, plural }
    : { singular: 'view', plural: 'views' }
}

function attributeRank(name: string): number {
  const rank = VIEW_ATTRIBUTE_ORDER.indexOf(name)
  return rank < 0 ? VIEW_ATTRIBUTE_ORDER.length : rank
}

function compareViewKeys(left: string, right: string): number {
  const a = JSON.parse(left) as (number | null)[]
  const b = JSON.parse(right) as (number | null)[]

  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? -1) - (b[index] ?? -1)

    if (difference !== 0) {
      return difference
    }
  }

  return 0
}

function distinct<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

function distinctStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => {
    const a = Number(left)
    const b = Number(right)
    return Number.isFinite(a) && Number.isFinite(b) ? a - b : left.localeCompare(right)
  })
}

// --- Data types and chunks --------------------------------------------------------

const BDV_DATA_TYPES: Readonly<Record<string, string>> = {
  uint8: '|u1',
  int8: '|i1',
  uint16: '<u2',
  int16: '<i2',
  uint32: '<u4',
  int32: '<i4',
  float32: '<f4',
  float64: '<f8',
}

// The cells' type: the setup's `dataType` attribute where it has one, else
// BDV's legacy rule that int16 cells hold uint16 values, else the HDF5 type.
function zarrDataType(
  dataset: Hdf5Dataset,
  dataType: string | undefined,
): { readonly dtype: string; readonly elementSize: number } {
  const { datatype } = dataset

  if (datatype.kind !== 'integer' && datatype.kind !== 'float') {
    throw new Hdf5UnsupportedError(
      'BigDataViewer cells that are not numbers cannot be shown.',
    )
  }

  const fromFile =
    datatype.kind === 'float'
      ? `float${(datatype.size * 8).toString()}`
      : `${datatype.signed ? 'int' : 'uint'}${(datatype.size * 8).toString()}`
  const name = dataType ?? (fromFile === 'int16' ? 'uint16' : fromFile)
  const dtype = BDV_DATA_TYPES[name]

  if (dtype === undefined) {
    throw new Hdf5UnsupportedError(`BigDataViewer cells of type ${name} cannot be shown.`)
  }

  const elementSize = Number(/\d+$/.exec(dtype)?.[0] ?? '1')

  if (elementSize !== datatype.size) {
    throw new Error(
      `The BigDataViewer setup says its cells are ${name}, but the HDF5 file stores ${datatype.size.toString()}-byte values.`,
    )
  }

  return { dtype, elementSize }
}

function assertReadableCells(dataset: Hdf5Dataset): void {
  const { layout } = dataset

  if (dataset.shape.length !== 3) {
    throw new Hdf5UnsupportedError(`${dataset.path} is not three-dimensional.`)
  }

  if (layout.kind !== 'chunked') {
    throw new Hdf5UnsupportedError(`${dataset.path} is not stored in chunks.`)
  }

  if (layout.index?.kind === 'unsupported') {
    throw new Hdf5UnsupportedError(
      `${dataset.path} indexes its chunks with a ${layout.index.name}, which is not read yet.`,
    )
  }

  const unsupported = dataset.filters.find(
    (filter) => !SUPPORTED_HDF5_FILTERS.has(filter.id) && (filter.flags & 0x01) === 0,
  )

  if (unsupported !== undefined) {
    throw new Hdf5UnsupportedError(
      `${dataset.path} is compressed with ${hdf5FilterName(unsupported)}, which cannot be decoded.`,
    )
  }
}

// An array chunk: the file's chunk depth, and as many of its chunks across as
// keep it within TARGET_CHUNK_BYTES and MAX_CHUNK_SIDE pixels.
export function arrayChunk(
  shape: readonly [number, number, number],
  fileChunk: readonly [number, number, number],
  elementSize: number,
): [number, number, number] {
  const [depth, chunkHeight, chunkWidth] = fileChunk
  const planePixels = Math.max(
    chunkHeight * chunkWidth,
    Math.floor(TARGET_CHUNK_BYTES / Math.max(1, depth * elementSize)),
  )
  const side = Math.min(MAX_CHUNK_SIDE, Math.floor(Math.sqrt(planePixels)))
  const fit = (fileSize: number, levelSize: number) =>
    Math.min(
      Math.max(fileSize, Math.floor(side / fileSize) * fileSize),
      Math.ceil(levelSize / fileSize) * fileSize,
    )

  return [depth, fit(chunkHeight, shape[1]), fit(chunkWidth, shape[2])]
}

// --- The store ---------------------------------------------------------------------

const encoder = new TextEncoder()

class BdvGroupStore implements zarr.AsyncReadable {
  private readonly axes: readonly ('t' | 'p' | 'c')[]

  constructor(
    private readonly dataset: BdvDataset,
    private readonly group: BdvImageGroup,
    private readonly layout: BdvGroupLayout,
  ) {
    this.axes = [
      ...(dataset.timepoints.length > 1 ? (['t'] as const) : []),
      ...(group.viewNames.length > 1 ? (['p'] as const) : []),
      ...(group.channels.length > 1 ? (['c'] as const) : []),
    ]
  }

  async get(key: zarr.AbsolutePath): Promise<Uint8Array | undefined> {
    const parts = key.split('/').filter((part) => part !== '')

    if (parts.length === 1 && parts[0] === '.zgroup') {
      return json({ zarr_format: 2 })
    }

    if (parts.length === 1 && parts[0] === '.zattrs') {
      return json(this.attributes())
    }

    const [levelPart, name] = parts

    if (
      parts.length !== 2 ||
      levelPart === undefined ||
      name === undefined ||
      !/^\d+$/.test(levelPart)
    ) {
      return undefined
    }

    const level = this.layout.levels[Number(levelPart)]

    if (level === undefined) {
      return undefined
    }

    if (name === '.zarray') {
      return json(this.arrayMetadata(level))
    }

    if (!/^\d+(?:\.\d+)*$/.test(name)) {
      return undefined
    }

    return this.chunk(Number(levelPart), level, name.split('.').map(Number))
  }

  private shapeOf(level: BdvLevel): number[] {
    return [
      ...this.axes.map((axis) =>
        axis === 't'
          ? this.dataset.timepoints.length
          : axis === 'p'
            ? this.group.viewNames.length
            : this.group.channels.length,
      ),
      ...level.shape,
    ]
  }

  private arrayMetadata(level: BdvLevel): Record<string, unknown> {
    const shape = this.shapeOf(level)
    const chunks = [...this.axes.map(() => 1), ...level.chunk]

    if (level.zarr !== undefined) {
      // As the view arrays store it: their chunks of one time point and
      // channel hold the same bytes as this array's.
      return {
        zarr_format: 2,
        shape,
        chunks,
        dtype: this.layout.dtype,
        compressor: level.zarr.compressor,
        filters: level.zarr.filters,
        fill_value: level.zarr.fillValue,
        order: level.zarr.order,
        dimension_separator: '.',
      }
    }

    return {
      zarr_format: 2,
      shape,
      chunks,
      dtype: this.layout.dtype,
      compressor:
        level.n5 === undefined
          ? { id: BDV_CHUNK_CODEC }
          : {
              id: BDV_N5_CODEC,
              blockShape: level.chunk,
              elementSize: this.layout.elementSize,
            },
      filters: null,
      fill_value: 0,
      order: 'C',
      dimension_separator: '.',
    }
  }

  private attributes(): Record<string, unknown> {
    const voxel = this.group.voxelMicrometers
    const unit = voxel === undefined ? {} : { unit: 'micrometer' }

    return {
      multiscales: [
        {
          version: '0.4',
          name: this.group.label,
          axes: [
            ...this.axes.map((axis) =>
              axis === 't'
                ? { name: 't', type: 'time' }
                : axis === 'p'
                  ? { name: 'p', type: 'position' }
                  : { name: 'c', type: 'channel' },
            ),
            { name: 'z', type: 'space', ...unit },
            { name: 'y', type: 'space', ...unit },
            { name: 'x', type: 'space', ...unit },
          ],
          datasets: this.layout.levels.map((level, index) => ({
            path: index.toString(),
            coordinateTransformations: [
              {
                type: 'scale',
                scale: [
                  ...this.axes.map(() => 1),
                  (voxel?.[2] ?? 1) * level.factors[2],
                  (voxel?.[1] ?? 1) * level.factors[1],
                  (voxel?.[0] ?? 1) * level.factors[0],
                ],
              },
            ],
          })),
        },
      ],
      omero: {
        channels: this.group.channels.map((channel) => ({
          label: channel.name,
          active: true,
          ...(channel.color === undefined
            ? {}
            : {
                color: channel.color
                  .map((value) => value.toString(16).padStart(2, '0'))
                  .join(''),
              }),
          ...(channel.window === undefined
            ? {}
            : { window: { start: channel.window.min, end: channel.window.max } }),
        })),
      },
    }
  }

  private async chunk(
    levelIndex: number,
    level: BdvLevel,
    coords: readonly number[],
  ): Promise<Uint8Array | undefined> {
    const at = (axis: 't' | 'p' | 'c') => {
      const position = this.axes.indexOf(axis)
      return position < 0 ? 0 : (coords[position] ?? 0)
    }
    const [zChunk = 0, yChunk = 0, xChunk = 0] = coords.slice(this.axes.length)
    const setup = this.group.grid[at('p')]?.[at('c')]
    const timepoint = this.dataset.timepoints[at('t')]

    if (setup === undefined || timepoint === undefined) {
      return undefined
    }

    if (level.n5 !== undefined) {
      return this.dataset.n5Block(timepoint, setup, levelIndex, [zChunk, yChunk, xChunk])
    }

    if (level.zarr !== undefined) {
      return this.dataset.zarrChunk(timepoint, setup, levelIndex, level.zarr, [
        zChunk,
        yChunk,
        xChunk,
      ])
    }

    const tiles = this.group.mosaic?.tiles[at('p')]?.[at('c')]

    if (tiles !== undefined && level.tileShape !== undefined) {
      return this.mosaicChunk(levelIndex, level, timepoint, tiles, [
        zChunk * level.chunk[0],
        yChunk * level.chunk[1],
        xChunk * level.chunk[2],
      ])
    }

    const cells = await this.dataset.cells(timepoint, setup, levelIndex)

    if (cells === undefined) {
      return undefined
    }

    const { file, dataset } = cells
    const { layout } = dataset

    if (layout.kind !== 'chunked') {
      return undefined
    }

    const [fileDepth = 1, fileHeight = 1, fileWidth = 1] = layout.chunkDims
    const [depth, height, width] = level.chunk
    const [sizeZ = 0, sizeY = 0, sizeX = 0] = dataset.shape
    const origin = [zChunk * depth, yChunk * height, xChunk * width] as const
    const zRange = chunkRange(origin[0], depth, sizeZ, fileDepth)
    const yRange = chunkRange(origin[1], height, sizeY, fileHeight)
    const xRange = chunkRange(origin[2], width, sizeX, fileWidth)
    const fileCoords: [number, number, number][] = []

    for (let z = zRange[0]; z < zRange[1]; z += 1) {
      for (let y = yRange[0]; y < yRange[1]; y += 1) {
        for (let x = xRange[0]; x < xRange[1]; x += 1) {
          fileCoords.push([z, y, x])
        }
      }
    }

    const locations = await file.chunkLocations(dataset, fileCoords)
    const present = fileCoords.flatMap((chunk, index) => {
      const location = locations[index]
      return location === undefined ? [] : [{ chunk, location }]
    })

    if (present.length === 0) {
      return undefined
    }

    const stored = await file.readChunks(present.map((entry) => entry.location))
    const reachesEdge = (chunk: readonly [number, number, number]) =>
      (chunk[0] + 1) * fileDepth > sizeZ ||
      (chunk[1] + 1) * fileHeight > sizeY ||
      (chunk[2] + 1) * fileWidth > sizeX
    const header: BdvChunkBundleHeader = {
      shape: level.chunk,
      elementSize: this.layout.elementSize,
      bigEndian:
        (dataset.datatype.kind === 'integer' || dataset.datatype.kind === 'float') &&
        dataset.datatype.bigEndian,
      ...(dataset.fillValue === undefined ? {} : { fill: [...dataset.fillValue] }),
      chunk: [fileDepth, fileHeight, fileWidth],
      filters: dataset.filters.map((filter) => ({
        id: filter.id,
        ...(filter.name === undefined ? {} : { name: filter.name }),
        clientData: filter.clientData,
      })),
      entries: present.map(({ chunk, location }, index) => [
        chunk[0] * fileDepth - origin[0],
        chunk[1] * fileHeight - origin[1],
        chunk[2] * fileWidth - origin[2],
        location.filterMask,
        stored[index]?.byteLength ?? 0,
        layout.unfilteredEdgeChunks === true && reachesEdge(chunk) ? 1 : 0,
      ]),
    }

    return encodeBdvChunkBundle(header, stored)
  }

  // An array chunk of a mosaic: the file chunks of each tile under it, in
  // drawing order, so a later tile's are placed over an earlier one's. Every
  // tile of an image is stored alike (its chunk, filters and byte order).
  private async mosaicChunk(
    levelIndex: number,
    level: BdvLevel,
    timepoint: number,
    tiles: readonly number[],
    origin: readonly [number, number, number],
  ): Promise<Uint8Array | undefined> {
    const reads = await Promise.all(
      tiles.map(async (setup) => {
        const cells = await this.dataset.cells(timepoint, setup, levelIndex)

        if (cells === undefined || cells.dataset.layout.kind !== 'chunked') {
          return undefined
        }

        const { file, dataset } = cells
        const { layout } = dataset

        if (layout.kind !== 'chunked') {
          return undefined
        }

        const [fileDepth = 1, fileHeight = 1, fileWidth = 1] = layout.chunkDims
        const [sizeZ = 0, sizeY = 0, sizeX = 0] = dataset.shape
        const pieces = bdvTileChunks({
          offset: level.tileOffsets?.get(setup) ?? { x: 0, y: 0, z: 0 },
          tileShape: [sizeZ, sizeY, sizeX],
          fileChunk: [fileDepth, fileHeight, fileWidth],
          origin,
          size: level.chunk,
        })
        const locations = await file.chunkLocations(
          dataset,
          pieces.map((piece) => [...piece.chunk]),
        )
        const present = pieces.flatMap((piece, index) => {
          const location = locations[index]
          return location === undefined ? [] : [{ ...piece, location }]
        })
        const stored = await file.readChunks(present.map((entry) => entry.location))
        const reachesEdge = (chunk: readonly [number, number, number]) =>
          (chunk[0] + 1) * fileDepth > sizeZ ||
          (chunk[1] + 1) * fileHeight > sizeY ||
          (chunk[2] + 1) * fileWidth > sizeX

        return {
          dataset,
          stored,
          entries: present.map(
            ({ chunk, start, location }, index) =>
              [
                start[0],
                start[1],
                start[2],
                location.filterMask,
                stored[index]?.byteLength ?? 0,
                layout.unfilteredEdgeChunks === true && reachesEdge(chunk) ? 1 : 0,
              ] as const,
          ),
        }
      }),
    )
    const tileReads = reads.flatMap((read) =>
      read === undefined || read.entries.length === 0 ? [] : [read],
    )
    const first = tileReads[0]

    if (first === undefined) {
      return undefined
    }

    // Tiles must share their chunk, byte order and fill; their filters may
    // differ.
    const storage = (dataset: Hdf5Dataset) =>
      JSON.stringify([
        dataset.layout.kind === 'chunked' ? dataset.layout.chunkDims : [],
        dataset.datatype.kind === 'integer' || dataset.datatype.kind === 'float'
          ? dataset.datatype.bigEndian
          : false,
        dataset.fillValue,
      ])

    if (tileReads.some((read) => storage(read.dataset) !== storage(first.dataset))) {
      throw new Error(
        'The BigDataViewer tiles of this image are stored in chunks of different sizes or byte orders, so they cannot be drawn as one image.',
      )
    }

    const pipeline = (dataset: Hdf5Dataset) =>
      dataset.filters.map((filter) => ({
        id: filter.id,
        ...(filter.name === undefined ? {} : { name: filter.name }),
        clientData: filter.clientData,
      }))
    const { dataset } = first
    const filters = pipeline(dataset)
    const filterSets: ReturnType<typeof pipeline>[] = []
    const setOf = (tileDataset: Hdf5Dataset): number | undefined => {
      const own = pipeline(tileDataset)
      const key = JSON.stringify(own)

      if (key === JSON.stringify(filters)) {
        return undefined
      }

      const known = filterSets.findIndex((set) => JSON.stringify(set) === key)

      if (known >= 0) {
        return known
      }

      filterSets.push(own)
      return filterSets.length - 1
    }
    const entries = tileReads.flatMap((read) => {
      const set = setOf(read.dataset)
      return read.entries.map((entry) =>
        set === undefined ? entry : ([...entry, set] as const),
      )
    })
    const fileChunk = dataset.layout.kind === 'chunked' ? dataset.layout.chunkDims : []
    const header: BdvChunkBundleHeader = {
      shape: level.chunk,
      elementSize: this.layout.elementSize,
      bigEndian:
        (dataset.datatype.kind === 'integer' || dataset.datatype.kind === 'float') &&
        dataset.datatype.bigEndian,
      ...(dataset.fillValue === undefined ? {} : { fill: [...dataset.fillValue] }),
      chunk: [fileChunk[0] ?? 1, fileChunk[1] ?? 1, fileChunk[2] ?? 1],
      filters,
      ...(filterSets.length === 0 ? {} : { filterSets }),
      entries,
    }

    return encodeBdvChunkBundle(
      header,
      tileReads.flatMap((read) => read.stored),
    )
  }
}

// The file chunks along one axis under an array chunk, first and past-last.
function chunkRange(
  start: number,
  length: number,
  size: number,
  fileChunk: number,
): readonly [number, number] {
  const end = Math.min(start + length, size)
  return end <= start
    ? [0, 0]
    : [Math.floor(start / fileChunk), Math.floor((end - 1) / fileChunk) + 1]
}

function json(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value))
}

// --- Paths --------------------------------------------------------------------------

// The XML BigDataViewer writes beside an HDF5 file (`<name>.xml`), when it is
// there and names that file. Read without retries: most files opened by
// their `.h5` have none, and a host that hides its 404s (EBI) fails at once.
async function siblingXml(
  h5Url: string,
  options: BdvDatasetOptions,
): Promise<{ readonly url: string; readonly spim: BdvSpimData } | undefined> {
  try {
    const xmlUrl = resolveBdvPath(
      h5Url,
      { basePath: { path: '.', type: 'relative' } },
      urlFileName(h5Url).replace(/\.h5$/i, '.xml'),
      'relative',
      [],
    )
    const response = await (options.fetcher ?? fetch)(xmlUrl)

    if (!response.ok) {
      return undefined
    }

    const spim = parseBdvXml(
      decodeBdvXmlText(new Uint8Array(await response.arrayBuffer())),
    )

    return spim.imageLoaderFormat === 'bdv.hdf5' &&
      sameFile(bdvMainFileUrl(xmlUrl, spim), h5Url)
      ? { url: xmlUrl, spim }
      : undefined
  } catch {
    return undefined
  }
}

function sameFile(left: string, right: string): boolean {
  const withoutHash = (url: string) => {
    const parsed = new URL(url)
    parsed.hash = ''
    return parsed.toString()
  }

  return withoutHash(left) === withoutHash(right)
}

// The URL of the HDF5 file the XML names (an N5 folder's `attributes.json`, an
// OME-Zarr dataset's first view's `.zattrs`), for checks that read nothing else.
export function bdvMainFileUrl(xmlUrl: string, spim: BdvSpimData): string {
  if (BDV_N5_FORMATS.has(spim.imageLoaderFormat) && spim.n5 !== undefined) {
    const folder = resolveBdvPath(xmlUrl, spim, spim.n5.path, spim.n5.type, [])
    return `${folder.endsWith('/') ? folder : `${folder}/`}attributes.json`
  }

  const zarrGroup = [...(spim.zarr?.groups.values() ?? [])][0]

  if (
    spim.imageLoaderFormat === BDV_ZARR_FORMAT &&
    spim.zarr !== undefined &&
    zarrGroup !== undefined
  ) {
    const folder = resolveBdvPath(xmlUrl, spim, spim.zarr.path, spim.zarr.type, [])
    return `${folder.endsWith('/') ? folder : `${folder}/`}${encodeStorePath(zarrGroup.path)}/.zattrs`
  }

  if (spim.imageLoaderFormat !== 'bdv.hdf5' || spim.hdf5 === undefined) {
    throw new Hdf5UnsupportedError(unreadLoaderMessage(spim.imageLoaderFormat))
  }

  return resolveBdvPath(xmlUrl, spim, spim.hdf5.path, spim.hdf5.type, [])
}

// The URL of a file the XML names. Paths are relative to the base path, which
// is relative to the XML; beside a Zenodo file's `…/files/<name>/content` lies
// `…/files/<other>/content`. An absolute path is a path on the writer's disk,
// which cannot be read over HTTP: its file name is looked for beside the XML.
// The name comes from the file, so, as for OME companion files, it must
// resolve to an http(s) address on the XML's own host.
export function resolveBdvPath(
  xmlUrl: string,
  spim: Pick<BdvSpimData, 'basePath'>,
  path: string,
  type: 'relative' | 'absolute',
  notices: BdvNotice[],
): string {
  const zenodoPath = zenodoFilePath(xmlUrl)
  const xmlFolder = new URL(
    '.',
    zenodoPath === null ? xmlUrl : new URL(zenodoPath, xmlUrl),
  )
  let resolved: URL

  if (
    type === 'absolute' ||
    spim.basePath.type === 'absolute' ||
    /^[a-z]:[\\/]|^\//i.test(path)
  ) {
    const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
    notices.push({
      key: `absolute-path:${path}`,
      message: `The XML names its HDF5 file by a path on another computer (${path}), so ${name} is read from beside the XML.`,
    })
    resolved = new URL(encodePath(name), xmlFolder)
  } else {
    const base = spim.basePath.path === '' ? '.' : spim.basePath.path
    const baseFolder = new URL(`${encodePath(base.replace(/\/*$/, ''))}/`, xmlFolder)
    resolved = new URL(encodePath(path), baseFolder)
  }

  if (zenodoPath !== null) {
    resolved.pathname = `${resolved.pathname}/content`
  }

  if (
    (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') ||
    resolved.origin !== new URL(xmlUrl).origin
  ) {
    throw new Error(
      `The BigDataViewer XML names "${path}", which is not read: its files must be on the XML's own host (${new URL(xmlUrl).origin}).`,
    )
  }

  return resolved.toString()
}

function encodePath(path: string): string {
  return path
    .split(/[\\/]/)
    .map((part) => (part === '.' || part === '..' ? part : encodeURIComponent(part)))
    .join('/')
}

function pad(value: number, width: number): string {
  return value.toString().padStart(width, '0')
}

function sourceOptions(options: BdvDatasetOptions) {
  return {
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    ...(options.byteRangeCache === undefined
      ? {}
      : { byteRangeCache: options.byteRangeCache }),
  }
}
