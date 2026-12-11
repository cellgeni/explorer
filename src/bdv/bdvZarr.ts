// BigDataViewer datasets stored as OME-Zarr (plan 38, M3): the XML's image
// loader is `bdv.multimg.zarr`, as BigStitcher (multiview-reconstruction's
// AllenOMEZarrLoader) and bigdataviewer-omezarr write it. It names a folder
// (`<zarr>`) and, for each view, a `<zgroup>`: an OME-Zarr 0.4 multiscale
// image in Zarr v2 below the folder (`path`), and for an image of more than
// three dimensions the index of the view on each axis after x, y and z
// (`indicies`, channel then time). Each level is a Zarr array whose last
// three axes are z, y, x; its chunks are read as they are stored, an array
// chunk of the dataset's store per chunk of the level.

export type BdvZarrAxis = 't' | 'c' | 'z' | 'y' | 'x'

export interface BdvZarrMultiscale {
  // The array's axes, z, y, x last.
  readonly axes: readonly BdvZarrAxis[]
  // Each level's path below the group and its scale, x, y, z.
  readonly levels: readonly {
    readonly path: string
    readonly scale: readonly [number, number, number]
  }[]
}

export interface BdvZarrArray {
  readonly shape: readonly number[]
  readonly chunks: readonly number[]
  readonly dtype: string
  readonly elementSize: number
  readonly compressor: unknown
  readonly filters: unknown
  readonly fillValue: unknown
  readonly order: 'C' | 'F'
  readonly separator: '.' | '/'
}

export class BdvZarrError extends Error {
  override readonly name = 'BdvZarrError'
}

// Bytes per sample of the Zarr v2 dtypes the viewer reads, either byte order.
const ELEMENT_SIZES: Readonly<Record<string, number>> = {
  u1: 1,
  i1: 1,
  u2: 2,
  i2: 2,
  u4: 4,
  i4: 4,
  f4: 4,
  f8: 8,
}

