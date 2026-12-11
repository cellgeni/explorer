// A BigDataViewer dataset's XML (SpimData 0.2, as BigStitcher, Fiji's BDV
// export, Mastodon and npy2bdv write it): where the images are stored, the
// view setups with their sizes, voxel sizes and attributes (channel, tile,
// angle, illumination), the timepoints, the views that are missing, and the
// registrations that place each view in the world.

export interface BdvViewSetup {
  readonly id: number
  readonly name?: string
  // x, y, z in pixels.
  readonly size?: readonly [number, number, number]
  readonly voxelSize?: {
    readonly unit: string
    readonly size: readonly [number, number, number]
  }
  // Attribute name (channel, tile, angle, illumination) to the id of its value.
  readonly attributes: ReadonlyMap<string, number>
}

export interface BdvPartition {
  readonly path: string
  readonly pathType: 'relative' | 'absolute'
  // Timepoints and setups of the dataset that the file holds, and the ids it
  // stores them under.
  readonly timepoints: readonly number[]
  readonly timepointsMapped: readonly number[]
  readonly setups: readonly number[]
  readonly setupsMapped: readonly number[]
}

export interface BdvSpimData {
  readonly imageLoaderFormat: string
  // The HDF5 file, for format `bdv.hdf5`.
  readonly hdf5?: { readonly path: string; readonly type: 'relative' | 'absolute' }
  // The N5 folder, for formats `bdv.n5` and `bdv.n5.cloud`.
  readonly n5?: { readonly path: string; readonly type: 'relative' | 'absolute' }
  // The OME-Zarr folder and each view's group in it, for `bdv.multimg.zarr`.
  readonly zarr?: BdvZarrLoader
  readonly partitions: readonly BdvPartition[]
  readonly basePath: { readonly path: string; readonly type: 'relative' | 'absolute' }
  readonly setups: readonly BdvViewSetup[]
  // Attribute name to the names of its values by id, such as channel 0 →
  // "488 nm".
  readonly attributeNames: ReadonlyMap<string, ReadonlyMap<number, string>>
  readonly timepoints: readonly number[]
  // `${timepoint}:${setup}` of the views the dataset does not have.
  readonly missingViews: ReadonlySet<string>
  // Each view's registration by `${timepoint}:${setup}`: the affine that
  // takes its voxels to the world, row by row (3 × 4), its transforms
  // composed.
  readonly registrations: ReadonlyMap<string, readonly number[]>
}

export interface BdvZarrLoader {
  readonly path: string
  readonly type: 'relative' | 'absolute'
  // `zarr.version`: BigStitcher writes Zarr v2 unless it says `ZarrV3`.
  readonly zarrVersion: 2 | 3
  // Set when the XML names an S3 bucket instead (bigdataviewer-omezarr).
  readonly s3Bucket?: string
  // Each view's group by `${timepoint}:${setup}`: its path below the folder,
  // and its channel and time indices in an image of more dimensions.
  readonly groups: ReadonlyMap<
    string,
    { readonly path: string; readonly indices: readonly number[] }
  >
}

export class BdvXmlError extends Error {
  override readonly name = 'BdvXmlError'
}

// The XML's text: UTF-8, or ISO-8859-1 for files that declare UTF-8 but
// write a Latin-1 "µm" (seen in a BigStitcher dataset on Zenodo).
export function decodeBdvXmlText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('iso-8859-1').decode(bytes)
  }
}

