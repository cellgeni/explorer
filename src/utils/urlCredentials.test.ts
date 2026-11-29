import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { memoryStorage } from '../test/memoryStorage'
import {
  accessUrl,
  forgetAccessUrls,
  hasRememberedAccess,
  hasUrlUserinfo,
  setAccessUrlStorage,
  shareableUrl,
  urlWithoutCredentials,
} from './urlCredentials'

describe('urlWithoutCredentials', () => {
  it('drops a query that signs the request, and keeps any other', () => {
    expect(
      urlWithoutCredentials(
        'https://bucket.s3.amazonaws.com/run/?X-Amz-Credential=AKIA&X-Amz-Signature=abc',
      ),
    ).toEqual({ url: 'https://bucket.s3.amazonaws.com/run/', signed: true })
    expect(urlWithoutCredentials('https://example.test/run?sig=1&sv=2')).toEqual({
      url: 'https://example.test/run',
      signed: true,
    })
    expect(urlWithoutCredentials('https://example.test/run?version=2')).toEqual({
      url: 'https://example.test/run?version=2',
      signed: false,
    })
    // Addresses on this site, which the app accepts (EXP-234).
    expect(urlWithoutCredentials('/data/run.h5ad?token=abc#view')).toEqual({
      url: '/data/run.h5ad#view',
      signed: true,
    })
    expect(urlWithoutCredentials('../run.h5ad?sig=1&sv=2')).toEqual({
      url: '../run.h5ad',
      signed: true,
    })
    expect(urlWithoutCredentials('./run.h5ad?version=2')).toEqual({
      url: './run.h5ad?version=2',
      signed: false,
    })
    expect(urlWithoutCredentials('not a url')).toEqual({
      url: 'not a url',
      signed: false,
    })
  })

  it('drops a user name and password, keeping a query that signs nothing (S3)', () => {
    expect(
      urlWithoutCredentials('https://user:fake-password@example.invalid/run.h5ad?v=2'),
    ).toEqual({ url: 'https://example.invalid/run.h5ad?v=2', signed: true })
    expect(urlWithoutCredentials('https://user@example.invalid/run.h5ad')).toEqual({
      url: 'https://example.invalid/run.h5ad',
      signed: true,
    })
    expect(hasUrlUserinfo('https://user:fake@example.invalid/')).toBe(true)
    expect(hasUrlUserinfo('https://example.invalid/a@b')).toBe(false)
    expect(hasUrlUserinfo('/data/run.h5ad')).toBe(false)
  })

  it('redacts a signed address in the query, keeping the rest', () => {
    const inner =
      'https://bucket.example.invalid/run.h5ad?X-Amz-Signature=fake&X-Amz-Credential=fake'
    expect(
      urlWithoutCredentials(
        `https://proxy.example.invalid/get?url=${encodeURIComponent(inner)}&v=1`,
      ),
    ).toEqual({
      url: `https://proxy.example.invalid/get?url=${encodeURIComponent('https://bucket.example.invalid/run.h5ad')}&v=1`,
      signed: true,
    })
    expect(
      urlWithoutCredentials(
        `https://proxy.example.invalid/get?url=${encodeURIComponent('https://example.invalid/run.h5ad?v=1')}`,
      ).signed,
    ).toBe(false)
  })

  it('keeps the parameters that name the file, so two signed files stay apart', () => {
    expect(
      urlWithoutCredentials('https://h.example.invalid/get?file=A.h5ad&token=tA'),
    ).toEqual({ url: 'https://h.example.invalid/get?file=A.h5ad', signed: true })
    expect(
      urlWithoutCredentials(
        'https://dataverse.example.invalid/api/access/datafile/:persistentId?persistentId=doi:10.1/X&key=k',
      ),
    ).toEqual({
      url: 'https://dataverse.example.invalid/api/access/datafile/:persistentId?persistentId=doi%3A10.1%2FX',
      signed: true,
    })
  })

  it('drops the fields of a signature with it, and only then', () => {
    // Azure SAS.
    expect(
      urlWithoutCredentials(
        'https://acct.blob.example.invalid/c/run.h5ad?sv=2022-11-02&ss=b&srt=o&sp=r&se=2026-12-01T00:00:00Z&st=2026-11-28&spr=https&sig=fake&part=1',
      ),
    ).toEqual({
      url: 'https://acct.blob.example.invalid/c/run.h5ad?part=1',
      signed: true,
    })
    // CloudFront.
    expect(
      urlWithoutCredentials(
        'https://d1.example.invalid/run.h5ad?Expires=1&Policy=p&Signature=s&Key-Pair-Id=k',
      ),
    ).toEqual({ url: 'https://d1.example.invalid/run.h5ad', signed: true })
    // The same names on an address that signs nothing are left alone.
    expect(urlWithoutCredentials('https://example.invalid/run?sp=1&expires=2')).toEqual({
      url: 'https://example.invalid/run?sp=1&expires=2',
      signed: false,
    })
  })

  it('recognises API keys and other bearer parameters, whatever their case', () => {
    for (const key of ['api_key', 'APIKEY', 'Id_Token', 'client_secret', 'X-Api-Key']) {
      expect(urlWithoutCredentials(`https://example.invalid/run?${key}=fake`)).toEqual({
        url: 'https://example.invalid/run',
        signed: true,
      })
    }
  })
})

