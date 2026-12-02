import { describe, expect, it, vi } from 'vitest'
import type { CellMeasurementCache } from '../data/cellMeasurementCache'
import { GeneRowReader } from '../data/geneValuesByRow'
import { openPlotsSource } from '../features/plots/usePlotsWorkflow'
import { micrometers } from '../data/coords'
import { fakeOmeZarrCellImage, fakeSegmentationMask } from '../test/cellImageFixtures'
import type { ImportedSegmentation } from './importedSegmentation'
import { SegmentedImageDataset } from './segmentedImageDataset'
import type { CellMeasurementProgress } from './segmentedImageModel'
import { SpatialDataShapesBuilder } from './spatialDataShapes'
import type { VectorSegmentationShapes } from './vectorSegmentation'
import type { VectorSegmentationReader } from './vectorSegmentationWorker'

// A 16 x 16 image of two channels, 1 µm/px: channel 0 is x + 16y, channel 1
// is 100 on the right half and 10 on the left.
async function image(levels = 1) {
  return fakeOmeZarrCellImage({
    width: 16,
    height: 16,
    channels: 2,
    levels,
    chunkSize: 8,
    pixel: (x, y, channel) => (channel === 0 ? x + y * 16 : x >= 8 ? 100 : 10),
  })
}

function square(x: number, y: number, size: number): number[] {
  return [x, y, x + size, y, x + size, y + size, x, y + size]
}

// Outlines in micrometres, as the segmentation reader gives them.
function shapes(
  rings: readonly (readonly [string, readonly number[]])[],
  extra: Partial<VectorSegmentationShapes> = {},
): VectorSegmentationShapes {
  const builder = new SpatialDataShapesBuilder()
  for (const [id, ring] of rings) builder.addPolygon(id, ring)
  return { ...builder.build(), ...extra }
}

async function dataset(
  outlines: VectorSegmentationShapes,
  options: {
    level?: number
    readVector?: VectorSegmentationReader
    cache?: CellMeasurementCache
    version?: string
  } = {},
) {
  const { open, url } = await image()
  const readVector = options.readVector ?? vi.fn(async () => outlines)
  return {
    readVector,
    dataset: new SegmentedImageDataset({
      imageUrl: url,
      openImage: (imageUrl) => open(imageUrl),
      readVector,
      cache: options.cache ?? null,
      fileVersion: async (fileUrl) => `${options.version ?? '1'} ${fileUrl}`,
      view: {
        segmentation: {
          url: 'https://example.test/cells.geoparquet',
          format: 'parquet',
          coordinates: 'pixels',
        },
        ...(options.level === undefined ? {} : { level: options.level }),
      },
    }),
  }
}

