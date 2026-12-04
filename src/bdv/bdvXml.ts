// A BigDataViewer dataset's XML (SpimData 0.2, as BigStitcher, Fiji's BDV
// export, Mastodon and npy2bdv write it): where the images are stored, the
// view setups with their sizes, voxel sizes and attributes (channel, tile,
// angle, illumination), the timepoints, and the views that are missing.
// Registrations (where views sit in the world) are not read.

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
  readonly partitions: readonly BdvPartition[]
  readonly basePath: { readonly path: string; readonly type: 'relative' | 'absolute' }
  readonly setups: readonly BdvViewSetup[]
  // Attribute name to the names of its values by id, such as channel 0 →
  // "488 nm".
  readonly attributeNames: ReadonlyMap<string, ReadonlyMap<number, string>>
  readonly timepoints: readonly number[]
  // `${timepoint}:${setup}` of the views the dataset does not have.
  readonly missingViews: ReadonlySet<string>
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
  const basePathElement = child(root, 'BasePath')
  const viewSetups = child(sequence, 'ViewSetups')

  return {
    imageLoaderFormat: format,
    ...(hdf5Element === undefined
      ? {}
      : { hdf5: { path: text_(hdf5Element), type: pathType(hdf5Element) } }),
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
