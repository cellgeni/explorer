import { describe, expect, it } from 'vitest'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import { DEFAULT_CELLPOSE_MASK_SETTINGS } from '../../segmentation/cellposeSettings'
import { DEFAULT_STARDIST_MASK_SETTINGS } from '../../segmentation/stardistSettings'
import type { RegionLevel } from '../../segmentation/regionGeometry'
import type { PreviewOutlines } from '../../workers/segmentationMessages'
import { DEFAULT_SEGMENTATION_OUTLINE_COLOR } from '../sections/segmentationSectionModel'
import {
  buildCellposeExport,
  buildStardistExport,
  DEFAULT_PREVIEW_COLOR,
  defaultSegmentInputs,
  previewGeoJson,
  previewLabel,
  previewSummary,
  regionSizeDecision,
  sameMaskSettings,
  sameNetworkSettings,
  scaleSummary,
  scriptImageReader,
  segmentChannelOptions,
  segmentRunErrorMessage,
  stardistThresholdsSummary,
  thresholdsSummary,
  type SegmentRun,
} from './segmentRegionModel'

function channel(id: string, index: number, samplesPerPixel = 1): MorphologyImageChannel {
  return {
    info: {
      id,
      index,
      name: id,
      color: [255, 255, 255],
      contrast: { min: 0, max: 255 },
      samplesPerPixel,
    },
    loader: {} as ImagePyramidLoader,
  } as MorphologyImageChannel
}

const LEVEL_1: RegionLevel = {
  level: 1,
  width: 500,
  height: 400,
  scaleX: 2,
  scaleY: 2,
  micrometersPerPixelX: 1,
  micrometersPerPixelY: 1,
}

const RUN: SegmentRun = {
  network: {
    model: 'cellpose-sam',
    inputs: [
      { channels: ['DAPI'], merge: 'max' },
      { channels: ['CD20', 'CD3'], merge: 'sum' },
    ],
    normalisation: {
      DAPI: { low: 10, high: 200 },
      CD20: { low: 0, high: 90 },
      CD3: { low: 1, high: 50 },
    },
    diameter: null,
  },
  level: LEVEL_1,
  rect: { x0: 10, y0: 20, x1: 30, y1: 50 },
  plane: { z: 2 },
  regionChoice: 'view',
  shapes: null,
  tiles: 4,
  networkMs: 6400,
}

const OUTLINES: PreviewOutlines = {
  count: 1,
  labels: Uint32Array.from([7]),
  ringOffsets: Uint32Array.from([0, 8]),
  rings: Float64Array.from([0, 0, 2, 0, 2, 1, 0, 1]),
  centroids: Float64Array.from([1, 0.5]),
  pixelCounts: Uint32Array.from([2]),
  maskCount: 1,
  timings: { dynamicsMs: 0, flowCheckMs: 0, fillMs: 0, traceMs: 0 },
}

describe('segmentChannelOptions and defaultSegmentInputs', () => {
  it('offers each channel, and the red, green and blue of an RGB one', () => {
    const options = segmentChannelOptions([channel('DAPI', 0), channel('HE', 1, 3)])

    expect(options.map((option) => option.key)).toEqual(['DAPI', 'HE:0', 'HE:1', 'HE:2'])
    expect(options.map((option) => option.label)).toEqual([
      'DAPI',
      'HE red',
      'HE green',
      'HE blue',
    ])
  })

  it('starts from the channels shown, one to an input, at most three', () => {
    const options = segmentChannelOptions(
      ['a', 'b', 'c', 'd', 'e'].map((id, index) => channel(id, index)),
    )

    expect(defaultSegmentInputs(options, new Set(['b', 'd']))).toEqual([
      { channels: ['b'], merge: 'max' },
      { channels: ['d'], merge: 'max' },
    ])
    expect(defaultSegmentInputs(options, new Set(['a', 'b', 'c', 'd']))).toHaveLength(3)
    // None shown: the first channel.
    expect(defaultSegmentInputs(options, new Set())).toEqual([
      { channels: ['a'], merge: 'max' },
    ])
  })

  // plan 46, D6.
  it("starts StarDist's one input from the first channel shown", () => {
    const options = segmentChannelOptions(
      ['a', 'b', 'c'].map((id, index) => channel(id, index)),
    )

    expect(defaultSegmentInputs(options, new Set(['b', 'c']), 1)).toEqual([
      { channels: ['b'], merge: 'max' },
    ])
  })

  it('starts an RGB image from its red, green and blue', () => {
    const options = segmentChannelOptions([channel('HE', 0, 3)])

    expect(
      defaultSegmentInputs(options, new Set()).map((input) => input.channels),
    ).toEqual([['HE:0'], ['HE:1'], ['HE:2']])
  })
})