describe('SegmentedImageDataset', () => {
  it('makes each outline a cell and measures every channel under it', async () => {
    const { dataset: cells } = await dataset(
      shapes([
        ['a', square(2, 2, 2)],
        ['b', square(10, 4, 4)],
      ]),
      { level: 0 },
    )

    expect(await cells.genePanel()).toHaveLength(2)
    const [first, second] = await cells.genePanel()
    const rowIds = await cells.geneValuesRowIds()
    const reads = await cells.geneValues([first ?? '', second ?? ''])
    const byCell = (gene: number) => {
      const read = reads[gene]
      if (read === undefined || !('values' in read)) throw new Error('No values')
      return Object.fromEntries(
        Array.from(read.rows, (row, index) => [rowIds[row], read.values[index]]),
      )
    }

    // a: pixels (2..3, 2..3); b: (10..13, 4..7).
    expect(byCell(0)).toEqual({
      a: (34 + 35 + 50 + 51) / 4,
      b: 11.5 + 5.5 * 16,
    })
    expect(byCell(1)).toEqual({ a: 10, b: 100 })
    expect((await cells.meta()).platform).toBe('image-cells')
  })

  it('gives Plots and Python the channels as genes', async () => {
    const { dataset: cells } = await dataset(
      shapes([
        ['a', square(2, 2, 2)],
        ['b', square(10, 4, 4)],
      ]),
      { level: 0 },
    )
    const plots = await openPlotsSource(async () => cells, 'image', 'Image with cells')
    if (plots.kind !== 'ready') throw new Error('Plots unavailable')
    const [, second] = await cells.genePanel()
    const rows = new GeneRowReader(plots.source, ['b', 'a'])

    expect(Array.from(await rows.read(second ?? ''))).toEqual([100, 10])
    expect(await cells.metadataTracks()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'h5ad:area' })]),
    )
  })

  it('places cells at their centroids with their areas', async () => {
    const { dataset: cells } = await dataset(shapes([['a', square(2, 2, 2)]]), {
      level: 0,
    })
    const [point] = await cells.overview()

    expect(point?.cellId).toBe('a')
    expect(point?.position).toEqual({ x: micrometers(3), y: micrometers(3) })
    expect(point?.cellArea).toBe(4)
  })

  it('leaves out outlines off the image and renames repeated IDs', async () => {
    const { dataset: cells } = await dataset(
      shapes([
        ['a', square(2, 2, 2)],
        ['a', square(6, 6, 2)],
        ['far', square(40, 40, 2)],
      ]),
      { level: 0 },
    )

    expect(await cells.cellIds()).toEqual(['a', 'a-2'])
    expect(await cells.summary()).toMatchObject({
      cellCount: 2,
      outside: 1,
      renamed: 1,
      level: 0,
      micrometersPerPixel: 1,
    })
  })

  it('draws each cell’s outline named by the cell', async () => {
    const { dataset: cells } = await dataset(
      shapes([
        ['a', square(2, 2, 2)],
        ['a', square(6, 6, 2)],
      ]),
      { level: 0 },
    )
    await cells.cellIds()
    const batch = await cells.elements({
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(16),
      maxY: micrometers(16),
    })

    expect(batch.elements.map((element) => element.id).sort()).toEqual(['a', 'a-2'])
  })

  it('turns a table’s text columns and GeoJSON classes into class sets', async () => {
    const { dataset: cells } = await dataset(
      shapes(
        [
          ['a', square(2, 2, 2)],
          ['b', square(6, 6, 2)],
          ['c', square(10, 10, 2)],
        ],
        {
          classes: {
            names: ['Tumor'],
            colors: ['#c80000'],
            classOf: Int32Array.from([0, -1, 0]),
          },
          textColumns: [
            {
              name: 'cell_type',
              categories: ['T', 'B'],
              codes: Int32Array.from([0, 1, 0]),
            },
          ],
        },
      ),
      { level: 0 },
    )
    const groups = await cells.annotationGroups()
    const annotations = (
      await Promise.all(groups.map((group) => cells.annotations({ groupId: group.id })))
    ).flat()

    expect(groups.map((group) => group.label).sort()).toEqual(['cell_type', 'class'])
    expect(
      Object.fromEntries(
        annotations.map((annotation) => [
          annotation.label,
          [...annotation.cellIds].sort(),
        ]),
      ),
    ).toMatchObject({
      'cell_type: T': ['a', 'c'],
      'cell_type: B': ['b'],
      'class: Tumor': ['a', 'c'],
    })
  })

  it('measures at the default level for the cells’ size', async () => {
    // 4 x 4 cells hold 16 pixels at level 0 and 4 at level 1: level 0.
    const { dataset: cells } = await dataset(shapes([['a', square(2, 2, 4)]]))

    expect((await cells.summary()).level).toBe(0)
  })

  it('tells followers how far it has got', async () => {
    const { dataset: cells } = await dataset(shapes([['a', square(2, 2, 2)]]), {
      level: 0,
    })
    const seen: CellMeasurementProgress[] = []
    const stop = cells.followMeasurement((progress) => seen.push(progress))
    await cells.cellIds()
    stop()

    expect(seen[0]?.stage).toBe('outlines')
    expect(seen.at(-1)).toMatchObject({ stage: 'measuring', fraction: 1 })
    expect(seen.some((progress) => progress.channel !== undefined)).toBe(true)
  })

  it('reads channels measured on an earlier visit instead of their tiles', async () => {
    const kept = new Map<string, Float32Array>()
    const cache: CellMeasurementCache = {
      read: vi.fn(async (key: string) => kept.get(key) ?? null),
      write: vi.fn(async (key: string, values: Float32Array) => {
        kept.set(key, values)
      }),
    }
    const outlines = shapes([
      ['a', square(2, 2, 2)],
      ['b', square(10, 4, 4)],
    ])
    const first = (await dataset(outlines, { level: 0, cache })).dataset
    const values = async (cells: SegmentedImageDataset) =>
      (await cells.geneValues(await cells.genePanel())).map((read) =>
        'values' in read ? Array.from(read.values) : [],
      )
    const before = await values(first)

    expect((await first.summary()).channelsKept).toBe(0)
    expect(kept.size).toBe(2)

    const again = (await dataset(outlines, { level: 0, cache })).dataset
    expect(await values(again)).toEqual(before)
    expect(await again.summary()).toMatchObject({ channelsKept: 2, bytes: 0 })

    // An image or segmentation changed since is measured again.
    const changed = (await dataset(outlines, { level: 0, cache, version: '2' })).dataset
    expect((await changed.summary()).channelsKept).toBe(0)
  })

  it('uses the segmentation the image view read without reading it again', async () => {
    const outlines = shapes([['a', square(2, 2, 2)]])
    const { open, url } = await image()
    const readVector = vi.fn(async () => outlines)
    const source = {
      url: 'https://example.test/cells.geoparquet',
      format: 'parquet' as const,
      coordinates: 'pixels' as const,
    }
    const opened = {
      source,
      name: 'cells.geoparquet',
      polygons: outlines,
    } as unknown as ImportedSegmentation
    const cells = new SegmentedImageDataset({
      imageUrl: url,
      openImage: (imageUrl) => open(imageUrl),
      readVector,
      view: { segmentation: source, level: 0, opened },
    })

    expect(await cells.cellIds()).toEqual(['a'])
    expect(readVector).not.toHaveBeenCalled()
  })

  describe('label masks (34-D12)', () => {
    // An 8 x 8 mask over the 16 x 16 image: label 4 a 2 x 2 square of mask
    // pixels at (1, 1), label 2 one at (5, 3).
    const label = (x: number, y: number) =>
      x >= 1 && x <= 2 && y >= 1 && y <= 2 ? 4 : x === 5 && y === 3 ? 2 : 0
    const source = {
      url: 'https://example.test/cp_masks.tif',
      format: 'label-tiff' as const,
      coordinates: 'pixels' as const,
    }

    async function maskDataset(
      view: { level?: number; area?: number | null; levels?: number } = {},
    ) {
      const { open, url } = await image(view.levels)
      const { mask } = fakeSegmentationMask({ width: 8, height: 8, label })
      const opened = {
        source,
        name: 'cp_masks.tif',
        typicalCellArea: async () => view.area ?? null,
      } as unknown as ImportedSegmentation
      return new SegmentedImageDataset({
        imageUrl: url,
        openImage: (imageUrl) => open(imageUrl),
        openMask: async () => mask,
        cache: null,
        view: {
          segmentation: source,
          opened,
          ...(view.level === undefined ? {} : { level: view.level }),
        },
      })
    }

    it('makes each label a cell, named by it, and measures every channel', async () => {
      const cells = await maskDataset({ level: 0 })
      const reads = await cells.geneValues(await cells.genePanel())
      const rowIds = await cells.geneValuesRowIds()
      const byCell = (gene: number) => {
        const read = reads[gene]
        if (read === undefined || !('values' in read)) throw new Error('No values')
        return Object.fromEntries(
          Array.from(read.rows, (row, index) => [rowIds[row], read.values[index]]),
        )
      }

      expect(await cells.cellIds()).toEqual(['2', '4'])
      // Label 4: image pixels (2..5, 2..5); label 2: (10..11, 6..7).
      expect(byCell(0)).toEqual({ 4: 3.5 + 3.5 * 16, 2: 10.5 + 6.5 * 16 })
      expect(byCell(1)).toEqual({ 4: 10, 2: 100 })
      const [first, second] = await cells.overview()
      expect(first).toMatchObject({ cellId: '2', cellArea: 4 })
      expect(second?.position).toEqual({ x: micrometers(4), y: micrometers(4) })
      expect(await cells.annotationGroups()).toEqual([])
      expect(await cells.summary()).toMatchObject({
        cellCount: 2,
        segmentationName: 'cp_masks.tif',
        level: 0,
      })
    })

    it('measures at the default level for the mask’s typical cell', async () => {
      // 100 µm² cells hold 25 pixels at level 1 and 6 at level 2: level 1.
      const typical = await maskDataset({ area: 100, levels: 3 })
      expect((await typical.summary()).level).toBe(1)
      // None found: the image's default level.
      const unknown = await maskDataset({ area: null, levels: 3 })
      expect((await unknown.summary()).level).toBe(2)
    })
  })
})
