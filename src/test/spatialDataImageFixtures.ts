// A small SpatialData store holding one image, for the tests of an attached
// image placed by its store's transformation.
export const SPATIALDATA_IMAGE_STORE = 'https://example.test/sample.sdata.zarr'
export const SPATIALDATA_IMAGE = `${SPATIALDATA_IMAGE_STORE}/images/he`
export const CYX = { name: 'cyx', axes: [{ name: 'c' }, { name: 'y' }, { name: 'x' }] }
const encoder = new TextEncoder()

// A SpatialData store holding the image `he` (3 channels of 8 x 12 pixels),
// placed in `global` by `transformation` (by default a scale of 0.0005 and a
// translation of 0.01 along y and 0.02 along x, in the coordinate system's
// unit), with the coordinate system's axes in `unit` (none by default). The
// files are by path in the store.
export function spatialDataImageStoreFiles(
  options: {
    readonly unit?: string
    readonly transformation?: unknown
    readonly rootAttrs?: unknown
    readonly consolidated?: boolean
    // Other elements' metadata, by path.
    readonly extra?: Readonly<Record<string, unknown>>
  } = {},
): ReadonlyMap<string, Uint8Array> {
  const axes = [
    { name: 'c' },
    ...['y', 'x'].map((name) => ({
      name,
      ...(options.unit === undefined ? {} : { unit: options.unit }),
    })),
  ]
  const transformation = options.transformation ?? {
    type: 'sequence',
    input: CYX,
    output: { name: 'global', axes },
    transformations: [
      { type: 'scale', scale: [1, 0.0005, 0.0005], input: CYX, output: CYX },
      { type: 'translation', translation: [0, 0.01, 0.02], input: CYX, output: CYX },
    ],
  }
  const array = {
    zarr_format: 2,
    shape: [3, 8, 12],
    chunks: [1, 4, 4],
    dtype: '|u1',
    compressor: null,
    fill_value: 0,
    order: 'C',
    filters: null,
    dimension_separator: '.',
  }
  const metadata: Record<string, unknown> = {
    '.zgroup': { zarr_format: 2 },
    '.zattrs': options.rootAttrs ?? { spatialdata_attrs: { version: '0.1' } },
    'images/.zgroup': { zarr_format: 2 },
    'images/he/.zgroup': { zarr_format: 2 },
    'images/he/.zattrs': {
      multiscales: [
        {
          axes: [
            { name: 'c', type: 'channel' },
            { name: 'y', type: 'space' },
            { name: 'x', type: 'space' },
          ],
          datasets: [
            {
              path: '0',
              coordinateTransformations: [{ type: 'scale', scale: [1, 1, 1] }],
            },
          ],
          coordinateTransformations: [transformation],
        },
      ],
    },
    'images/he/0/.zarray': array,
    ...options.extra,
  }
  const files = new Map<string, Uint8Array>()

  for (const [path, value] of Object.entries(metadata)) {
    files.set(`/${path}`, encoder.encode(JSON.stringify(value)))
  }

  if (options.consolidated !== false) {
    files.set(
      '/.zmetadata',
      encoder.encode(JSON.stringify({ zarr_consolidated_format: 1, metadata })),
    )
  }

  return files
}
