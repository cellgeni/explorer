import { afterEach, describe, expect, it } from 'vitest'
import {
  S3AddressError,
  displayAddress,
  encodeKey,
  forgetS3Sources,
  hasS3Settings,
  normalizeS3Settings,
  parseS3Address,
  previewS3Address,
  readableAddress,
  readsSameWith,
  resolveS3Address,
  resolveS3Path,
  s3AddressProblem,
  s3BucketRootOf,
  s3HttpsUrl,
  s3ParentOf,
  s3SourceOf,
  setActiveS3Settings,
  unversionedS3Url,
} from './s3Address'

const SANGER = { endpoint: 'https://cog.sanger.ac.uk', style: 'virtual' } as const

afterEach(() => {
  forgetS3Sources()
})

describe('s3HttpsUrl', () => {
  it('reads Amazon S3 virtual-hosted in us-east-1 by default', () => {
    expect(resolveS3Address('s3://gbmspace/run/image.ome.zarr/').url).toBe(
      'https://gbmspace.s3.us-east-1.amazonaws.com/run/image.ome.zarr/',
    )
  })

  it('reads another Amazon region, and path style when asked', () => {
    expect(resolveS3Address('s3://bucket/a.h5ad', { region: 'eu-west-2' }).url).toBe(
      'https://bucket.s3.eu-west-2.amazonaws.com/a.h5ad',
    )
    expect(
      resolveS3Address('s3://bucket/a.h5ad', { region: 'eu-west-2', style: 'path' }).url,
    ).toBe('https://s3.eu-west-2.amazonaws.com/bucket/a.h5ad')
    expect(resolveS3Address('s3://bucket/a', { region: 'cn-north-1' }).url).toBe(
      'https://bucket.s3.cn-north-1.amazonaws.com.cn/a',
    )
  })

  it('reads a bucket name with dots path style on Amazon, which its certificate covers', () => {
    expect(resolveS3Address('s3://my.dotted.bucket/key').url).toBe(
      'https://s3.us-east-1.amazonaws.com/my.dotted.bucket/key',
    )
    expect(() =>
      resolveS3Address('s3://my.dotted.bucket/key', { style: 'virtual' }),
    ).toThrow(/cannot be addressed virtual-hosted/)
  })

  it('reads an older bucket name with capitals path style, which a host would lower-case', () => {
    expect(resolveS3Address('s3://Old_Bucket/Key').url).toBe(
      'https://s3.us-east-1.amazonaws.com/Old_Bucket/Key',
    )
    expect(() => resolveS3Address('s3://Old_Bucket/Key', { style: 'virtual' })).toThrow(
      S3AddressError,
    )
  })

  it('reads another endpoint path style by default, and virtual-hosted as Sanger names buckets', () => {
    expect(
      resolveS3Address('s3://gbmspace/run/image.ome.zarr/', {
        endpoint: 'https://cog.sanger.ac.uk',
      }).url,
    ).toBe('https://cog.sanger.ac.uk/gbmspace/run/image.ome.zarr/')
    expect(resolveS3Address('s3://gbmspace/run/image.ome.zarr/', SANGER).url).toBe(
      'https://gbmspace.cog.sanger.ac.uk/run/image.ome.zarr/',
    )
  })

  it('keeps an endpoint’s port and base path', () => {
    expect(
      resolveS3Address('s3://data/x', { endpoint: 'https://store.example:9000/s3/' }).url,
    ).toBe('https://store.example:9000/s3/data/x')
    expect(
      resolveS3Address('s3://data/x', {
        endpoint: 'http://localhost:9000',
        style: 'virtual',
      }).url,
    ).toBe('http://data.localhost:9000/x')
  })

  it('refuses a virtual-hosted bucket on an endpoint given by IP address', () => {
    expect(() =>
      resolveS3Address('s3://data/x', {
        endpoint: 'http://127.0.0.1:9000',
        style: 'virtual',
      }),
    ).toThrow(/try path-style/)
  })

  it('keeps escapes, spaces, plus signs, case, repeated slashes and trailing slashes', () => {
    const url = resolveS3Address(
      's3://bucket/Run 1/a+b//C%20d%2Be/%E2%9C%93é/',
      SANGER,
    ).url

    expect(url).toBe(
      'https://bucket.cog.sanger.ac.uk/Run%201/a%2Bb//C%20d%2Be/%E2%9C%93%C3%A9/',
    )
    // Not encoded twice.
    expect(url).not.toContain('%25')
    expect(resolveS3Address('s3://bucket/100%25.zarr').url).toBe(
      'https://bucket.s3.us-east-1.amazonaws.com/100%25.zarr',
    )
  })

  it('encodes a key as S3 signs it', () => {
    expect(encodeKey("a b+c~d_e-f.g/h!*'()=&$,;:@[]")).toBe(
      'a%20b%2Bc~d_e-f.g/h%21%2A%27%28%29%3D%26%24%2C%3B%3A%40%5B%5D',
    )
  })

  it('reads a bucket’s root', () => {
    expect(resolveS3Address('s3://bucket').url).toBe(
      'https://bucket.s3.us-east-1.amazonaws.com/',
    )
    expect(resolveS3Address('s3://bucket/', { endpoint: 'https://s3.example' }).url).toBe(
      'https://s3.example/bucket/',
    )
  })
})

