import { describe, expect, it } from 'vitest'
import {
  imagePixels,
  micrometers,
  type BBox,
  type ImageFramePlacement,
} from '../data/coords'
import type { ImagePyramidLoader, ImagePyramidVolumeLevel } from '../data/imagePyramid'
import type { MorphologyImage } from '../data/morphologyImage'
import { FADED_CELL_ALPHA } from './deckLayerColors'
import type { OverviewCellDatum, TranscriptPointDatum } from './deckLayerTypes'
import {
  packVolumeCells,
  packVolumeTranscripts,
  volumeCellsNote,
  volumeOverlayFrame,
  volumeTranscriptsNote,
  volumeWorldPoint,
  type VolumeFrame,
} from './volumeOverlay'

// A 200 × 100 µm image in 100 × 50 pixels of 2 µm, 10 planes 3 µm apart: a
// box 200 × 100 × 30 µm.
const LEVEL: ImagePyramidVolumeLevel = {
  level: 0,
  width: 100,
  height: 50,
  depth: 10,
  voxelSize: { x: 2, y: 2, z: 3 },
}

function image(
  options: {
    readonly origin?: { readonly x: number; readonly y: number }
    readonly placement?: ImageFramePlacement
    readonly zPlane?: number
    readonly sizeZ?: number
  } = {},
): Pick<MorphologyImage, 'loader' | 'zStack'> {
  const origin = options.origin ?? { x: 0, y: 0 }
  const loader = {
    imageWidth: imagePixels(100),
    imageHeight: imagePixels(50),
    units: {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(2),
      origin: 'top-left',
      imageYAxis: 'down',
    },
    tileBounds: (): BBox => ({
      minX: micrometers(origin.x),
      minY: micrometers(origin.y),
      maxX: micrometers(origin.x + 4),
      maxY: micrometers(origin.y + 4),
    }),
    ...(options.placement === undefined ? {} : { placement: options.placement }),
  } as unknown as ImagePyramidLoader

  return {
    loader,
    zStack: { sizeZ: options.sizeZ ?? 10, zPlane: options.zPlane ?? 4 },
  }
}

function frameOf(
  options: Parameters<typeof image>[0] = {},
  level: ImagePyramidVolumeLevel = LEVEL,
): VolumeFrame {
  const frame = volumeOverlayFrame(level, image(options))

  if (frame === null) {
    throw new Error('No frame.')
  }

  return frame
}

describe('volumeOverlayFrame', () => {
  it('is the volume box, with the plane the 2D view shows', () => {
    const frame = frameOf()

    expect(frame.size).toEqual([200, 100, 30])
    expect(frame.zMicrometers).toBe(true)
    // Plane index 4 is centred 4.5 planes of 3 µm from the near face: 1.5 µm
    // before the middle of the 30 µm box.
    expect(frame.plane).toEqual({ index: 4, count: 10, worldZ: -1.5 })
  })

  it('has no frame without a level or an image', () => {
    expect(volumeOverlayFrame(null, image())).toBeNull()
    expect(volumeOverlayFrame(LEVEL, null)).toBeNull()
  })

  it('does not know z in micrometres when the image gives no plane spacing', () => {
    const frame = frameOf({}, { ...LEVEL, voxelSize: { x: 2, y: 2 } })

    // A plane as thick as a voxel is wide, as the volume itself draws it.
    expect(frame.size).toEqual([200, 100, 20])
    expect(frame.zMicrometers).toBe(false)
  })

  it('takes the middle plane for an image that does not name one', () => {
    const frame = volumeOverlayFrame(LEVEL, { loader: image().loader })

    expect(frame?.plane).toEqual({ index: 4, count: 10, worldZ: -1.5 })
  })

  it('refuses a placement that cannot be undone', () => {
    const squashed: ImageFramePlacement = {
      a: 1,
      b: 1,
      c: micrometers(0),
      d: 1,
      e: 1,
      f: micrometers(0),
    }

    expect(volumeOverlayFrame(LEVEL, image({ placement: squashed }))).toBeNull()
  })
})