describe('access URLs kept for the tab (S1)', () => {
  let storage: Storage

  beforeEach(() => {
    storage = memoryStorage()
    setAccessUrlStorage(() => storage)
  })

  afterEach(() => {
    forgetAccessUrls()
    setAccessUrlStorage(() => null)
  })

  it('shows a signed address without its signature and reads it with it', () => {
    const signed = 'https://bucket.example.invalid/run.h5ad?X-Amz-Signature=fake'

    expect(shareableUrl(signed)).toBe('https://bucket.example.invalid/run.h5ad')
    expect(accessUrl('https://bucket.example.invalid/run.h5ad')).toBe(signed)
    expect(hasRememberedAccess('https://bucket.example.invalid/run.h5ad')).toBe(true)
    // An address that carries its own credentials is read as it is.
    expect(accessUrl('https://bucket.example.invalid/run.h5ad?sig=other')).toBe(
      'https://bucket.example.invalid/run.h5ad?sig=other',
    )
    // A public address is unchanged and nothing is kept for it.
    expect(shareableUrl('https://example.invalid/public.h5ad')).toBe(
      'https://example.invalid/public.h5ad',
    )
    expect(hasRememberedAccess('https://example.invalid/public.h5ad')).toBe(false)
  })

  it('remembers two signed files of one host apart', () => {
    const a = 'https://h.example.invalid/get?file=A.h5ad&token=tA'
    const b = 'https://h.example.invalid/get?file=B.h5ad&token=tB'

    expect(shareableUrl(a)).toBe('https://h.example.invalid/get?file=A.h5ad')
    expect(shareableUrl(b)).toBe('https://h.example.invalid/get?file=B.h5ad')
    expect(accessUrl('https://h.example.invalid/get?file=A.h5ad')).toBe(a)
    expect(accessUrl('https://h.example.invalid/get?file=B.h5ad')).toBe(b)
  })

  it('keeps them across a reload in session storage, not across tabs', () => {
    const signed = 'https://bucket.example.invalid/run.h5ad?token=fake'
    shareableUrl(signed)

    // A reload: the page's memory is gone, the tab's session storage stays.
    setAccessUrlStorage(() => storage)
    expect(accessUrl('https://bucket.example.invalid/run.h5ad')).toBe(signed)

    // Another tab has its own session storage.
    setAccessUrlStorage(() => memoryStorage())
    expect(accessUrl('https://bucket.example.invalid/run.h5ad')).toBe(
      'https://bucket.example.invalid/run.h5ad',
    )
  })

  it('forgets them on request, and keeps only the latest 50', () => {
    for (let index = 0; index < 55; index += 1) {
      shareableUrl(`https://example.invalid/${index}.h5ad?sig=fake`)
    }

    expect(hasRememberedAccess('https://example.invalid/0.h5ad')).toBe(false)
    expect(hasRememberedAccess('https://example.invalid/54.h5ad')).toBe(true)
    forgetAccessUrls()
    expect(hasRememberedAccess('https://example.invalid/54.h5ad')).toBe(false)
    expect(storage.length).toBe(0)
  })
})
