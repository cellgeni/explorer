import { describe, expect, it } from 'vitest'
import { packLabelIds } from './spatialDataLabelIds'
import {
  labelCentroid,
  labelCentroidLevel,
  readLabelCentroids,
  type LabelCentroidSource,
} from './spatialDataLabelCentroids'
import type { LabelLevelGeometry } from './spatialDataLabels'

// A label image given as rows of ids, read in `chunk`-sized chunks.
function labelSource(
  levels: readonly {
    readonly rows: readonly (readonly number[])[]
    readonly scale: number
  }[],
  chunk: number,
  requests: string[] = [],
): LabelCentroidSource {
  const geometry: LabelLevelGeometry[] = levels.map(({ rows, scale }) => ({
    width: rows[0]?.length ?? 0,
    height: rows.length,
    chunkWidth: chunk,
    chunkHeight: chunk,
    scaleX: scale,
    scaleY: scale,
  }))

  return {
    levels: geometry,
    ids: async (level, col, row) => {
      requests.push(`${level.toString()}/${col.toString()}/${row.toString()}`)
      const { rows } = levels[level] ?? { rows: [] }
      const meta = geometry[level] as LabelLevelGeometry
      const x0 = col * chunk
      const y0 = row * chunk
      const width = Math.min(chunk, meta.width - x0)
      const height = Math.min(chunk, meta.height - y0)
      const values: number[] = []

      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          values.push(rows[y0 + y]?.[x0 + x] ?? 0)
        }
      }

      return { ...packLabelIds(values, width, height), x0, y0 }
    },
  }
}

describe('label centroids', () => {
  it('averages pixel centres across chunks, in element coordinates', async () => {
    const requests: string[] = []
    const centroids = await readLabelCentroids(
      labelSource(
        [
          {
            rows: [
              [0, 7, 7, 0],
              [0, 7, 7, 0],
              [3, 0, 0, 0],
            ],
            scale: 1,
          },
        ],
        2,
        requests,
      ),
    )

    expect(requests.sort()).toEqual(['0/0/0', '0/0/1', '0/1/0', '0/1/1'])
    expect(centroids).toMatchObject({ level: 0, chunks: 4 })
    // Label 7 spans two chunks: columns 1–2, rows 0–1.
    expect(labelCentroid(centroids, 7)).toEqual({ x: 2, y: 1 })
    expect(labelCentroid(centroids, 3)).toEqual({ x: 0.5, y: 2.5 })
    expect(labelCentroid(centroids, 0)).toBeUndefined()
    expect(labelCentroid(centroids, 9)).toBeUndefined()
  })

  it('reads the finest level within the pixel budget and scales it to level 0', async () => {
    const source = labelSource(
      [
        { rows: Array.from({ length: 8 }, () => new Array<number>(8).fill(5)), scale: 1 },
        {
          rows: [
            [5, 5],
            [5, 6],
          ],
          scale: 4,
        },
      ],
      2,
    )

    expect(labelCentroidLevel(source.levels, 64)).toBe(0)
    expect(labelCentroidLevel(source.levels, 16)).toBe(1)
    expect(labelCentroidLevel(source.levels, 1)).toBe(1)

    const centroids = await readLabelCentroids(source, { maxPixels: 16 })

    expect(centroids.level).toBe(1)
    // Level-1 pixel (1, 1) covers level-0 pixels 4–8.
    expect(labelCentroid(centroids, 6)).toEqual({ x: 6, y: 6 })
    // Label 5 holds level-1 pixels (0, 0), (1, 0) and (0, 1).
    expect(labelCentroid(centroids, 5)?.x).toBeCloseTo(10 / 3)
    expect(labelCentroid(centroids, 5)?.y).toBeCloseTo(10 / 3)
  })

  it('stops when aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      readLabelCentroids(labelSource([{ rows: [[1]], scale: 1 }], 1), {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