export function parseBdvXml(text: string): BdvSpimData {
  // The declaration may name an encoding the text no longer has.
  const document = new DOMParser().parseFromString(
    text.replace(/^\uFEFF?<\?xml[^>]*\?>/, ''),
    'application/xml',
  )
  const root = document.documentElement

  if (
    root.getElementsByTagName('parsererror').length > 0 ||
    root.nodeName === 'parsererror'
  ) {
    throw new BdvXmlError('The BigDataViewer XML is not well-formed.')
  }

  if (root.nodeName !== 'SpimData') {
    throw new BdvXmlError(
      `Not a BigDataViewer dataset: the XML's root element is <${root.nodeName}>, not <SpimData>.`,
    )
  }

  const sequence = child(root, 'SequenceDescription')

  if (sequence === undefined) {
    throw new BdvXmlError('The BigDataViewer XML has no <SequenceDescription>.')
  }

  const imageLoader = child(sequence, 'ImageLoader')
  const format = imageLoader?.getAttribute('format') ?? ''
  const hdf5Element = imageLoader === undefined ? undefined : child(imageLoader, 'hdf5')
  const n5Element = imageLoader === undefined ? undefined : child(imageLoader, 'n5')
  const zarrElement = imageLoader === undefined ? undefined : child(imageLoader, 'zarr')
  const basePathElement = child(root, 'BasePath')
  const viewSetups = child(sequence, 'ViewSetups')

  return {
    imageLoaderFormat: format,
    ...(hdf5Element === undefined
      ? {}
      : { hdf5: { path: text_(hdf5Element), type: pathType(hdf5Element) } }),
    ...(n5Element === undefined
      ? {}
      : { n5: { path: text_(n5Element), type: pathType(n5Element) } }),
    ...(imageLoader === undefined || zarrElement === undefined
      ? {}
      : { zarr: parseZarrLoader(imageLoader, zarrElement) }),
    partitions:
      imageLoader === undefined
        ? []
        : children(imageLoader, 'partition').map(parsePartition),
    basePath:
      basePathElement === undefined
        ? { path: '.', type: 'relative' }
        : { path: text_(basePathElement) || '.', type: pathType(basePathElement) },
    setups:
      viewSetups === undefined ? [] : children(viewSetups, 'ViewSetup').map(parseSetup),
    attributeNames: new Map(
      (viewSetups === undefined ? [] : children(viewSetups, 'Attributes')).map(
        (element) => [
          element.getAttribute('name') ?? '',
          new Map(
            [...element.children].flatMap((entry) => {
              const id = integer(child(entry, 'id'))
              const name = child(entry, 'name')
              return id === undefined
                ? []
                : [[id, name === undefined ? String(id) : text_(name)]]
            }),
          ),
        ],
      ),
    ),
    timepoints: parseTimepoints(child(sequence, 'Timepoints')),
    registrations: parseRegistrations(child(root, 'ViewRegistrations')),
    missingViews: new Set(
      (child(sequence, 'MissingViews') === undefined
        ? []
        : children(child(sequence, 'MissingViews') as Element, 'MissingView')
      ).map(
        (view) =>
          `${view.getAttribute('timepoint') ?? ''}:${view.getAttribute('setup') ?? ''}`,
      ),
    ),
  }
}

// A view's transforms are listed world side first: the last is applied to
// the voxels first (a calibration), the first last (a stitching shift), as
// SpimData concatenates them. A registration with a transform that is not a
// 3 × 4 affine is left out.
function parseRegistrations(
  element: Element | undefined,
): ReadonlyMap<string, readonly number[]> {
  const registrations = new Map<string, readonly number[]>()

  for (const view of element === undefined ? [] : children(element, 'ViewRegistration')) {
    const affines = children(view, 'ViewTransform').map((transform) => {
      const affine = child(transform, 'affine')
      return affine === undefined ? undefined : numbers(affine)
    })

    if (affines.length === 0 || affines.some((affine) => affine?.length !== 12)) {
      continue
    }

    registrations.set(
      `${view.getAttribute('timepoint') ?? ''}:${view.getAttribute('setup') ?? ''}`,
      affines.reduce<readonly number[]>(
        (composed, affine) => multiplyAffines(composed, affine ?? IDENTITY_AFFINE),
        IDENTITY_AFFINE,
      ),
    )
  }

  return registrations
}

const IDENTITY_AFFINE: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]

// left · right, for 3 × 4 affines row by row.
export function multiplyAffines(
  left: readonly number[],
  right: readonly number[],
): readonly number[] {
  const at = (matrix: readonly number[], row: number, column: number) =>
    matrix[row * 4 + column] ?? 0

  return Array.from({ length: 12 }, (_value, index) => {
    const row = Math.floor(index / 4)
    const column = index % 4
    const linear =
      at(left, row, 0) * at(right, 0, column) +
      at(left, row, 1) * at(right, 1, column) +
      at(left, row, 2) * at(right, 2, column)

    return column === 3 ? linear + at(left, row, 3) : linear
  })
}