describe('volumeWorldPoint', () => {
  it('puts the image corners at the box corners, y rising up the screen', () => {
    const frame = frameOf()

    expect(volumeWorldPoint(frame, 0, 0, 0)).toEqual([-100, 50, -15])
    expect(volumeWorldPoint(frame, 200, 100, 30)).toEqual([100, -50, 15])
    expect(volumeWorldPoint(frame, 100, 50, 15)).toEqual([0, 0, 0])
  })

  it('measures an image that does not start at the data origin from its corner', () => {
    const frame = frameOf({ origin: { x: 1000, y: 2000 } })

    expect(volumeWorldPoint(frame, 1000, 2000, 0)).toEqual([-100, 50, -15])
    expect(volumeWorldPoint(frame, 1200, 2100, 30)).toEqual([100, -50, 15])
    expect(volumeWorldPoint(frame, 1050, 2025, 6)).toEqual([-50, 25, -9])
  })

  it('puts a point without its own z on the plane the 2D view shows', () => {
    const frame = frameOf({ zPlane: 9 })

    // The last plane's centre, 1.5 µm before the far face.
    expect(volumeWorldPoint(frame, 100, 50)[2]).toBe(13.5)
    expect(volumeWorldPoint(frame, 100, 50, Number.NaN)[2]).toBe(13.5)
    expect(volumeWorldPoint(frame, 100, 50, 6)[2]).toBe(-9)
  })

  it('puts every point on the plane when the image gives no plane spacing', () => {
    const frame = frameOf({}, { ...LEVEL, voxelSize: { x: 2, y: 2 } })

    expect(volumeWorldPoint(frame, 100, 50, 6)[2]).toBe(frame.plane.worldZ)
  })

  it('reaches the edges of a coarse level whose pixels do not divide the image', () => {
    // 99 columns of 200 / 99 µm, as a level of an odd-sized image has.
    const frame = frameOf(
      {},
      { ...LEVEL, width: 99, voxelSize: { x: 200 / 99, y: 2, z: 3 } },
    )

    expect(frame.size[0]).toBeCloseTo(200)
    expect(volumeWorldPoint(frame, 0, 0)[0]).toBeCloseTo(-100)
    expect(volumeWorldPoint(frame, 200, 0)[0]).toBeCloseTo(100)
  })

  it("undoes a flip the dataset places the image with, as the volume doesn't apply it", () => {
    // Rows run up the dataset's y: data y = 100 - frame y.
    const frame = frameOf({
      placement: {
        a: 1,
        b: 0,
        c: micrometers(0),
        d: 0,
        e: -1,
        f: micrometers(100),
      },
    })

    // Data y = 100 is the frame's top row, which the volume draws at the top.
    expect(volumeWorldPoint(frame, 0, 100)).toEqual([-100, 50, -1.5])
    expect(volumeWorldPoint(frame, 200, 0)).toEqual([100, -50, -1.5])
  })

  it('undoes a swap of the axes', () => {
    // Data x = frame y, data y = frame x.
    const frame = frameOf({
      placement: {
        a: 0,
        b: 1,
        c: micrometers(0),
        d: 1,
        e: 0,
        f: micrometers(0),
      },
    })

    // Data (50, 150) is frame (150, 50): three quarters across, half down.
    expect(volumeWorldPoint(frame, 50, 150)).toEqual([50, 0, -1.5])
  })
})

function cell(
  index: number,
  overrides: Partial<Mutable<OverviewCellDatum>> = {},
): OverviewCellDatum {
  return {
    id: `cell-${index.toString()}`,
    position: [50 + index, -(25 + index), 0],
    radiusPixels: 6,
    fillColor: [72, 68, 58, 200],
    ...overrides,
  }
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] }

// RGBA for each cell: red, with an alpha each.
function colorsOf(alphas: readonly number[]): Uint8Array {
  return Uint8Array.from(alphas.flatMap((alpha) => [255, 0, 0, alpha]))
}

