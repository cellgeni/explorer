import { describe, expect, it } from 'vitest'
import {
  cellposePythonScript,
  cellposeSettingsJson,
  type CellposeExport,
} from './cellposeScript'
import {
  CELLPOSE_PYTHON_VERSION,
  DEFAULT_CELLPOSE_MASK_SETTINGS,
} from './cellposeSettings'

const EXPORT: CellposeExport = {
  imageUrl: 'https://example.test/tonsil.ome.tif',
  imageFormat: 'OME.TIF',
  reader: 'tifffile',
  level: 1,
  plane: { z: 3 },
  region: { x0: 10, y0: 20, x1: 522, y1: 532 },
  inputs: [
    { merge: 'max', channels: [{ key: 'ch:0', name: 'DAPI', index: 0, sample: null }] },
    {
      merge: 'sum',
      channels: [
        { key: 'ch:4', name: 'PanCK', index: 4, sample: null },
        { key: 'ch:7', name: 'CD45', index: 7, sample: null },
      ],
    },
  ],
  normalisation: {
    'ch:0': { low: 120, high: 3011.5 },
    'ch:4': { low: 0.25, high: 900 },
    'ch:7': { low: 3, high: 1500 },
  },
  diameter: null,
  masks: { ...DEFAULT_CELLPOSE_MASK_SETTINGS, flowThreshold: 0.6 },
  otherFiles: [],
}

describe('cellposePythonScript', () => {
  const script = cellposePythonScript(EXPORT)

  it('pins the Cellpose release the preview reproduces', () => {
    expect(script).toContain(
      `pip install "cellpose==${CELLPOSE_PYTHON_VERSION}" tifffile`,
    )
  })

  it('names the image, level, plane and region', () => {
    expect(script).toContain('IMAGE = "https://example.test/tonsil.ome.tif"')
    expect(script).toContain('LEVEL = 1\n')
    expect(script).toContain('PLANE = {"z": 3}\n')
    expect(script).toContain('REGION = (20, 532, 10, 522)\n')
  })

  it('builds the inputs with fixed normalisation and the merge of each', () => {
    expect(script).toContain(
      '    {"merge": "max", "channels": [{"name": "DAPI", "index": 0, "sample": None}]},',
    )
    expect(script).toContain('"merge": "sum"')
    expect(script).toContain('    (0, None): (120, 3011.5),')
    expect(script).toContain('    (4, None): (0.25, 900),')
    expect(script).toContain('return (x - np.float32(low)) / np.float32(high - low)')
  })

  it("asks for the preview's weights, not Cellpose 4.2's default cpsam_v2", () => {
    expect(script).toContain('models.CellposeModel(gpu=True, pretrained_model="cpsam")')
  })

  it('calls Cellpose 4 with normalisation off and the thresholds', () => {
    expect(script).toContain('diameter=None,')
    expect(script).toContain('flow_threshold=0.6,')
    expect(script).toContain('cellprob_threshold=0,')
    expect(script).toContain('min_size=15,')
    expect(script).toContain('niter=None,')
    expect(script).toContain(
      'model.eval(image, channel_axis=-1, normalize=False, **SETTINGS)',
    )
  })

  it('leaves the read to fill in for formats it cannot read', () => {
    const other = cellposePythonScript({ ...EXPORT, reader: 'other', imageFormat: 'ND2' })

    expect(other).toContain('# FILL IN:')
    expect(other).toContain('raise NotImplementedError')
    expect(other).toContain(`pip install "cellpose==${CELLPOSE_PYTHON_VERSION}"\n`)
  })

  // tifffile takes a path or a file, not an address: a URL was read as a
  // local path and not found.
  it('reads a TIFF at an address through fsspec, and a local copy as a file', () => {
    expect(script).toContain('if IMAGE.startswith(("http://", "https://")):')
    expect(script).toContain(
      'handle = fsspec.open(IMAGE, mode="rb", block_size=4 * 1024 * 1024).open()',
    )
    expect(script).toContain('handle = open(IMAGE, "rb")')
    expect(script).toContain('with handle, tifffile.TiffFile(handle) as tif:')
  })

  // Plan 45, D22: over HTTP tifffile fills another file's channels with
  // zeros, which Cellpose would segment without a word.
  it("stops over HTTP when picked channels are in the image's other files", () => {
    expect(script).not.toContain('OTHER_FILES')

    const multiFile = cellposePythonScript({
      ...EXPORT,
      otherFiles: ['morphology_focus_0001.ome.tif', 'morphology_focus_0002.ome.tif'],
    })

    expect(multiFile).toContain(
      'OTHER_FILES = ["morphology_focus_0001.ome.tif", "morphology_focus_0002.ome.tif"]\n' +
        'if IMAGE.startswith(("http://", "https://")):\n' +
        '    raise SystemExit(',
    )
    expect(multiFile).toContain('set IMAGE to the local copy.')
  })

  it('reads OME-Zarr with zarr', () => {
    expect(cellposePythonScript({ ...EXPORT, reader: 'zarr' })).toContain(
      'root = zarr.open_group(IMAGE, mode="r")',
    )
  })

  // A bioformats2raw store's root has no multiscales, which the script read
  // and failed on with a KeyError.
  it("opens a bioformats2raw store's first series, as the viewer does", () => {
    const zarrScript = cellposePythonScript({ ...EXPORT, reader: 'zarr' })

    expect(zarrScript).toContain(
      'if "multiscales" not in attrs and "bioformats2raw.layout" in attrs:',
    )
    expect(zarrScript).toContain(
      'series = (ome.get("ome", ome).get("series") or [series])[0]',
    )
    expect(zarrScript).toContain('root = root[series]')
  })

  it("reads an OME-Zarr's position from the plane", () => {
    const zarrScript = cellposePythonScript({
      ...EXPORT,
      reader: 'zarr',
      plane: { z: 3, t: 5, p: 2 },
    })

    expect(zarrScript).toContain('PLANE = {"z": 3,"t": 5,"p": 2}\n')
    expect(zarrScript).toContain('"p": PLANE.get("p")}')
  })
})

describe('cellposeSettingsJson', () => {
  it('gives the settings with each channel and its normalisation', () => {
    const settings = JSON.parse(cellposeSettingsJson(EXPORT)) as Record<string, unknown>

    expect(settings).toMatchObject({
      cellpose: CELLPOSE_PYTHON_VERSION,
      model: 'cpsam',
      image: { level: 1, plane: { z: 3 }, region: EXPORT.region },
      flow_threshold: 0.6,
      cellprob_threshold: 0,
      min_size: 15,
      niter: null,
      diameter: null,
    })
    expect(settings.inputs).toEqual([
      {
        merge: 'max',
        channels: [
          {
            name: 'DAPI',
            index: 0,
            sample: null,
            normalisation: { low: 120, high: 3011.5 },
          },
        ],
      },
      {
        merge: 'sum',
        channels: [
          {
            name: 'PanCK',
            index: 4,
            sample: null,
            normalisation: { low: 0.25, high: 900 },
          },
          { name: 'CD45', index: 7, sample: null, normalisation: { low: 3, high: 1500 } },
        ],
      },
    ])
  })
})