describe('regionSizeDecision', () => {
  it('runs up to 2048², asks up to 4096², refuses beyond', () => {
    expect(regionSizeDecision({ x0: 0, y0: 0, x1: 2048, y1: 2048 })).toBe('run')
    expect(regionSizeDecision({ x0: 0, y0: 0, x1: 2049, y1: 2048 })).toBe('ask')
    expect(regionSizeDecision({ x0: 0, y0: 0, x1: 4096, y1: 4096 })).toBe('ask')
    expect(regionSizeDecision({ x0: 0, y0: 0, x1: 4097, y1: 4096 })).toBe('refuse')
  })
})

describe('sameNetworkSettings', () => {
  it('tells a change that needs the network from one that does not', () => {
    const network = RUN.network

    expect(sameNetworkSettings(network, { ...network })).toBe(true)
    expect(sameNetworkSettings(network, { ...network, diameter: 30 })).toBe(false)
    expect(sameNetworkSettings(network, { ...network, model: 'stardist' })).toBe(false)
    expect(
      sameNetworkSettings(network, {
        ...network,
        normalisation: { ...network.normalisation, DAPI: { low: 10, high: 201 } },
      }),
    ).toBe(false)
  })
})

describe('sameMaskSettings', () => {
  it("compares the thresholds of one model, and never two models'", () => {
    const stardist = { model: 'stardist' as const, ...DEFAULT_STARDIST_MASK_SETTINGS }
    const cellpose = { model: 'cellpose-sam' as const, ...DEFAULT_CELLPOSE_MASK_SETTINGS }

    expect(sameMaskSettings(stardist, { ...stardist })).toBe(true)
    expect(sameMaskSettings(stardist, { ...stardist, nmsThreshold: 0.4 })).toBe(false)
    expect(sameMaskSettings(cellpose, { ...cellpose })).toBe(true)
    expect(sameMaskSettings(cellpose, stardist)).toBe(false)
  })
})

describe('scriptImageReader', () => {
  it('reads TIFF formats with tifffile and OME-Zarr with zarr', () => {
    expect(scriptImageReader('https://host/a.ome.tif?x=1')).toBe('tifffile')
    expect(scriptImageReader('https://host/a.qptiff')).toBe('tifffile')
    expect(scriptImageReader('https://host/a.ome.zarr/')).toBe('zarr')
    expect(scriptImageReader('https://host/a.nd2')).toBe('other')
  })
})

describe('previewGeoJson', () => {
  it('gives each cell as a closed polygon in full-resolution pixels, by its label', () => {
    const geojson = JSON.parse(previewGeoJson(OUTLINES, RUN.rect, RUN.level)) as {
      features: { id: string; geometry: { coordinates: number[][][] } }[]
    }

    expect(geojson.features).toHaveLength(1)
    expect(geojson.features[0]?.id).toBe('7')
    // Level 1 is twice as coarse; the region starts at (10, 20) of it.
    expect(geojson.features[0]?.geometry.coordinates[0]).toEqual([
      [20, 40],
      [24, 40],
      [24, 42],
      [20, 42],
      [20, 40],
    ])
  })
})