describe('parseS3Address', () => {
  it('refuses addresses the browser would read as another', () => {
    for (const [address, message] of [
      ['s3://bucket/a?partNumber=1', /other than one versionId/],
      ['s3://bucket/a?versionId=1&partNumber=1', /other than one versionId/],
      ['s3://bucket/a?versionId=1#b', /other than one versionId/],
      ['s3://bucket/a?versionId=', /other than one versionId/],
      ['s3://bucket/a?versionId=%zz', /starts no escape/],
      ['s3://bucket/a?versionId=%0A', /control character/],
      ['s3://bucket/run/?versionId=1', /names a folder/],
      ['s3://bucket?versionId=1', /names a folder/],
      ['s3://bucket/a#b', /query or fragment/],
      ['s3://bucket/a/../b', /"\." or "\.\."/],
      ['s3://bucket/a/%2e%2E/b', /"\." or "\.\."/],
      ['s3://bucket/./b', /"\." or "\.\."/],
      ['s3://bucket/a%zz', /starts no escape/],
      ['s3://bucket/a%ff', /not UTF-8/],
      ['s3://bucket/a\tb', /control character/],
      ['s3://', /names no bucket/],
      ['s3:///key', /names no bucket/],
      ['s3://b/key', /not a bucket name/],
      ['s3://bucket:9000/key', /not a bucket name/],
      ['s3://user@bucket/key', /not a bucket name/],
      ['s3://-bucket/key', /not a bucket name/],
    ] as const) {
      expect(() => parseS3Address(address), address).toThrow(message)
    }
  })

  it('reads the key the escapes stand for', () => {
    expect(parseS3Address('S3://bucket/a%2Fb c+d')).toEqual({
      bucket: 'bucket',
      keyText: 'a%2Fb c+d',
      key: 'a/b c+d',
    })
  })

  it('reads an object version from versionId, written as in a URL', () => {
    expect(parseS3Address('s3://bucket/run/a.h5ad?versionId=3%2F4+5')).toEqual({
      bucket: 'bucket',
      keyText: 'run/a.h5ad',
      key: 'run/a.h5ad',
      versionId: '3/4+5',
    })
  })
})

describe('an object version', () => {
  it('is read from the object address with versionId, and written as given', () => {
    const source = resolveS3Address('s3://bucket/run/a.h5ad?versionId=3%2F4+5', SANGER)

    expect(source.url).toBe(
      'https://bucket.cog.sanger.ac.uk/run/a.h5ad?versionId=3%2F4%2B5',
    )
    expect(displayAddress(source.url)).toBe('s3://bucket/run/a.h5ad?versionId=3%2F4+5')
    expect(readsSameWith(source, SANGER)).toBe(true)
    expect(previewS3Address('s3://bucket/a.h5ad?versionId=v1#obs.sample=A', {})).toEqual({
      url: 'https://bucket.s3.us-east-1.amazonaws.com/a.h5ad?versionId=v1#obs.sample=A',
    })
  })

  it('is left out of the folder holding the object, and of a file beside it', () => {
    const source = resolveS3Address('s3://bucket/run/a.h5ad?versionId=v1')

    expect(s3ParentOf(source).address).toBe('s3://bucket/run')
    expect(resolveS3Path(s3ParentOf(source), 'a.h5ad.json').url).toBe(
      'https://bucket.s3.us-east-1.amazonaws.com/run/a.h5ad.json',
    )
    expect(unversionedS3Url(`${source.url}#obs.sample=A`)).toBe(
      'https://bucket.s3.us-east-1.amazonaws.com/run/a.h5ad#obs.sample=A',
    )
    expect(unversionedS3Url('https://example.test/a.h5ad?versionId=v1')).toBe(
      'https://example.test/a.h5ad?versionId=v1',
    )
  })
})