// `bdv.multimg.zarr`: since version 2, each `<zgroup>` gives its `setup`,
// `tp`, `path` and `indicies` as attributes; version 1.0 gives `timepoint`,
// and its path as a `<path>` child.
function parseZarrLoader(imageLoader: Element, zarrElement: Element): BdvZarrLoader {
  const bucket = child(imageLoader, 's3bucket')
  const zgroups = child(imageLoader, 'zgroups')
  const groups = new Map<string, { path: string; indices: readonly number[] }>()

  for (const zgroup of zgroups === undefined ? [] : children(zgroups, 'zgroup')) {
    const setup = Number(zgroup.getAttribute('setup') ?? Number.NaN)
    const timepoint = Number(
      zgroup.getAttribute('tp') ?? zgroup.getAttribute('timepoint') ?? Number.NaN,
    )
    const pathElement = child(zgroup, 'path')
    const path =
      zgroup.getAttribute('path') ?? (pathElement === undefined ? '' : text_(pathElement))
    const indices = (zgroup.getAttribute('indicies') ?? '')
      .replace(/[[\]]/g, ' ')
      .split(/[\s,]+/)
      .filter((part) => part !== '')
      .map(Number)

    if (
      !Number.isInteger(setup) ||
      !Number.isInteger(timepoint) ||
      path === '' ||
      indices.some((index) => !Number.isInteger(index))
    ) {
      throw new BdvXmlError(
        'A <zgroup> of the BigDataViewer XML has no setup, time point and path.',
      )
    }

    groups.set(`${timepoint.toString()}:${setup.toString()}`, { path, indices })
  }

  return {
    path: text_(zarrElement),
    type: pathType(zarrElement),
    zarrVersion: imageLoader.getAttribute('zarr.version') === 'ZarrV3' ? 3 : 2,
    ...(bucket === undefined ? {} : { s3Bucket: text_(bucket) }),
    groups,
  }
}

function parseSetup(element: Element): BdvViewSetup {
  const id = integer(child(element, 'id'))

  if (id === undefined) {
    throw new BdvXmlError('A BigDataViewer view setup has no id.')
  }

  const name = child(element, 'name')
  const size = numbers(child(element, 'size'))
  const voxel = child(element, 'voxelSize')
  const voxelSize = voxel === undefined ? undefined : numbers(child(voxel, 'size'))
  const unit = voxel === undefined ? undefined : child(voxel, 'unit')
  const attributes = child(element, 'attributes')

  return {
    id,
    ...(name === undefined || text_(name) === '' ? {} : { name: text_(name) }),
    ...(size?.length === 3 ? { size: [size[0] ?? 0, size[1] ?? 0, size[2] ?? 0] } : {}),
    ...(voxelSize?.length === 3
      ? {
          voxelSize: {
            unit: unit === undefined ? '' : text_(unit),
            size: [voxelSize[0] ?? 1, voxelSize[1] ?? 1, voxelSize[2] ?? 1],
          },
        }
      : {}),
    attributes: new Map(
      attributes === undefined
        ? []
        : [...attributes.children].flatMap((attribute) => {
            const value = integer(attribute)
            return value === undefined ? [] : [[attribute.nodeName, value]]
          }),
    ),
  }
}

function parsePartition(element: Element): BdvPartition {
  const pathElement = child(element, 'path')

  if (pathElement === undefined) {
    throw new BdvXmlError('A BigDataViewer partition has no path.')
  }

  const timepoints = numbers(child(element, 'timepoints')) ?? []
  const setups = numbers(child(element, 'setups')) ?? []

  return {
    path: text_(pathElement),
    pathType: pathType(pathElement),
    timepoints,
    timepointsMapped: numbers(child(element, 'timepointsMapped')) ?? timepoints,
    setups,
    setupsMapped: numbers(child(element, 'setupsMapped')) ?? setups,
  }
}

// Timepoints as `range` (first, last), `pattern` (an integer pattern such as
// "0, 2, 4-10, 20-30:5") or `list` (one `id` each).
function parseTimepoints(element: Element | undefined): readonly number[] {
  if (element === undefined) {
    return [0]
  }

  const type = element.getAttribute('type') ?? ''

  if (type === 'range') {
    const first = integer(child(element, 'first')) ?? 0
    const last = integer(child(element, 'last')) ?? first
    return Array.from(
      { length: Math.max(0, last - first + 1) },
      (_value, index) => first + index,
    )
  }

  const ids = children(element, 'id').flatMap((id) => {
    const value = integer(id)
    return value === undefined ? [] : [value]
  })

  if (ids.length > 0) {
    return ids
  }

  const pattern = child(element, 'integerpattern')
  return pattern === undefined ? [0] : parseIntegerPattern(text_(pattern))
}