describe('buildCellposeExport and previewSummary', () => {
  it("names each input's channels by index, with the run's level, plane and region", () => {
    const options = segmentChannelOptions([
      channel('DAPI', 0),
      channel('CD20', 5),
      channel('CD3', 9),
    ])
    const exported = buildCellposeExport(
      'https://host/tonsil.ome.tiff',
      RUN,
      options,
      DEFAULT_CELLPOSE_MASK_SETTINGS,
    )

    expect(exported).toMatchObject({
      reader: 'tifffile',
      level: 1,
      plane: { z: 2 },
      region: RUN.rect,
      diameter: null,
    })
    expect(exported.inputs[1]).toEqual({
      merge: 'sum',
      channels: [
        { key: 'CD20', name: 'CD20', index: 5, sample: null },
        { key: 'CD3', name: 'CD3', index: 9, sample: null },
      ],
    })
  })

  // The tailbud example's manifest names its store with `#t=39`, which zarr
  // sent to the host as part of each key's path (409).
  it("drops the viewer's fragment from an address the script reads, keeping the plane", () => {
    const options = segmentChannelOptions([
      channel('DAPI', 0),
      channel('CD20', 5),
      channel('CD3', 9),
    ])
    const run: SegmentRun = { ...RUN, plane: { z: 100, t: 39, p: 1 } }
    const zarrExport = buildCellposeExport(
      'https://host/tailbud.zarr#t=39',
      run,
      options,
      DEFAULT_CELLPOSE_MASK_SETTINGS,
    )

    expect(zarrExport.imageUrl).toBe('https://host/tailbud.zarr')
    expect(zarrExport.plane).toEqual({ z: 100, t: 39, p: 1 })
    expect(
      buildCellposeExport(
        'https://host/a.ome.tif?sig=1#x',
        run,
        options,
        DEFAULT_CELLPOSE_MASK_SETTINGS,
      ).imageUrl,
    ).toBe('https://host/a.ome.tif?sig=1')
    // Left to fill in, the read may need it: a LIF's `#image=` names the image.
    expect(
      buildCellposeExport(
        'https://host/a.lif#image=2',
        run,
        options,
        DEFAULT_CELLPOSE_MASK_SETTINGS,
      ).imageUrl,
    ).toBe('https://host/a.lif#image=2')
  })

  // Plan 45, D22: a Xenium run's stains, one OME-TIFF each.
  it('lists the other files of a multi-file OME-TIFF that the picked channels are in', () => {
    const inFile = (id: string, index: number, fileName: string) => {
      const option = channel(id, index)
      return { ...option, info: { ...option.info, fileName } }
    }
    const options = segmentChannelOptions([
      inFile('DAPI', 0, 'morphology_focus_0000.ome.tif'),
      inFile('CD20', 5, 'morphology_focus_0001.ome.tif'),
      inFile('CD3', 9, 'morphology_focus_0002.ome.tif'),
    ])
    const url = 'https://host/run/morphology_focus/morphology_focus_0000.ome.tif'

    expect(
      buildCellposeExport(url, RUN, options, DEFAULT_CELLPOSE_MASK_SETTINGS).otherFiles,
    ).toEqual(['morphology_focus_0001.ome.tif', 'morphology_focus_0002.ome.tif'])
    expect(
      buildCellposeExport(
        url,
        {
          ...RUN,
          network: { ...RUN.network, inputs: [{ channels: ['DAPI'], merge: 'max' }] },
        },
        options,
        DEFAULT_CELLPOSE_MASK_SETTINGS,
      ).otherFiles,
    ).toEqual([])
  })

  it('draws the preview in a colour of its own, beside the imported segmentation', () => {
    expect(DEFAULT_PREVIEW_COLOR).toBe('#22d3ee')
    expect(DEFAULT_PREVIEW_COLOR).not.toBe(DEFAULT_SEGMENTATION_OUTLINE_COLOR)
  })

  it('says how many cells, over what and how long the network took', () => {
    expect(previewSummary(OUTLINES, RUN)).toBe(
      '1 cell · 20 × 30 px at level 1 · Cellpose-SAM 6.4 s, 4 tiles',
    )
  })
})