describe('packVolumeCells', () => {
  const frame = frameOf()

  it('draws a cell at its own z, else on the plane the 2D view shows (z source)', () => {
    const cells = [cell(0, { z: 6 }), cell(1), cell(2, { z: Number.NaN })]
    const packed = packVolumeCells({
      cells,
      colors: colorsOf([200, 200, 200]),
      hidden: null,
      frame,
      fillOpacity: 1,
      limit: null,
    })

    expect(packed.length).toBe(3)
    expect([...packed.positions]).toEqual([
      // x 50 µm and y 25 µm: a quarter across and down.
      -50, 25, -9,
      // Without z, on the plane shown.
      -49, 24, -1.5, -48, 23, -1.5,
    ])
    expect(packed.ownZ).toBe(1)
  })

  it('ignores a cell z when the image gives no plane spacing', () => {
    const noSpacing = frameOf({}, { ...LEVEL, voxelSize: { x: 2, y: 2 } })
    const packed = packVolumeCells({
      cells: [cell(0, { z: 6 })],
      colors: colorsOf([200]),
      hidden: null,
      frame: noSpacing,
      fillOpacity: 1,
      limit: null,
    })

    expect(packed.positions[2]).toBe(noSpacing.plane.worldZ)
    expect(packed.ownZ).toBe(0)
  })

  it('takes colours from the main view, with the Cells fill opacity as the alpha', () => {
    const packed = packVolumeCells({
      cells: [cell(0), cell(1)],
      colors: Uint8Array.from([10, 20, 30, 200, 40, 50, 60, 120]),
      hidden: null,
      frame,
      fillOpacity: 0.5,
      limit: null,
    })

    expect([...packed.colors]).toEqual([10, 20, 30, 128, 40, 50, 60, 128])
  })

  it('draws radii in micrometres, from the area when the cell has one', () => {
    const packed = packVolumeCells({
      cells: [cell(0, { radiusMicrometers: 4.5 }), cell(1)],
      colors: colorsOf([200, 200]),
      hidden: null,
      frame,
      fillOpacity: 1,
      limit: null,
    })

    expect([...packed.radii]).toEqual([4.5, 6])
  })

  it('leaves out faded cells (hidden classes) and those the Python console hides', () => {
    const cells = [cell(0), cell(1), cell(2), cell(3)]
    const packed = packVolumeCells({
      cells,
      colors: colorsOf([200, FADED_CELL_ALPHA, 200, 200]),
      hidden: Uint8Array.from([0, 0, 1, 0]),
      frame,
      fillOpacity: 1,
      limit: null,
    })

    expect([...packed.cellIndex]).toEqual([0, 3])
    expect(packed.total).toBe(4)
    expect(packed.eligible).toBe(2)
  })

  describe('budget', () => {
    const many = Array.from({ length: 1000 }, (_, index) => cell(index))
    const opaque = colorsOf(many.map(() => 200))

    it('draws every cell up to the limit, and a null limit draws all', () => {
      const atLimit = packVolumeCells({
        cells: many,
        colors: opaque,
        hidden: null,
        frame,
        fillOpacity: 1,
        limit: 1000,
      })
      const unlimited = packVolumeCells({
        cells: many,
        colors: opaque,
        hidden: null,
        frame,
        fillOpacity: 1,
        limit: null,
      })

      expect(atLimit.length).toBe(1000)
      expect(unlimited.length).toBe(1000)
    })

    it('draws an even sample of about the limit above it, the same whatever the colours', () => {
      const sampled = packVolumeCells({
        cells: many,
        colors: opaque,
        hidden: null,
        frame,
        fillOpacity: 1,
        limit: 100,
      })
      const recoloured = packVolumeCells({
        cells: many,
        colors: colorsOf(many.map((_, index) => 150 + (index % 50))),
        hidden: null,
        frame,
        fillOpacity: 0.3,
        limit: 100,
      })

      expect(sampled.length).toBeGreaterThanOrEqual(98)
      expect(sampled.length).toBeLessThanOrEqual(102)
      expect(sampled.eligible).toBe(1000)
      expect(recoloured.cellIndex).toEqual(sampled.cellIndex)
      // Spread through the cells, not the first hundred.
      expect(Math.max(...sampled.cellIndex)).toBeGreaterThan(900)
    })

    it('counts the limit among the cells the colours leave drawn', () => {
      const half = packVolumeCells({
        cells: many,
        colors: colorsOf(many.map((_, index) => (index % 2 === 0 ? 200 : 0))),
        hidden: null,
        frame,
        fillOpacity: 1,
        limit: 100,
      })

      expect(half.eligible).toBe(500)
      expect(half.length).toBeGreaterThanOrEqual(98)
      expect(half.length).toBeLessThanOrEqual(102)
      expect([...half.cellIndex].every((index) => index % 2 === 0)).toBe(true)
    })
  })
})

function transcript(
  id: string,
  x: number,
  y: number,
  zLocation?: number,
): TranscriptPointDatum {
  return {
    id,
    position: [x, -y, 0],
    featureName: 'EPCAM',
    fovName: null,
    cellId: null,
    qv: 30,
    ...(zLocation === undefined ? {} : { zLocation }),
    fillColor: [76, 211, 194, 235],
  }
}

describe('packVolumeTranscripts', () => {
  const frame = frameOf()

  it('draws a transcript at its own z, else on the plane the 2D view shows', () => {
    const points = [transcript('a', 50, 25, 6), transcript('b', 150, 75)]
    const packed = packVolumeTranscripts({ points, frame, opacity: 1 })

    expect(packed.length).toBe(2)
    expect([...packed.positions]).toEqual([-50, 25, -9, 50, -25, -1.5])
    expect(packed.ownZ).toBe(1)
    // In the order given, which a pick's index finds again.
    expect(packed.points).toBe(points)
  })

  it('draws in the colours of the 2D view, with the transcript opacity', () => {
    const packed = packVolumeTranscripts({
      points: [transcript('a', 0, 0, 0)],
      frame,
      opacity: 0.5,
    })

    expect([...packed.colors]).toEqual([76, 211, 194, 118])
  })

  it('draws nothing for no transcripts', () => {
    const packed = packVolumeTranscripts({ points: [], frame, opacity: 1 })

    expect(packed.length).toBe(0)
  })
})

