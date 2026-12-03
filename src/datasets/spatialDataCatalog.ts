import * as zarr from 'zarrita'
import {
  affineScale,
  axisPermutingAffine,
  isInvertibleAffine,
  readElementCoordinateTransforms,
  type Affine2D,
  type SpatialDataCoordinateTransform,
} from './spatialDataTransforms'
import { isIcechunkUrl } from '../zarr/icechunkUrl'
import { visiumHdBinMicrometers } from './spatialDataUnits'
import type { ZippedZarrStore } from '../zarr/zarrZipStore'
import { isZarrZipUrl } from '../zarr/zarrZipUrl'
import {
  consolidatedZarrStore,
  createZarrFetchStore,
  readConsolidatedZarrMetadata,
  type ConsolidatedZarrStore,
} from '../zarr/zarrStores'

export type SpatialDataElementKind = 'images' | 'labels' | 'points' | 'shapes' | 'tables'

export interface SpatialDataNode {
  readonly path: string
  readonly kind: 'array' | 'group'
}

export interface SpatialDataElement {
  readonly kind: SpatialDataElementKind
  readonly name: string
  readonly path: string
  readonly attrs: Readonly<Record<string, unknown>>
  readonly transforms: readonly SpatialDataCoordinateTransform[]
}

export interface SpatialDataTableInfo {
  readonly name: string
  readonly path: string
  readonly regions: readonly string[]
  readonly regionKey?: string
  readonly instanceKey?: string
}

export interface SpatialDataCatalog {
  readonly zarrFormat: 2 | 3
  readonly nodes: readonly SpatialDataNode[]
  readonly elements: readonly SpatialDataElement[]
  readonly tables: readonly SpatialDataTableInfo[]
}

export interface SpatialDataPlacedElement {
  readonly element: SpatialDataElement
  readonly affine: Affine2D
}

export interface SpatialDataView {
  readonly coordinateSystem: string
  readonly coordinateSystems: readonly string[]
  readonly image?: SpatialDataPlacedElement
  // Images that can be shown in this coordinate system, finest first.
  readonly images: readonly SpatialDataPlacedElement[]
  readonly table?: SpatialDataTableInfo
  // Every table in the store, in catalog order; one is read at a time.
  readonly tables: readonly SpatialDataTableInfo[]
  // Shapes elements annotated by the table, or chosen in place of its labels
  // (`cellShapes`); their geometry places each row.
  readonly regionShapes: readonly SpatialDataPlacedElement[]
  // Labels elements annotated by the table; rows are placed at obsm
  // coordinates, else at the centroids of their labels. Empty when shapes
  // were chosen in their place.
  readonly regionLabels: readonly SpatialDataPlacedElement[]
  // The labels elements the table annotates, whether or not shapes replace
  // them, and the shapes elements that can: those placed in this coordinate
  // system that the table does not annotate.
  readonly annotatedLabels: readonly SpatialDataPlacedElement[]
  readonly cellShapesCandidates: readonly SpatialDataPlacedElement[]
  // The shapes element that places the rows of each labels region, by the
  // table's instance ids matched to the shapes' index.
  readonly cellShapes?: SpatialDataPlacedElement
  // The shapes element that places a region's rows when it is not the region
  // itself: labels region name -> `cellShapes` name.
  readonly shapesForRegion: ReadonlyMap<string, string>
  // Polygon shapes that can replace circle regions as drawn boundaries, such as
  // Xenium `cell_boundaries` sharing the `cell_circles` index.
  readonly boundaryCandidates: readonly SpatialDataPlacedElement[]
  // Nucleus outline shapes that are not a region, such as spatialdata-io's
  // Xenium `nucleus_boundaries`; drawn as the nucleus layer.
  readonly nucleusCandidates: readonly SpatialDataPlacedElement[]
  // Labels elements that are not a region and are named like nucleus masks,
  // such as spatialdata-io's Xenium `nucleus_labels`. The first is the nucleus
  // layer when there is no nucleus shapes element.
  readonly nucleusLabelCandidates: readonly SpatialDataPlacedElement[]
  // The points element shown as transcripts: the first, by name, placed in
  // this coordinate system. Others are skipped.
  readonly points?: SpatialDataPlacedElement
  readonly skippedElements: readonly SpatialDataElement[]
}