// The BigDataViewer name of a Zarr dtype ("uint16"), for grouping setups.
export function bdvZarrDataTypeName(dtype: string): string {
  const kind = dtype.slice(1)
  const bits = ((ELEMENT_SIZES[kind] ?? 0) * 8).toString()
  return kind.startsWith('f')
    ? `float${bits}`
    : `${kind.startsWith('i') ? 'int' : 'uint'}${bits}`
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// A group's first multiscale image, from its `.zattrs`.
export function parseBdvZarrMultiscale(
  attributes: unknown,
  where: string,
): BdvZarrMultiscale {
  const multiscales = record(attributes).multiscales
  const multiscale = Array.isArray(multiscales) ? record(multiscales[0]) : undefined

  if (multiscale === undefined) {
    throw new BdvZarrError(`${where} holds no OME-Zarr multiscale image.`)
  }

  const axes = (Array.isArray(multiscale.axes) ? multiscale.axes : []).map((entry) => {
    const axis = record(entry)
    const name = typeof axis.name === 'string' ? axis.name.toLowerCase() : ''
    return name === 'x' || name === 'y' || name === 'z'
      ? name
      : axis.type === 'time' || name === 't'
        ? 't'
        : axis.type === 'channel' || name === 'c'
          ? 'c'
          : undefined
  })
  const spatial = axes.slice(-3).join('')

  if (
    axes.length < 3 ||
    spatial !== 'zyx' ||
    axes.some((axis) => axis === undefined) ||
    new Set(axes).size !== axes.length
  ) {
    throw new BdvZarrError(
      `${where} has axes the viewer cannot read; it reads time and channel axes, then z, y and x.`,
    )
  }

  const known = axes.filter((axis): axis is BdvZarrAxis => axis !== undefined)
  const datasets = Array.isArray(multiscale.datasets) ? multiscale.datasets : []
  const levels = datasets.map((entry, index) => {
    const dataset = record(entry)
    const transforms = Array.isArray(dataset.coordinateTransformations)
      ? dataset.coordinateTransformations.map(record)
      : []
    const scale = transforms.find((transform) => transform.type === 'scale')?.scale
    const values =
      Array.isArray(scale) && scale.length === known.length
        ? scale.slice(-3).map(Number)
        : []

    if (
      typeof dataset.path !== 'string' ||
      values.length !== 3 ||
      values.some((value) => !(value > 0))
    ) {
      throw new BdvZarrError(
        `Level ${index.toString()} of ${where} has no path and scale the viewer can read.`,
      )
    }

    return {
      path: dataset.path,
      scale: [values[2] ?? 1, values[1] ?? 1, values[0] ?? 1] as const,
    }
  })

  if (levels.length === 0) {
    throw new BdvZarrError(`${where} lists no levels.`)
  }

  return { axes: known, levels }
}

// Each level's downsampling of the first, x, y, z, from their scales.
export function bdvZarrResolutions(
  multiscale: BdvZarrMultiscale,
): [number, number, number][] {
  const first = multiscale.levels[0]?.scale ?? [1, 1, 1]
  return multiscale.levels.map(({ scale }) => [
    scale[0] / first[0],
    scale[1] / first[1],
    scale[2] / first[2],
  ])
}

// A level's `.zarray`; an error names what the viewer cannot read.
export function parseBdvZarrArray(
  metadata: unknown,
  axes: readonly BdvZarrAxis[],
  where: string,
): BdvZarrArray {
  const array = record(metadata)
  const dimensions = (value: unknown) =>
    Array.isArray(value) &&
    value.length === axes.length &&
    value.every((entry) => Number.isInteger(entry) && (entry as number) >= 0)
      ? (value as number[])
      : undefined
  const shape = dimensions(array.shape)
  const chunks = dimensions(array.chunks)
  const dtype = typeof array.dtype === 'string' ? array.dtype : ''
  const elementSize = /^[<>|]/.test(dtype) ? ELEMENT_SIZES[dtype.slice(1)] : undefined

  if (array.zarr_format !== 2) {
    throw new BdvZarrError(`${where} is not a Zarr v2 array.`)
  }

  if (shape === undefined || chunks === undefined) {
    throw new BdvZarrError(
      `${where} has a shape or chunks that do not match its ${axes.length.toString()} axes.`,
    )
  }

  if (chunks.slice(0, -3).some((size) => size !== 1)) {
    throw new BdvZarrError(
      `${where} has chunks of more than one time point or channel, which the viewer cannot read.`,
    )
  }

  if (elementSize === undefined) {
    throw new BdvZarrError(
      `${where} stores ${dtype || 'unnamed'} samples; 8-, 16- and 32-bit integers and 32- and 64-bit floats can be read.`,
    )
  }

  return {
    shape,
    chunks,
    dtype,
    elementSize,
    compressor: array.compressor ?? null,
    filters: array.filters ?? null,
    fillValue: array.fill_value ?? 0,
    order: array.order === 'F' ? 'F' : 'C',
    separator: array.dimension_separator === '/' ? '/' : '.',
  }
}

// Whether two levels' arrays decode alike: a dataset's views share one array
// of the store, decoded by the first view's settings.
export function sameBdvZarrEncoding(left: BdvZarrArray, right: BdvZarrArray): boolean {
  return (
    left.dtype === right.dtype &&
    left.order === right.order &&
    JSON.stringify(left.chunks.slice(-3)) === JSON.stringify(right.chunks.slice(-3)) &&
    JSON.stringify(left.compressor) === JSON.stringify(right.compressor) &&
    JSON.stringify(left.filters) === JSON.stringify(right.filters)
  )
}

// A chunk's key below its level: the view's channel and time indices on
// those axes, the chunk's on z, y and x. An index the zgroup does not give is
// 0, where the axis holds one; an index past the axis is an error.
export function bdvZarrChunkKey(options: {
  readonly axes: readonly BdvZarrAxis[]
  readonly array: BdvZarrArray
  // Channel, then time, as the zgroup's `indicies`.
  readonly indices: readonly number[]
  readonly chunk: readonly [number, number, number]
  readonly where: string
}): string {
  const { axes, array, indices, chunk, where } = options
  const parts = axes.map((axis, position) => {
    if (axis === 'z' || axis === 'y' || axis === 'x') {
      return chunk[position - (axes.length - 3)] ?? 0
    }

    const index = indices[axis === 'c' ? 0 : 1]
    const size = array.shape[position] ?? 0

    if (index === undefined ? size > 1 : index >= size || index < 0) {
      throw new BdvZarrError(
        index === undefined
          ? `${where} has ${size.toString()} ${axis === 'c' ? 'channels' : 'time points'}, and the XML does not say which is the view's.`
          : `The XML places a view at ${axis === 'c' ? 'channel' : 'time point'} ${index.toString()} of ${where}, which has ${size.toString()}.`,
      )
    }

    return index ?? 0
  })

  return parts.map((part) => part.toString()).join(array.separator)
}
