import { afterEach, describe, expect, it } from 'vitest'
import { parseShareableState } from '../../data/shareableState'
import { forgetAccessUrls, setAccessUrlStorage } from '../../utils/urlCredentials'
import { sectionSplitLink } from './sectionSplitModel'

const TABLE = 'https://example.test/ef6/aligned.h5ad'
const COLUMNS = [
  { column: 'cell_cluster', sectionCount: 15 },
  { column: 'section', sectionCount: 14 },
]
const OPEN = {
  datasetUrl: TABLE,
  platform: 'h5ad' as const,
  sectionColumns: COLUMNS,
  inCollection: false,
  pathname: '/explorer/',
}

describe('sectionSplitLink', () => {
  afterEach(() => {
    forgetAccessUrls()
  })

  it('links an AnnData table to its sections as a collection', () => {
    expect(sectionSplitLink(OPEN)).toEqual({
      href: `/explorer/?collection=${encodeURIComponent(`${TABLE}#obs.section`)}`,
      collectionUrl: `${TABLE}#obs.section`,
      column: 'section',
      sectionCount: 14,
    })
  })

  it("links a signed table's sections without the signature, which this tab keeps", () => {
    setAccessUrlStorage(() => null)
    const signed = `${TABLE}?X-Amz-Signature=fake&X-Amz-Credential=fake`
    const link = sectionSplitLink({ ...OPEN, datasetUrl: signed })

    expect(link?.href).toBe(
      `/explorer/?collection=${encodeURIComponent(`${TABLE}#obs.section`)}`,
    )
    expect(link?.href).not.toContain('Signature')
    // Followed in this tab, the link reads the sections with the signature.
    expect(parseShareableState(link?.href.split('?')[1] ?? '').collectionUrl).toBe(
      `${signed}#obs.section`,
    )
    // As does opening them in place, which never reads the link.
    expect(link?.collectionUrl).toBe(`${signed}#obs.section`)
  })

  it('offers nothing without a column named like sections', () => {
    expect(sectionSplitLink({ ...OPEN, sectionColumns: COLUMNS.slice(0, 1) })).toBeNull()
    expect(
      sectionSplitLink({
        ...OPEN,
        sectionColumns: [{ column: 'section', sectionCount: 1 }],
      }),
    ).toBeNull()
  })

  it("links a Visium table to its libraries by its library column, whatever it's named", () => {
    expect(
      sectionSplitLink({
        ...OPEN,
        platform: 'visium',
        sectionColumns: [{ column: 'spaceranger_id', sectionCount: 3, library: true }],
      }),
    ).toEqual({
      href: `/explorer/?collection=${encodeURIComponent(`${TABLE}#obs.spaceranger_id`)}`,
      collectionUrl: `${TABLE}#obs.spaceranger_id`,
      column: 'spaceranger_id',
      sectionCount: 3,
    })
  })

  it('offers nothing for a section, a collection, a Visium table without a library column or another platform', () => {
    expect(
      sectionSplitLink({ ...OPEN, datasetUrl: `${TABLE}#obs.section=s1` }),
    ).toBeNull()
    expect(sectionSplitLink({ ...OPEN, inCollection: true })).toBeNull()
    expect(sectionSplitLink({ ...OPEN, platform: 'visium' })).toBeNull()
    expect(sectionSplitLink({ ...OPEN, platform: 'xenium' })).toBeNull()
    expect(sectionSplitLink({ ...OPEN, datasetUrl: null })).toBeNull()
  })
})