export type SpatialDataStore = ConsolidatedZarrStore

export class SpatialDataConsolidatedMetadataError extends Error {
  readonly url: string

  constructor(url: string) {
    super(
      'SpatialData store does not expose consolidated Zarr metadata (zmetadata, .zmetadata, or zarr.json consolidated_metadata). Re-write it with consolidated metadata so the browser can list its elements.',
    )
    this.name = 'SpatialDataConsolidatedMetadataError'
    this.url = url
  }
}

// Table reads failed and the host reported chunks as absent, which usually
// means an interrupted or in-progress upload.
export class SpatialDataIncompleteStoreError extends Error {
  readonly url: string
  readonly missingKeys: readonly string[]

  constructor(url: string, missingKeys: readonly string[], cause: unknown) {
    super(
      `SpatialData store is incomplete: ${describeMissingChunks(missingKeys)} The read then failed with: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    )
    this.name = 'SpatialDataIncompleteStoreError'
    this.url = url
    this.missingKeys = missingKeys
  }
}

export function describeMissingChunks(keys: readonly string[]): string {
  const shown = keys.slice(0, 3).join(', ')
  const more = keys.length > 3 ? `, and ${(keys.length - 3).toLocaleString()} more` : ''
  return `${keys.length.toLocaleString()} chunk${keys.length === 1 ? ' is' : 's are'} missing (${shown}${more}).`
}

const ELEMENT_KINDS: readonly SpatialDataElementKind[] = [
  'images',
  'labels',
  'points',
  'shapes',
  'tables',
]

// Compressed table chunk bytes kept per store so repeated expression reads
// (for example switching genes on a CSR table) do not refetch matrix chunks.
const CHUNK_CACHE_MAX_BYTES = 256 * 1024 * 1024

const SPATIALDATA_ELEMENT_ATTRIBUTE_KEYS = [
  'coordinateTransformations',
  'encoding-type',
  'multiscales',
  'ome',
] as const

const BOUNDARY_SHAPES_NAME_PATTERN =
  /(?:^|[_-])cell[_-]?(?:boundar|segmentation|polygon)/i
const NUCLEUS_SHAPES_NAME_PATTERN =
  /(?:^|[_-])nucle(?:us|i)[_-]?(?:boundar|segmentation|polygon)/i
const NUCLEUS_LABELS_NAME_PATTERN =
  /(?:^|[_-])nucle(?:us|i)[_-]?(?:label|mask|segmentation)/i

// Root attributes carry `spatialdata_attrs`. Elements (images, labels, shapes,
// points, tables) can carry it too, so element-only keys rule a group out.
export function isSpatialDataRootMetadata(value: unknown): boolean {
  const record = recordOrNull(value)
  const attrs = recordOrNull(record?.attributes) ?? record

  if (attrs === null || recordOrNull(attrs.spatialdata_attrs) === null) {
    return false
  }

  return !SPATIALDATA_ELEMENT_ATTRIBUTE_KEYS.some((key) => key in attrs)
}

export interface OpenedSpatialDataStore {
  readonly store: SpatialDataStore
  readonly zarrFormat: 2 | 3
  // Set for a zipped store, whose Parquet files (shapes, points) are read from
  // the zip instead of by URL.
  readonly zip?: ZippedZarrStore
}

// An Icechunk repository's snapshot lists every node's metadata, so it serves
// as consolidated metadata.
export async function openSpatialDataStore(
  url: string,
  options: { readonly fetcher?: typeof fetch } = {},
): Promise<OpenedSpatialDataStore> {
  if (isZarrZipUrl(url)) {
    const { openZippedZarrStore } = await import('../zarr/zarrZipStore')
    const zip = await openZippedZarrStore(url, options)
    const consolidated = await readConsolidatedZarrMetadata(zip.store)

    if (consolidated === null) {
      throw new SpatialDataConsolidatedMetadataError(url)
    }

    return {
      store: spatialDataStore(zip.store, consolidated.knownMetadata),
      zarrFormat: consolidated.zarrFormat,
      zip,
    }
  }

  if (isIcechunkUrl(url)) {
    const { openIcechunkRepository } = await import('../zarr/icechunkStore')
    const repository = await openIcechunkRepository(url, options)

    return {
      store: spatialDataStore(repository.store, repository.metadata),
      zarrFormat: 3,
    }
  }

  const base = createZarrFetchStore(url, options)
  const consolidated = await readConsolidatedZarrMetadata(base)

  if (consolidated === null) {
    throw new SpatialDataConsolidatedMetadataError(url)
  }

  return {
    store: spatialDataStore(base, consolidated.knownMetadata),
    zarrFormat: consolidated.zarrFormat,
  }
}

function spatialDataStore(
  base: zarr.AsyncReadable,
  knownMetadata: ReadonlyMap<string, unknown>,
): SpatialDataStore {
  return consolidatedZarrStore(base, knownMetadata, {
    chunkCacheMaxBytes: CHUNK_CACHE_MAX_BYTES,
    // Image tiles and label traces keep their own decoded caches.
    cacheChunk: (key) => key.startsWith('/tables/'),
  })
}

export async function readSpatialDataCatalog(
  store: SpatialDataStore,
  zarrFormat: 2 | 3,
): Promise<SpatialDataCatalog> {
  const nodes = store.contents().map((node) => ({
    path: node.path.replace(/^\/+/, ''),
    kind: node.kind,
  }))
  const elements: SpatialDataElement[] = []

  for (const node of nodes) {
    const [kind, name, ...rest] = node.path.split('/')

    if (
      node.kind !== 'group' ||
      rest.length > 0 ||
      name === undefined ||
      name.length === 0 ||
      !isElementKind(kind)
    ) {
      continue
    }

    const attrs = await readGroupAttrs(store, zarrFormat, node.path)
    elements.push({
      kind,
      name,
      path: node.path,
      attrs,
      transforms: kind === 'tables' ? [] : readElementCoordinateTransforms(attrs),
    })
  }

  elements.sort(
    (left, right) =>
      ELEMENT_KINDS.indexOf(left.kind) - ELEMENT_KINDS.indexOf(right.kind) ||
      left.name.localeCompare(right.name),
  )

  return {
    zarrFormat,
    nodes,
    elements,
    tables: elements
      .filter((element) => element.kind === 'tables')
      .map((element) => tableInfoFromElement(element)),
  }
}

const DEFAULT_COORDINATE_SYSTEM = 'global'

export function selectSpatialDataView(
  catalog: SpatialDataCatalog,
  options: {
    readonly coordinateSystem?: string
    readonly image?: string
    readonly table?: string
    // A shapes element to place the rows of a table that annotates labels.
    readonly cellShapes?: string
  } = {},
): SpatialDataView {
  const spatialElements = catalog.elements.filter((element) => element.kind !== 'tables')
  const elementsByName = new Map(
    spatialElements.map((element) => [element.name, element]),
  )
  const table =
    catalog.tables.find((candidate) => candidate.name === options.table) ??
    primaryTable(catalog.tables, elementsByName)
  const regionElements = (table?.regions ?? [])
    .map((region) => elementsByName.get(region))
    .filter((element): element is SpatialDataElement => element !== undefined)
  const coordinateSystems = uniqueInOrder(
    [...regionElements, ...spatialElements].flatMap((element) =>
      element.transforms.map((transform) => transform.coordinateSystem),
    ),
  )
  // A table can place its rows from obsm when no element is placed, so a
  // store with a table and no coordinate system opens under spatialdata's
  // default name.
  const coordinateSystem =
    options.coordinateSystem !== undefined &&
    coordinateSystems.includes(options.coordinateSystem)
      ? options.coordinateSystem
      : (bestCoordinateSystem(coordinateSystems, spatialElements, regionElements) ??
        (table === undefined ? undefined : DEFAULT_COORDINATE_SYSTEM))

  if (coordinateSystem === undefined) {
    throw new Error('SpatialData store does not declare any coordinate systems.')
  }

  const place = (element: SpatialDataElement): SpatialDataPlacedElement | null => {
    const transform = element.transforms.find(
      (candidate) => candidate.coordinateSystem === coordinateSystem,
    )
    return transform === undefined ? null : { element, affine: transform.affine }
  }
  const placed = spatialElements
    .map(place)
    .filter((entry): entry is SpatialDataPlacedElement => entry !== null)
  const regionNames = new Set(regionElements.map((element) => element.name))
  const annotatedShapes = placed.filter(
    (entry) => entry.element.kind === 'shapes' && regionNames.has(entry.element.name),
  )
  const annotatedLabels = placed.filter(
    (entry) => entry.element.kind === 'labels' && regionNames.has(entry.element.name),
  )
  const cellShapesCandidates =
    annotatedLabels.length === 0
      ? []
      : placed.filter(
          (entry) =>
            entry.element.kind === 'shapes' && !regionNames.has(entry.element.name),
        )
  // Chosen shapes place the labels regions' rows, and draw them, in place of
  // the labels.
  const cellShapes = cellShapesCandidates.find(
    (entry) => entry.element.name === options.cellShapes,
  )
  const regionShapes =
    cellShapes === undefined ? annotatedShapes : [...annotatedShapes, cellShapes]
  const regionLabels = cellShapes === undefined ? annotatedLabels : []
  const shapesForRegion = new Map(
    cellShapes === undefined
      ? []
      : annotatedLabels.map((entry) => [entry.element.name, cellShapes.element.name]),
  )
  const isCellShapes = (entry: SpatialDataPlacedElement) =>
    entry.element === cellShapes?.element
  // Every image whose affine can be undone. One that only scales, flips or
  // swaps axes keeps just those (its negligible turn is dropped), so it is
  // drawn as snapped rectangles; a rotated or sheared one keeps its whole
  // affine and is drawn turned.
  const images = placed
    .flatMap((entry) => {
      if (entry.element.kind !== 'images' || !isInvertibleAffine(entry.affine)) {
        return []
      }

      return [
        {
          element: entry.element,
          affine: axisPermutingAffine(entry.affine) ?? entry.affine,
        },
      ]
    })
    .sort((left, right) => affineScale(left.affine) - affineScale(right.affine))
  const image = images.find((entry) => entry.element.name === options.image) ?? images[0]
  const boundaryCandidates = placed.filter(
    (entry) =>
      entry.element.kind === 'shapes' &&
      !regionNames.has(entry.element.name) &&
      !isCellShapes(entry) &&
      BOUNDARY_SHAPES_NAME_PATTERN.test(entry.element.name),
  )
  const nucleusCandidates = placed.filter(
    (entry) =>
      entry.element.kind === 'shapes' &&
      !regionNames.has(entry.element.name) &&
      !isCellShapes(entry) &&
      NUCLEUS_SHAPES_NAME_PATTERN.test(entry.element.name),
  )
  const nucleusLabelCandidates = placed.filter(
    (entry) =>
      entry.element.kind === 'labels' &&
      !regionNames.has(entry.element.name) &&
      NUCLEUS_LABELS_NAME_PATTERN.test(entry.element.name),
  )
  // Nucleus shapes, linked to cells by their index, are the nucleus layer when
  // there are any; the first nucleus labels element is otherwise.
  const nucleusLabels =
    nucleusCandidates.length === 0 ? nucleusLabelCandidates[0] : undefined
  const points = placed.find((entry) => entry.element.kind === 'points')
  const usedElements = new Set<SpatialDataElement>([
    ...regionShapes.map((entry) => entry.element),
    ...regionLabels.map((entry) => entry.element),
    ...boundaryCandidates.map((entry) => entry.element),
    ...nucleusCandidates.map((entry) => entry.element),
    ...(nucleusLabels === undefined ? [] : [nucleusLabels.element]),
    ...(image === undefined ? [] : [image.element]),
    ...(points === undefined ? [] : [points.element]),
  ])

  return {
    coordinateSystem,
    coordinateSystems,
    ...(image === undefined ? {} : { image }),
    images,
    ...(table === undefined ? {} : { table }),
    tables: catalog.tables,
    regionShapes,
    regionLabels,
    annotatedLabels,
    cellShapesCandidates,
    ...(cellShapes === undefined ? {} : { cellShapes }),
    shapesForRegion,
    boundaryCandidates,
    nucleusCandidates,
    nucleusLabelCandidates,
    ...(points === undefined ? {} : { points }),
    skippedElements: catalog.elements.filter((element) =>
      element.kind === 'tables'
        ? element.name !== table?.name
        : !usedElements.has(element),
    ),
  }
}

// The first table by name that annotates shapes, else labels, else the first.
// Of Visium HD bin tables (`square_002um`, `square_008um`, ...), only the
// coarsest is a candidate: a full capture has millions of 2 µm bins, and
// every shape is read before the first frame.
function primaryTable(
  tables: readonly SpatialDataTableInfo[],
  elementsByName: ReadonlyMap<string, SpatialDataElement>,
): SpatialDataTableInfo | undefined {
  const annotatesKind = (table: SpatialDataTableInfo, kind: SpatialDataElementKind) =>
    table.regions.some((region) => elementsByName.get(region)?.kind === kind)
  const binOf = (table: SpatialDataTableInfo) =>
    [table.name, ...table.regions]
      .map(visiumHdBinMicrometers)
      .find((side) => side !== undefined)
  let coarsestBin = 0

  for (const table of tables) {
    coarsestBin = Math.max(coarsestBin, binOf(table) ?? 0)
  }

  const candidates = tables.filter((table) => {
    const bin = binOf(table)
    return bin === undefined || bin === coarsestBin
  })

  return (
    candidates.find((table) => annotatesKind(table, 'shapes')) ??
    candidates.find((table) => annotatesKind(table, 'labels')) ??
    candidates[0]
  )
}

function bestCoordinateSystem(
  coordinateSystems: readonly string[],
  elements: readonly SpatialDataElement[],
  regionElements: readonly SpatialDataElement[],
): string | undefined {
  const inSystem = (element: SpatialDataElement, system: string) =>
    element.transforms.some((transform) => transform.coordinateSystem === system)
  const scored = coordinateSystems.map((system, order) => ({
    system,
    order,
    regions: regionElements.filter((element) => inSystem(element, system)).length,
    images: elements.some(
      (element) => element.kind === 'images' && inSystem(element, system),
    )
      ? 1
      : 0,
    elements: elements.filter((element) => inSystem(element, system)).length,
    global: system === 'global' ? 1 : 0,
  }))

  scored.sort(
    (left, right) =>
      right.regions - left.regions ||
      right.images - left.images ||
      right.elements - left.elements ||
      right.global - left.global ||
      left.order - right.order,
  )

  return scored[0]?.system
}

function tableInfoFromElement(element: SpatialDataElement): SpatialDataTableInfo {
  const attrs = recordOrNull(element.attrs.spatialdata_attrs) ?? element.attrs
  const region = attrs.region
  const regions =
    typeof region === 'string'
      ? [region]
      : Array.isArray(region)
        ? region.filter((item): item is string => typeof item === 'string')
        : []

  return {
    name: element.name,
    path: element.path,
    regions,
    ...(typeof attrs.region_key === 'string' ? { regionKey: attrs.region_key } : {}),
    ...(typeof attrs.instance_key === 'string'
      ? { instanceKey: attrs.instance_key }
      : {}),
  }
}

// A group's attributes; the root's with an empty `path`.
export async function readGroupAttrs(
  store: SpatialDataStore,
  zarrFormat: 2 | 3,
  path: string,
): Promise<Readonly<Record<string, unknown>>> {
  const location = zarr.root(store).resolve(path)
  const group =
    zarrFormat === 3
      ? await zarr.open.v3(location, { kind: 'group' })
      : await zarr.open.v2(location, { kind: 'group' })

  return group.attrs
}

function isElementKind(value: string | undefined): value is SpatialDataElementKind {
  return ELEMENT_KINDS.includes(value as SpatialDataElementKind)
}

function uniqueInOrder(values: readonly string[]): readonly string[] {
  return Array.from(new Set(values))
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
