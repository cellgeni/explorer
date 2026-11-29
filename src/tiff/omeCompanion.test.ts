import { describe, expect, it } from 'vitest'
import {
  OmeCompanionFileError,
  omeCompanionUrl,
  requireOmeCompanionUrl,
} from './omeCompanion'

const IMAGE = 'https://data.example/run/stain_0001.ome.tif'

describe('the files an OME-XML names beside an image', () => {
  it('resolves a relative name against the image, as it always did', () => {
    expect(omeCompanionUrl(IMAGE, 'stain_0000.ome.tif')).toBe(
      'https://data.example/run/stain_0000.ome.tif',
    )
    expect(omeCompanionUrl(IMAGE, 'stain%200000.ome.tif')).toBe(
      'https://data.example/run/stain%200000.ome.tif',
    )
    expect(omeCompanionUrl(IMAGE, '../other/stain_0000.ome.tif')).toBe(
      'https://data.example/other/stain_0000.ome.tif',
    )
    expect(omeCompanionUrl(IMAGE, '/run/stain_0000.ome.tif')).toBe(
      'https://data.example/run/stain_0000.ome.tif',
    )
    // The hash of the image selecting one of its IFDs is dropped.
    expect(omeCompanionUrl(`${IMAGE}#ifd=2`, 'stain_0000.ome.tif')).toBe(
      'https://data.example/run/stain_0000.ome.tif',
    )
  })

  // A signed address of the image does not reach its companions: the query is
  // dropped, as `new URL(name, image)` always dropped it.
  it('finds a companion beside a Zenodo file at its own /content address', () => {
    expect(
      omeCompanionUrl(
        'https://zenodo.org/api/records/1/files/stain_0001.ome.tif/content',
        'stain 0000.ome.tif',
      ),
    ).toBe('https://zenodo.org/api/records/1/files/stain%200000.ome.tif/content')
    expect(
      omeCompanionUrl(
        'https://zenodo.org/api/records/1/files/stain_0001.ome.tif/content',
        'https://elsewhere.example/stain_0000.ome.tif',
      ),
    ).toBeNull()
  })

  it('names a Zenodo file by its own name in its message', () => {
    expect(
      new OmeCompanionFileError(
        'https://zenodo.org/api/records/1/files/stain_0001.ome.tif/content',
        'file:///stain_0000.ome.tif',
      ).message,
    ).toContain('The OME-XML of stain_0001.ome.tif names')
  })

  it('does not carry the image’s query to a companion', () => {
    expect(omeCompanionUrl(`${IMAGE}?X-Amz-Signature=abc`, 'stain_0000.ome.tif')).toBe(
      'https://data.example/run/stain_0000.ome.tif',
    )
  })

  it('keeps an absolute name on the image’s own origin', () => {
    expect(omeCompanionUrl(IMAGE, 'https://data.example/run/stain_0000.ome.tif')).toBe(
      'https://data.example/run/stain_0000.ome.tif',
    )
    expect(omeCompanionUrl(IMAGE, 'https://data.example/other/b.ome.tif?sig=1')).toBe(
      'https://data.example/other/b.ome.tif?sig=1',
    )
    expect(
      omeCompanionUrl(
        'http://localhost:8080/run/a.ome.tif',
        'http://localhost:8080/b.tif',
      ),
    ).toBe('http://localhost:8080/b.tif')
  })

  it.each([
    ['another host', 'https://evil.example/p.tif'],
    ['a protocol-relative name for another host', '//evil.example/p.tif'],
    ['a private-network address', 'http://192.168.0.1/cgi-bin/reboot'],
    ['another port', 'https://data.example:8443/run/b.ome.tif'],
    ['the other scheme of the same host', 'http://data.example/run/b.ome.tif'],
    ['a subdomain', 'https://cdn.data.example/run/b.ome.tif'],
    ['a data: address', 'data:application/octet-stream;base64,AAAA'],
    ['a blob: address', 'blob:https://data.example/6f2c1e'],
    ['a file: address', 'file:///etc/passwd'],
    ['a javascript: address', 'javascript:alert(1)'],
    ['an ftp: address', 'ftp://data.example/run/b.ome.tif'],
  ])('refuses %s', (_label, fileName) => {
    expect(omeCompanionUrl(IMAGE, fileName)).toBeNull()
    expect(() => requireOmeCompanionUrl(IMAGE, fileName)).toThrow(OmeCompanionFileError)
  })

  it('refuses a name or image that is not an address', () => {
    expect(omeCompanionUrl(IMAGE, 'https://')).toBeNull()
    expect(omeCompanionUrl('not an address', 'b.ome.tif')).toBeNull()
  })

  it('says which file, and what a companion must be', () => {
    expect(() => requireOmeCompanionUrl(IMAGE, 'https://evil.example/p.tif')).toThrow(
      'The OME-XML of stain_0001.ome.tif names "https://evil.example/p.tif", which is not read: a companion file must be an http(s) address on the image\'s own host (https://data.example).',
    )
    expect(requireOmeCompanionUrl(IMAGE, 'stain_0000.ome.tif')).toBe(
      'https://data.example/run/stain_0000.ome.tif',
    )
  })

  it('cuts a long name in its message', () => {
    const name = `data:text/plain,${'x'.repeat(5000)}`

    expect(() => requireOmeCompanionUrl(IMAGE, name)).toThrow(/…"/)
    expect(() => requireOmeCompanionUrl(IMAGE, name)).not.toThrow(/x{200}/)
  })
})
