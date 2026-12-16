import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { micrometers } from '../../data/coords'
import type { ImportedSegmentation } from '../../datasets/importedSegmentation'
import { testSegmentRegionModel } from '../../test/sectionModels'
import {
  segmentationSummary,
  segmentationViewStatus,
  useSegmentationSectionModel,
  type SegmentationSectionModel,
} from './segmentationSectionModel'

const source = { url: 'cells.wkt', format: 'wkt', coordinates: 'pixels' } as const
const viewport = {
  bbox: {
    minX: micrometers(0),
    minY: micrometers(0),
    maxX: micrometers(100),
    maxY: micrometers(100),
  },
  viewState: {
    target: [50, 50, 0] as [number, number, number],
    zoom: -3,
    minZoom: -8,
    maxZoom: 8,
  },
}

function segmentation(overrides: Partial<ImportedSegmentation>): ImportedSegmentation {
  return {
    source,
    name: 'cells.wkt',
    estimateCount: () => 0,
    outlines: async () => ({ elements: [] }),
    ...overrides,
  }
}

describe('segmentationViewStatus', () => {
  it('reports what the boundary request drew or why it drew nothing', () => {
    const base = {
      boundaryCellLimit: 50,
      segmentation: segmentation({ shapeCount: 10 }),
      currentViewport: viewport,
      showOutlines: true,
    }

    expect(
      segmentationViewStatus({
        ...base,
        boundaryState: { status: 'ready', url: 'x', cellCount: 7 },
      }),
    ).toEqual({ kind: 'drawn', count: 7 })
    expect(
      segmentationViewStatus({
        ...base,
        boundaryState: { status: 'ready', url: 'x', cellCount: 0, overLimit: {} },
      }),
    ).toEqual({ kind: 'zoom-in' })
    expect(
      segmentationViewStatus({
        ...base,
        boundaryState: { status: 'loading', url: 'x' },
      }),
    ).toEqual({ kind: 'loading' })
    expect(
      segmentationViewStatus({
        ...base,
        showOutlines: false,
        boundaryState: { status: 'idle' },
      }),
    ).toEqual({ kind: 'none' })
  })

  it('estimates outlines deferred by the boundary limit, about so for a mask', () => {
    expect(
      segmentationViewStatus({
        boundaryCellLimit: 50,
        boundaryState: { status: 'idle' },
        segmentation: segmentation({ shapeCount: 1000, estimateCount: () => 600 }),
        currentViewport: viewport,
        showOutlines: true,
      }),
    ).toEqual({ kind: 'over-limit', count: 600, estimated: false, limit: 50 })
    expect(
      segmentationViewStatus({
        boundaryCellLimit: 50,
        boundaryState: { status: 'idle' },
        segmentation: segmentation({ estimateCount: () => 80 }),
        currentViewport: viewport,
        showOutlines: true,
      }),
    ).toEqual({ kind: 'over-limit', count: 80, estimated: true, limit: 50 })
  })
})

describe('segmentationSummary', () => {
  // An image's header said "None" while a Segment Region preview was drawn
  // (a11y-ui review ISS-192).
  it('counts a Segment Region preview with the imported segmentation', () => {
    const preview = {
      cellCount: 25,
      previewLabel: 'Cellpose-SAM preview',
      summary: '',
      stale: false,
      updating: false,
    }
    const header = (
      state: SegmentationSectionModel['state'],
      region: Parameters<typeof testSegmentRegionModel>[0] | null,
    ) =>
      segmentationSummary({
        state,
        show: true,
        cells: null,
        segmentRegion: region === null ? null : testSegmentRegionModel(region),
      } as unknown as SegmentationSectionModel)
    const ready = {
      status: 'ready',
      source,
      segmentation: { source, name: 'cells.wkt', shapeCount: 1_501 },
    } as unknown as SegmentationSectionModel['state']

    expect(header({ status: 'idle' }, null)).toBe('None')
    expect(header({ status: 'idle' }, {})).toBe('None')
    expect(header({ status: 'idle' }, { result: preview })).toBe('Preview · 25 cells')
    expect(header({ status: 'idle' }, { result: preview, previewShown: false })).toBe(
      'Preview · Hidden',
    )
    expect(header(ready, { result: preview })).toBe('1,501 outlines · preview 25 cells')
  })
})

describe('useSegmentationSectionModel', () => {
  // A file as a directory picker gives it, with its path from the folder.
  const picked = (path: string) => {
    const file = new File(['{}'], path.slice(path.lastIndexOf('/') + 1))
    Object.defineProperty(file, 'webkitRelativePath', { value: path })
    return file
  }

  it('opens a picked folder as an OME-Zarr label image, once it is a Zarr group', () => {
    const load = vi.fn()
    const { result } = renderHook(() =>
      useSegmentationSectionModel({
        appendDebugEvent: vi.fn(),
        boundaryCellLimit: 50,
        boundaryState: { status: 'idle' },
        controller: {
          state: { status: 'idle' },
          segmentation: null,
          load,
          clear: vi.fn(),
          viewportCellCount: undefined,
        },
        currentViewport: null,
        outlineColor: '#4ade80',
        outlineOpacity: 1,
        setOutlineColor: vi.fn(),
        setOutlineOpacity: vi.fn(),
        setShowOutlines: vi.fn(),
        showOutlines: true,
      }),
    )

    expect(result.current.onLoadFolder([picked('labels/cells/0/.zarray')])).toBe(
      "labels is not a Zarr group: it has no .zattrs or zarr.json. Choose the label image's own folder.",
    )
    expect(result.current.onLoadFolder([new File(['x'], 'mask.tif')])).toBe(
      'Choose the folder of an OME-Zarr label image.',
    )
    expect(load).not.toHaveBeenCalled()

    expect(
      result.current.onLoadFolder([picked('cells/.zattrs'), picked('cells/0/.zarray')]),
    ).toBeNull()
    expect(load).toHaveBeenCalledWith({
      url: 'cells',
      folder: expect.objectContaining({ name: 'cells' }),
      format: 'label-zarr',
      coordinates: 'pixels',
    })
  })
})