// How BigDataViewer last showed a setup, from its display settings.
export interface BdvSetupDisplay {
  readonly color?: readonly [number, number, number]
  readonly min?: number
  readonly max?: number
}

// BigDataViewer's display settings, which it saves beside the dataset's XML
// as `<name>.settings.xml`: each setup's colour (a signed ARGB integer) and
// display range, under `SetupAssignments/ConverterSetups`.
export function parseBdvSettingsXml(text: string): ReadonlyMap<number, BdvSetupDisplay> {
  const document = new DOMParser().parseFromString(
    text.replace(/^\uFEFF?<\?xml[^>]*\?>/, ''),
    'application/xml',
  )
  const root = document.documentElement

  if (
    root.getElementsByTagName('parsererror').length > 0 ||
    root.nodeName !== 'Settings'
  ) {
    throw new BdvXmlError('The BigDataViewer settings are not a <Settings> document.')
  }

  const assignments = child(root, 'SetupAssignments')
  const setups =
    assignments === undefined ? undefined : child(assignments, 'ConverterSetups')
  const displays = new Map<number, BdvSetupDisplay>()

  for (const setup of setups === undefined ? [] : children(setups, 'ConverterSetup')) {
    const id = integer(child(setup, 'id'))
    const [min] = numbers(child(setup, 'min')) ?? []
    const [max] = numbers(child(setup, 'max')) ?? []
    const color = integer(child(setup, 'color'))

    if (id === undefined) {
      continue
    }

    displays.set(id, {
      ...(color === undefined
        ? {}
        : {
            color: [(color >>> 16) & 0xff, (color >>> 8) & 0xff, color & 0xff] as const,
          }),
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
    })
  }

  return displays
}

// Where BigDataViewer saves a dataset's display settings: beside its XML, as
// `<name>.settings.xml` (on Zenodo, before `/content`). Undefined for an
// address that does not end in `.xml`.
export function bdvSettingsUrl(xmlUrl: string): string | undefined {
  const url = new URL(xmlUrl)
  const pathname = url.pathname.replace(/\.xml(\/content)?$/i, '.settings.xml$1')

  if (pathname === url.pathname || /\.settings\.xml(\/content)?$/i.test(url.pathname)) {
    return undefined
  }

  url.pathname = pathname
  url.hash = ''
  return url.toString()
}

export function parseIntegerPattern(pattern: string): readonly number[] {
  const values = new Set<number>()

  for (const part of pattern.split(',')) {
    const match = /^\s*(-?\d+)\s*(?:-\s*(-?\d+)\s*(?::\s*(\d+)\s*)?)?$/.exec(part)

    if (match === null) {
      if (part.trim() !== '') {
        throw new BdvXmlError(
          `BigDataViewer timepoint pattern "${pattern}" cannot be read.`,
        )
      }

      continue
    }

    const first = Number(match[1])
    const last = match[2] === undefined ? first : Number(match[2])
    const step = match[3] === undefined ? 1 : Math.max(1, Number(match[3]))

    for (let value = first; value <= last; value += step) {
      values.add(value)
    }
  }

  return [...values].sort((left, right) => left - right)
}

function child(element: Element, name: string): Element | undefined {
  return [...element.children].find((candidate) => candidate.nodeName === name)
}

function children(element: Element, name: string): Element[] {
  return [...element.children].filter((candidate) => candidate.nodeName === name)
}

function text_(element: Element): string {
  return (element.textContent ?? '').trim()
}

function pathType(element: Element): 'relative' | 'absolute' {
  return element.getAttribute('type') === 'absolute' ? 'absolute' : 'relative'
}

function integer(element: Element | undefined): number | undefined {
  if (element === undefined) {
    return undefined
  }

  const value = Number(text_(element))
  return Number.isInteger(value) ? value : undefined
}

function numbers(element: Element | undefined): number[] | undefined {
  if (element === undefined) {
    return undefined
  }

  const values = text_(element)
    .split(/[\s,]+/)
    .filter((part) => part !== '')
    .map(Number)

  return values.every((value) => Number.isFinite(value)) ? values : undefined
}