// a11y-ui review ISS-189.
describe('segmentRunErrorMessage', () => {
  const offline = new TypeError('Failed to fetch')

  it('names the download, or the image, for a request that got no answer', () => {
    expect(segmentRunErrorMessage('model', offline, true, 'Cellpose-SAM')).toMatch(
      /^Cellpose-SAM could not be downloaded from Hugging Face \(Failed to fetch\)\. Check/,
    )
    expect(segmentRunErrorMessage('model', offline, true, 'StarDist')).toMatch(
      /^StarDist could not be downloaded from Hugging Face/,
    )
    expect(segmentRunErrorMessage('image', offline, false, 'Cellpose-SAM')).toMatch(
      /^The image could not be read \(Failed to fetch\)\. Check the network connection/,
    )
  })

  it('keeps any other failure as it is', () => {
    expect(segmentRunErrorMessage('model', offline, false, 'Cellpose-SAM')).toBe(
      'Failed to fetch',
    )
    expect(
      segmentRunErrorMessage(
        'model',
        new Error('The weights do not match their SHA-256.'),
        true,
        'Cellpose-SAM',
      ),
    ).toBe('The weights do not match their SHA-256.')
  })
})

// What the closed parts hold, beside their names (a11y-ui review ISS-195).
describe('scaleSummary and thresholdsSummary', () => {
  it('say Defaults, or name the values set', () => {
    expect(scaleSummary(null, 0)).toBe('Defaults')
    expect(scaleSummary(24, 0)).toBe('Diameter 24 px')
    expect(scaleSummary(null, 1)).toBe('Normalisation of 1 channel')
    expect(scaleSummary(17.5, 2)).toBe('Diameter 17.5 px · normalisation of 2 channels')

    expect(thresholdsSummary(DEFAULT_CELLPOSE_MASK_SETTINGS)).toBe('Defaults')
    expect(
      thresholdsSummary({
        ...DEFAULT_CELLPOSE_MASK_SETTINGS,
        flowThreshold: 0.6,
        minSize: 30,
      }),
    ).toBe('Flow 0.6 · minimum size 30 px')
    expect(
      thresholdsSummary({
        flowThreshold: 0.4,
        cellprobThreshold: -1,
        minSize: 15,
        niter: 300,
      }),
    ).toBe('Cell probability -1 · 300 iterations')

    expect(stardistThresholdsSummary(DEFAULT_STARDIST_MASK_SETTINGS)).toBe('Defaults')
    expect(stardistThresholdsSummary({ probThreshold: 0.6, nmsThreshold: 0.4 })).toBe(
      'Probability 0.6 · overlap 0.4',
    )
  })
})

// plan 46, D1, D11.
describe('StarDist previews and exports', () => {
  const STARDIST_RUN: SegmentRun = {
    ...RUN,
    network: {
      model: 'stardist',
      inputs: [{ channels: ['DAPI'], merge: 'max' }],
      normalisation: { DAPI: { low: 10, high: 200 } },
      diameter: null,
    },
  }

  it('names the preview and the summary after the model that ran', () => {
    expect(previewLabel('stardist')).toBe('StarDist preview')
    expect(previewSummary(OUTLINES, STARDIST_RUN)).toBe(
      '1 cell · 20 × 30 px at level 1 · StarDist 6.4 s, 4 tiles',
    )
  })

  it('exports the input with its normalisation and the thresholds', () => {
    const options = segmentChannelOptions([channel('DAPI', 0)])
    const exported = buildStardistExport(
      'https://host/tonsil.ome.tiff#t=1',
      STARDIST_RUN,
      options,
      { probThreshold: 0.6, nmsThreshold: 0.3 },
    )

    expect(exported).toMatchObject({
      imageUrl: 'https://host/tonsil.ome.tiff',
      reader: 'tifffile',
      level: 1,
      plane: { z: 2 },
      region: STARDIST_RUN.rect,
      inputs: [
        {
          merge: 'max',
          channels: [{ key: 'DAPI', name: 'DAPI', index: 0, sample: null }],
        },
      ],
      normalisation: { DAPI: { low: 10, high: 200 } },
      masks: { probThreshold: 0.6, nmsThreshold: 0.3 },
    })
  })
})