describe('normalizeS3Settings', () => {
  it('takes an https endpoint alone', () => {
    expect(normalizeS3Settings({ endpoint: ' https://Cog.Sanger.ac.uk/ ' })).toEqual({
      endpoint: 'https://cog.sanger.ac.uk',
    })

    for (const [endpoint, message] of [
      ['http://cog.sanger.ac.uk', /not https/],
      ['https://key:secret@cog.sanger.ac.uk', /user name or password/],
      ['https://cog.sanger.ac.uk/?x=1', /query or fragment/],
      ['https://cog.sanger.ac.uk/#x', /query or fragment/],
      ['cog.sanger.ac.uk', /not an address/],
      ['ftp://cog.sanger.ac.uk', /not https/],
    ] as const) {
      expect(() => normalizeS3Settings({ endpoint }), endpoint).toThrow(message)
    }
  })

  it('takes an Amazon region in its form, and another endpoint’s freely', () => {
    expect(normalizeS3Settings({ region: 'EU-West-2' })).toEqual({ region: 'eu-west-2' })
    expect(normalizeS3Settings({ region: 'us-gov-west-1' })).toEqual({
      region: 'us-gov-west-1',
    })
    expect(() => normalizeS3Settings({ region: 'default' })).toThrow(
      /not an Amazon S3 region/,
    )
    expect(() => normalizeS3Settings({ region: 'eu-west-2.evil.example' })).toThrow(
      /not an Amazon S3 region/,
    )
    expect(
      normalizeS3Settings({ endpoint: 'https://s3.example', region: 'default' }),
    ).toEqual({ endpoint: 'https://s3.example', region: 'default' })
    expect(() =>
      normalizeS3Settings({ endpoint: 'https://s3.example', region: 'a/b' }),
    ).toThrow(/not a region name/)
  })
})

describe('the addresses built from S3 addresses', () => {
  it('are shown and written as the S3 address, as written', () => {
    const source = resolveS3Address(' s3://gbmspace/run/a%20b.h5ad ', SANGER)

    expect(source.address).toBe('s3://gbmspace/run/a%20b.h5ad')
    expect(displayAddress(source.url)).toBe('s3://gbmspace/run/a%20b.h5ad')
    expect(s3SourceOf(source.url)?.settings).toEqual({
      endpoint: 'https://cog.sanger.ac.uk',
      style: 'virtual',
    })
  })

  it('never takes an HTTPS address not built here for an S3 one', () => {
    expect(s3SourceOf('https://gbmspace.cog.sanger.ac.uk/run/a.h5ad')).toBeUndefined()
    expect(displayAddress('https://gbmspace.s3.us-east-1.amazonaws.com/x')).toBe(
      'https://gbmspace.s3.us-east-1.amazonaws.com/x',
    )
  })

  it('name a folder with or without its trailing slash', () => {
    const folder = resolveS3Address('s3://bucket/run/', SANGER)

    expect(s3SourceOf('https://bucket.cog.sanger.ac.uk/run')?.address).toBe(
      's3://bucket/run',
    )
    expect(s3SourceOf(folder.url)?.address).toBe('s3://bucket/run/')
    expect(s3SourceOf('https://bucket.cog.sanger.ac.uk/run//')?.address).toBe(
      's3://bucket/run//',
    )
  })
})

describe('resolveS3Path', () => {
  const path = (base: string, relative: string, settings = {}) =>
    resolveS3Path(resolveS3Address(base, settings), relative)

  it('resolves inside the folder, keeping the path as written', () => {
    expect(path('s3://bucket/study/', 'a b/x+y.zarr').address).toBe(
      's3://bucket/study/a b/x+y.zarr',
    )
    expect(path('s3://bucket/study', './run/').address).toBe('s3://bucket/study/run/')
    expect(path('s3://bucket/study/', '').address).toBe('s3://bucket/study/')
  })

  it('stops at the bucket for .. and starts there for /, in path style too', () => {
    const custom = { endpoint: 'https://s3.example' }

    expect(path('s3://bucket/study/', '../../../other.json', custom).url).toBe(
      'https://s3.example/bucket/other.json',
    )
    expect(path('s3://bucket/study/deep/', '/top.json', custom).address).toBe(
      's3://bucket/top.json',
    )
    expect(path('s3://bucket/study/', '..', custom).address).toBe('s3://bucket/')
  })

  it('reads an absolute S3 address with the base’s settings', () => {
    expect(path('s3://bucket/study/', 's3://other/x.h5ad', SANGER).url).toBe(
      'https://other.cog.sanger.ac.uk/x.h5ad',
    )
  })

  it('refuses a query, fragment or host in an S3 folder', () => {
    expect(() => path('s3://bucket/study/', 'a.zarr?x=1')).toThrow(S3AddressError)
    expect(() => path('s3://bucket/study/', 'a#b')).toThrow(S3AddressError)
    expect(() => path('s3://bucket/study/', '//other.example/a')).toThrow(S3AddressError)
    expect(() => path('s3://bucket/study/', 'x/%2e%2e/y')).toThrow(S3AddressError)
  })

  it('remembers what it resolves', () => {
    const resolved = path('s3://bucket/study/', 'a.h5ad', SANGER)
    expect(displayAddress(resolved.url)).toBe('s3://bucket/study/a.h5ad')
  })
})

