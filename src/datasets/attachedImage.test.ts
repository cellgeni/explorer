import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CYX,
  SPATIALDATA_IMAGE as IMAGE,
  SPATIALDATA_IMAGE_STORE as STORE,
  spatialDataImageStoreFiles as storeFiles,
} from '../test/spatialDataImageFixtures'
import {
  AttachedImagePlacementError,
  openAttachedImage,
  spatialDataImageElement,
} from './attachedImage'

function serve(files: ReadonlyMap<string, Uint8Array>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const bytes = files.get(url.pathname.replace(/^\/sample\.sdata\.zarr/, ''))

      // Object stores that deny listing answer missing keys with 403.
      return bytes === undefined
        ? new Response(null, { status: 403 })
        : new Response(Uint8Array.from(bytes), { status: 200 })
    }),
  )
}

async function open(
  options: { readonly inImagePixels?: boolean; readonly url?: string } = {},
) {
  const notes: string[] = []
  const opened = await openAttachedImage(options.url ?? IMAGE, {
    inImagePixels: options.inImagePixels ?? false,
    onProgress: (message) => notes.push(message),
  })

  return { ...opened, notes }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('spatialDataImageElement', () => {
  it('names the store and image of a path ending in images/<name>', () => {
    expect(spatialDataImageElement(IMAGE)).toEqual({ storeUrl: STORE, name: 'he' })
    expect(spatialDataImageElement(`${IMAGE}/?token=1#c=1`)).toEqual({
      storeUrl: `${STORE}?token=1`,
      name: 'he',
    })
    expect(
      spatialDataImageElement(
        'https://example.test/a/b.ome.zarr/images/morphology%20focus',
      ),
    ).toEqual({
      storeUrl: 'https://example.test/a/b.ome.zarr',
      name: 'morphology focus',
    })
  })

  it.each([
    'https://example.test/sample.zarr',
    'https://example.test/sample.zarr/0',
    'https://example.test/sample.zarr/labels/cells',
    'https://example.test/sample.zarr/images/he/0',
    'https://example.test/images/he',
    'https://example.test/sample.tif',
    'not a url',
  ])('is no image element for %s', (url) => {
    expect(spatialDataImageElement(url)).toBeNull()
  })
})

describe('openAttachedImage in a SpatialData store', () => {
  it("places the image by its element's transformation, in micrometres", async () => {
    serve(storeFiles({ unit: 'millimeter' }))
    const { loader, pixelFrame, notes } = await open()

    // 0.0005 mm per pixel, from (0.02, 0.01) mm.
    expect(loader.units.micrometersPerPixel).toBeCloseTo(0.5)
    expect(loader.tileBounds(0, 0, 0)).toMatchObject({ minX: 20, minY: 10 })
    expect(pixelFrame).toMatchObject({
      originX: 20,
      originY: 10,
      micrometersPerPixelX: expect.closeTo(0.5),
    })
    expect(notes).toEqual([
      expect.stringMatching(
        /^Attached image images\/he placed by its SpatialData transformation into coordinate system global, .* µm per unit \(axis unit millimeter\)$/,
      ),
    ])
  })

  it("opens the image's other channels the same way", async () => {
    serve(storeFiles({ unit: 'millimeter' }))
    const { openChannelLoader } = await open()
    const second = await openChannelLoader?.(`${IMAGE}#c=1`)

    expect(second?.units.micrometersPerPixel).toBeCloseTo(0.5)
    expect(second?.tileBounds(0, 0, 0)).toMatchObject({ minX: 20, minY: 10 })
  })

  it('keeps the image at the origin, scaled, when coordinates are in image pixels', async () => {
    serve(storeFiles({ unit: 'millimeter' }))
    const { loader, pixelFrame, notes } = await open({ inImagePixels: true })

    expect(loader.units.micrometersPerPixel).toBeCloseTo(0.5)
    expect(loader.tileBounds(0, 0, 0)).toMatchObject({ minX: 0, minY: 0 })
    expect(pixelFrame).toBeUndefined()
    expect(notes[0]).toContain(
      'only its scale is used, and the image stays at the origin',
    )
  })

  it('places an image with swapped and flipped axes, as the SpatialData reader does', async () => {
    serve(
      storeFiles({
        unit: 'micrometer',
        transformation: {
          // x = 0.5 * y_px + 10, y = -0.5 * x_px + 60.
          type: 'affine',
          input: CYX,
          output: {
            name: 'global',
            axes: [
              { name: 'c' },
              { name: 'x', unit: 'micrometer' },
              { name: 'y', unit: 'micrometer' },
            ],
          },
          affine: [
            [1, 0, 0, 0],
            [0, 0.5, 0, 10],
            [0, 0, -0.5, 60],
          ],
        },
      }),
    )
    const { loader } = await open()

    expect(loader.units.micrometersPerPixel).toBe(0.5)
    expect(loader.placement).toEqual({ a: 0, b: 1, c: 10, d: -1, e: 0, f: 60 })
  })

  it('places an image its transformation rotates, turned, as the SpatialData reader does', async () => {
    serve(
      storeFiles({
        unit: 'micrometer',
        transformation: {
          type: 'affine',
          input: CYX,
          output: {
            name: 'global',
            axes: [
              { name: 'c' },
              { name: 'x', unit: 'micrometer' },
              { name: 'y', unit: 'micrometer' },
            ],
          },
          // Turned by 30°: x = 0.866 * x_px - 0.5 * y_px + 10,
          // y = 0.5 * x_px + 0.866 * y_px + 20.
          affine: [
            [1, 0, 0, 0],
            [0, -0.5, 0.866, 10],
            [0, 0.866, 0.5, 20],
          ],
        },
      }),
    )
    const { loader } = await open()

    expect(loader.units.micrometersPerPixel).toBeCloseTo(1, 3)
    expect(loader.placement?.a).toBeCloseTo(0.866, 3)
    expect(loader.placement?.b).toBeCloseTo(-0.5, 3)
    expect(loader.placement?.d).toBeCloseTo(0.5, 3)
    expect(loader.placement?.e).toBeCloseTo(0.866, 3)
    expect([loader.placement?.c, loader.placement?.f]).toEqual([10, 20])
  })

  it('refuses an image its transformation flattens, as the SpatialData reader leaves it out', async () => {
    serve(
      storeFiles({
        unit: 'micrometer',
        transformation: {
          type: 'affine',
          input: CYX,
          output: {
            name: 'global',
            axes: [
              { name: 'c' },
              { name: 'x', unit: 'micrometer' },
              { name: 'y', unit: 'micrometer' },
            ],
          },
          // x and y both follow x_px + y_px: the image is a line.
          affine: [
            [1, 0, 0, 0],
            [0, 1, 1, 0],
            [0, 1, 1, 0],
          ],
        },
      }),
    )

    await expect(open()).rejects.toThrow(AttachedImagePlacementError)
    await expect(open()).rejects.toThrow(
      'The attached image images/he is placed into coordinate system global by a transformation that flattens it',
    )
  })

  it("keeps the group's own placement, saying why, when no length unit is declared", async () => {
    serve(storeFiles())
    const { loader, pixelFrame, openChannelLoader, notes } = await open()

    // The group's own scale of 1: the transformation, a sequence of scale and
    // translation, is not read as units.
    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(loader.tileBounds(0, 0, 0)).toMatchObject({ minX: 0, minY: 0 })
    expect(pixelFrame).toBeUndefined()
    expect(openChannelLoader).toBeUndefined()
    expect(notes).toEqual([
      "Attached image images/he is placed by its own scale and units, not its store's transformation: coordinate system global declares no length unit",
    ])
  })

  it("keeps the group's own placement when the image is not in the default coordinate system", async () => {
    const line = (system: string) => ({
      type: 'identity',
      input: CYX,
      output: {
        name: system,
        axes: [
          { name: 'c' },
          { name: 'y', unit: 'micrometer' },
          { name: 'x', unit: 'micrometer' },
        ],
      },
    })
    serve(
      storeFiles({
        unit: 'micrometer',
        // `he` is only in `aligned`, while two elements share `global`.
        transformation: line('aligned'),
        extra: {
          'images/other/.zgroup': { zarr_format: 2 },
          'images/other/.zattrs': {
            multiscales: [
              {
                axes: CYX.axes,
                datasets: [{ path: '0' }],
                coordinateTransformations: [line('global')],
              },
            ],
          },
          'shapes/cells/.zgroup': { zarr_format: 2 },
          'shapes/cells/.zattrs': {
            'encoding-type': 'ngff:shapes',
            coordinateTransformations: [line('global')],
          },
        },
      }),
    )
    const { loader, notes } = await open()

    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(notes).toEqual([
      "Attached image images/he is placed by its own scale and units, not its store's transformation: it has no transformation into coordinate system global",
    ])
  })

  it.each([
    ['is not SpatialData', { rootAttrs: {} }],
    ['has no consolidated metadata', { consolidated: false }],
  ])(
    'opens an image group of a store that %s on its own, without a note',
    async (_name, options) => {
      serve(storeFiles({ unit: 'millimeter', ...options }))
      const { loader, openChannelLoader, notes } = await open()

      expect(loader.units.micrometersPerPixel).toBe(1)
      expect(openChannelLoader).toBeUndefined()
      expect(notes).toEqual([])
    },
  )
})
