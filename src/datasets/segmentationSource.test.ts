import { describe, expect, it } from 'vitest'
import {
  attachedLabelsFormat,
  segmentationFormatFromFileName,
  segmentationFormatFromName,
  segmentationLinkFor,
  segmentationLinkRefusal,
  segmentationSourceFromLink,
  segmentationSourceName,
} from './segmentationSource'

describe('segmentationFormatFromName', () => {
  it('reads the format from the extension, before a query or hash', () => {
    expect(segmentationFormatFromName('https://x/a_cp_masks.tif?sig=1')).toBe(
      'label-tiff',
    )
    expect(segmentationFormatFromName('mask.OME.TIFF')).toBe('label-tiff')
    expect(segmentationFormatFromName('https://x/labels.zarr/')).toBe('label-zarr')
    expect(segmentationFormatFromName('https://x/labels/zarr.json')).toBe('label-zarr')
    expect(segmentationFormatFromName('https://x/img_seg.npy')).toBe('label-npy')
    expect(segmentationFormatFromName('https://x/masks.NPZ#array=cells')).toBe(
      'label-npy',
    )
    expect(segmentationFormatFromName('https://x/masks.npy.gz')).toBeNull()
    expect(segmentationFormatFromName('cells.geojson.gz')).toBe('geojson')
    expect(segmentationFormatFromName('cells.json#x')).toBe('geojson')
    expect(segmentationFormatFromName('cells.parquet')).toBe('parquet')
    expect(segmentationFormatFromName('cells.csv.gz')).toBe('wkt')
    expect(segmentationFormatFromName('cells.wkt')).toBe('wkt')
  })

  it("reads a picked file's whole name, # and ? included", () => {
    expect(segmentationFormatFromFileName('Sample#1_cp_masks.tif')).toBe('label-tiff')
    expect(segmentationFormatFromFileName('cells?v2.geojson')).toBe('geojson')
    expect(segmentationFormatFromFileName('cells.wkt#old')).toBeNull()
  })

  it('refuses gzipped binary formats and unknown names', () => {
    expect(segmentationFormatFromName('mask.tif.gz')).toBeNull()
    expect(segmentationFormatFromName('cells.parquet.gz')).toBeNull()
    expect(segmentationFormatFromName('https://x/download?id=3')).toBeNull()
  })
})

describe('attachedLabelsFormat', () => {
  it('takes the set format, else the name, else OME-Zarr', () => {
    expect(
      attachedLabelsFormat('https://x/outs/cell_boundaries.parquet', undefined),
    ).toBe('parquet')
    expect(attachedLabelsFormat('https://x/cells.geojson', undefined)).toBe('geojson')
    expect(attachedLabelsFormat('https://x/masks.tif', undefined)).toBe('label-tiff')
    expect(attachedLabelsFormat('https://x/a-label.zarr', undefined)).toBe('label-zarr')
    // Stores whose names tell no format were read as OME-Zarr before.
    expect(attachedLabelsFormat('https://x/a-label.zarr.zip', undefined)).toBe(
      'label-zarr',
    )
    expect(attachedLabelsFormat('https://x/a.zarr/0', undefined)).toBe('label-zarr')
    expect(attachedLabelsFormat('https://x/download?id=7', 'wkt')).toBe('wkt')
  })
})

describe('segmentation links', () => {
  it('writes only what the name does not tell', () => {
    expect(
      segmentationLinkFor({
        url: 'https://x/cells.csv',
        format: 'wkt',
        coordinates: 'micrometers',
      }),
    ).toEqual({ url: 'https://x/cells.csv', units: 'micrometers' })
    expect(
      segmentationLinkFor({
        url: 'https://x/get?id=1',
        format: 'label-tiff',
        coordinates: 'micrometers',
      }),
    ).toEqual({ url: 'https://x/get?id=1', format: 'label-tiff' })
    expect(
      segmentationLinkFor({
        url: 'local.geojson',
        file: new Blob(['{}']),
        format: 'geojson',
        coordinates: 'pixels',
      }),
    ).toBeUndefined()
  })

  it('reads a link back into a source', () => {
    expect(
      segmentationSourceFromLink({ url: 'https://x/get?id=1', format: 'parquet' }),
    ).toEqual({ url: 'https://x/get?id=1', format: 'parquet', coordinates: 'pixels' })
    expect(
      segmentationSourceFromLink({ url: 'https://x/a.wkt', units: 'micrometers' }),
    ).toEqual({ url: 'https://x/a.wkt', format: 'wkt', coordinates: 'micrometers' })
    expect(segmentationSourceFromLink({ url: 'https://x/get', format: 'svg' })).toBeNull()
  })

  it('reads the segmentation of a link from the web or a path on this site only', () => {
    for (const url of [
      'data:application/json,{"type":"FeatureCollection","features":[]}',
      'blob:https://explorer.example/6f2c',
      'javascript:alert(1)',
      'file:///tmp/cells.geojson',
      'ftp://x/cells.geojson',
      'cells.geojson',
    ]) {
      expect(segmentationSourceFromLink({ url, format: 'geojson' }), url).toBeNull()
      expect(segmentationLinkRefusal({ url }), url).toMatch(
        /^Segmentation skipped: ".*" is not a web address: it does not start with https:\/\/ or http:\/\//,
      )
    }

    for (const url of [
      'https://x/cells.geojson',
      'http://x/cells.geojson',
      '/masks/cells.geojson',
      './cells.geojson',
      '../masks/cells.geojson',
    ]) {
      expect(segmentationSourceFromLink({ url })).toEqual({
        url,
        format: 'geojson',
        coordinates: 'pixels',
      })
      expect(segmentationLinkRefusal({ url }), url).toBeNull()
    }
  })

  it('cuts a long refused address in its message', () => {
    const url = `data:text/plain,${'x'.repeat(5000)}`

    expect(segmentationLinkRefusal({ url })?.length).toBeLessThan(400)
  })

  it('names a source by its last path part', () => {
    expect(segmentationSourceName('https://x/a%20b/cp_masks.tif?x=1')).toBe(
      'cp_masks.tif',
    )
    expect(segmentationSourceName('https://x/labels.zarr/')).toBe('labels.zarr')
  })
})