describe('s3ParentOf', () => {
  it('gives the folder without a trailing slash, as parentUrl does', () => {
    const parent = s3ParentOf(resolveS3Address('s3://bucket/run/explorer.json', SANGER))

    expect(parent.address).toBe('s3://bucket/run')
    expect(parent.url).toBe('https://bucket.cog.sanger.ac.uk/run')
    expect(s3ParentOf(resolveS3Address('s3://bucket/x')).address).toBe('s3://bucket/')
  })
})

describe('s3BucketRootOf', () => {
  it('gives the bucket root of an address in a folder built from an S3 address', () => {
    const store = resolveS3Address('s3://lab/run/s.zarr/', {
      endpoint: 'https://s3.example.test/base',
    }).url

    expect(s3BucketRootOf(`${store}tables/table`)).toBe(
      'https://s3.example.test/base/lab/',
    )
    expect(s3BucketRootOf(store)).toBe('https://s3.example.test/base/lab/')
    expect(
      s3BucketRootOf('https://s3.example.test/base/other/run/s.zarr'),
    ).toBeUndefined()
    expect(s3BucketRootOf('https://lab.s3.us-east-1.amazonaws.com/run/')).toBeUndefined()
  })
})

describe('readableAddress', () => {
  it('reads an S3 address with the tab’s settings, and leaves other addresses', () => {
    setActiveS3Settings(SANGER)

    expect(readableAddress('s3://bucket/a')).toBe('https://bucket.cog.sanger.ac.uk/a')
    expect(readableAddress('https://example.test/a')).toBe('https://example.test/a')
  })

  it('leaves an S3 address it cannot use for the reader to report', () => {
    setActiveS3Settings({ endpoint: 'http://cog.sanger.ac.uk' })

    expect(readableAddress('s3://bucket/a')).toBe('s3://bucket/a')
    expect(s3AddressProblem('s3://bucket/a').message).toMatch(/not https/)
  })
})

describe('readsSameWith', () => {
  it('says whether a link’s settings read the address as it was read', () => {
    const source = resolveS3Address('s3://bucket/a', SANGER)

    expect(readsSameWith(source, SANGER)).toBe(true)
    expect(readsSameWith(source, {})).toBe(false)
    expect(s3HttpsUrl(source, { region: 'us-east-1' })).toBe(
      'https://bucket.s3.us-east-1.amazonaws.com/a',
    )
  })
})

describe('the viewer’s own fragment', () => {
  it('stays on an AnnData section of an S3 file, and no other fragment is taken', () => {
    const section = resolveS3Address('s3://bucket/a.h5ad#obs.sample=s%201')

    expect(section.url).toBe(
      'https://bucket.s3.us-east-1.amazonaws.com/a.h5ad#obs.sample=s%201',
    )
    expect(section.address).toBe('s3://bucket/a.h5ad#obs.sample=s%201')
    expect(displayAddress(`${resolveS3Address('s3://bucket/b.h5ad').url}#obs.x`)).toBe(
      's3://bucket/b.h5ad#obs.x',
    )
    expect(() => resolveS3Address('s3://bucket/a.h5ad#other')).toThrow(
      /query or fragment/,
    )
  })
})

describe('previewS3Address', () => {
  it('gives the address the form reads, or why there is none, remembering nothing', () => {
    expect(previewS3Address('s3://gbmspace/run/', SANGER)).toEqual({
      url: 'https://gbmspace.cog.sanger.ac.uk/run/',
    })
    expect(
      previewS3Address('s3://gbmspace/run/', { endpoint: 'http://x.example' }),
    ).toEqual({
      error: expect.stringMatching(/not https/) as unknown as string,
    })
    expect(s3SourceOf('https://gbmspace.cog.sanger.ac.uk/run/')).toBeUndefined()
  })

  it('knows settings left at their defaults', () => {
    expect(hasS3Settings({})).toBe(false)
    expect(hasS3Settings({ endpoint: ' ' })).toBe(false)
    expect(hasS3Settings({ style: 'path' })).toBe(true)
  })
})