describe('volumeCellsNote', () => {
  const frame = frameOf({ zPlane: 6 })
  const points = (overrides: Partial<Parameters<typeof volumeCellsNote>[0]>) => ({
    length: 120,
    positions: new Float32Array(),
    radii: new Float32Array(),
    colors: new Uint8Array(),
    cellIndex: new Uint32Array(),
    total: 120,
    eligible: 120,
    ownZ: 0,
    ...overrides,
  })

  it('says nothing without cells', () => {
    expect(
      volumeCellsNote(points({ total: 0, length: 0, eligible: 0 }), frame),
    ).toBeNull()
  })

  it('says which plane cells without a z are drawn on', () => {
    expect(volumeCellsNote(points({}), frame)).toBe(
      'Cells: 120, on z plane 7 of 10 (the cells have no z).',
    )
  })

  it('says why, when the image gives no z spacing', () => {
    const unknown = frameOf({ zPlane: 6 }, { ...LEVEL, voxelSize: { x: 2, y: 2 } })

    expect(volumeCellsNote(points({ ownZ: 0 }), unknown)).toBe(
      'Cells: 120, on z plane 7 of 10 (the image gives no z spacing).',
    )
  })

  it('says when cells are at their own z, and when only some are', () => {
    expect(volumeCellsNote(points({ ownZ: 120 }), frame)).toBe(
      'Cells: 120, at their own z.',
    )
    expect(volumeCellsNote(points({ ownZ: 100 }), frame)).toBe(
      'Cells: 120, 100 at their own z and 20 on z plane 7 of 10.',
    )
  })

  it('says what was left out, and what was sampled', () => {
    expect(volumeCellsNote(points({ total: 200, eligible: 120 }), frame)).toBe(
      'Cells: 120 of 200 (faded or hidden cells are left out), on z plane 7 of 10 (the cells have no z).',
    )
    expect(
      volumeCellsNote(points({ total: 1500, eligible: 1500, length: 1000 }), frame),
    ).toBe(
      "Cells: 1,000 of 1,500 (sampled to the 2D view's cell limit), on z plane 7 of 10 (the cells have no z).",
    )
  })
})

describe('volumeTranscriptsNote', () => {
  const frame = frameOf({ zPlane: 6 })
  const points = (length: number, ownZ: number) => ({
    length,
    positions: new Float32Array(),
    colors: new Uint8Array(),
    points: [],
    ownZ,
  })

  it('counts the transcripts of the 2D view region at their z, with the Min QV', () => {
    expect(
      volumeTranscriptsNote(
        points(52310, 52310),
        { kind: 'points', hitLimit: false },
        frame,
        20,
      ),
    ).toBe("Transcripts: 52,310 in the 2D view's region (Min QV 20), at their own z.")
  })

  it('says when the read stopped at the point limit', () => {
    expect(
      volumeTranscriptsNote(
        points(100000, 100000),
        { kind: 'points', hitLimit: true },
        frame,
        0,
      ),
    ).toBe(
      "Transcripts: 100,000, stopped at the exact point limit; the 2D view's region has more (Min QV 0), at their own z.",
    )
  })

  it('says where transcripts with no z are drawn', () => {
    expect(
      volumeTranscriptsNote(
        points(40, 0),
        { kind: 'points', hitLimit: false },
        frame,
        20,
      ),
    ).toBe(
      "Transcripts: 40 in the 2D view's region (Min QV 20), on z plane 7 of 10 (the transcripts have no z).",
    )
  })

  it('says why density squares are not drawn, and passes on the 2D view messages', () => {
    expect(volumeTranscriptsNote(points(0, 0), { kind: 'density' }, frame, 20)).toContain(
      'density squares',
    )
    expect(
      volumeTranscriptsNote(
        points(0, 0),
        { kind: 'message', message: 'Select genes.' },
        frame,
        20,
      ),
    ).toBe('Transcripts: Select genes.')
    expect(volumeTranscriptsNote(points(0, 0), { kind: 'loading' }, frame, 20)).toBe(
      'Transcripts: loading.',
    )
    expect(
      volumeTranscriptsNote(points(0, 0), { kind: 'points', hitLimit: false }, frame, 20),
    ).toBe("Transcripts: none in the 2D view's region (Min QV 20).")
  })
})
