import { s3SourceOf } from '../../utils/s3Address'
import {
  annDataSectionUrl,
  isSectionColumnName,
  parseAnnDataSectionUrl,
  type AnnDataSectionColumn,
} from '../../datasets/annDataSections'
import { MAX_COLLECTION_DATASETS } from '../../datasets/datasetCollection'
import type { Platform } from '../../datasets/spatialDataset'
import { collectionLinkHref } from '../start/datasetLibraryModel'
import { shareableUrl } from '../../utils/urlCredentials'

// The link that opens an AnnData table's sections as a collection, one
// dataset per value of an obs column named like a section column (`section`,
// `sample`, `library_id`; see SECTION_COLUMN_NAMES), from the columns the
// table lists as splitting it (`sectionColumns()`), whether labels or whole
// numbers. Offered for a table opened whole, outside a collection; a Visium
// table's sections are its libraries, by its library column.
export interface SectionSplitLink {
  // What a new tab opens, without a signature, which this tab remembers (S1).
  readonly href: string
  // What a click opens in place, with the table's own address.
  readonly collectionUrl: string
  readonly column: string
  readonly sectionCount: number
}

export function sectionSplitLink({
  datasetUrl,
  platform,
  sectionColumns,
  inCollection,
  pathname,
}: {
  readonly datasetUrl: string | null
  readonly platform: Platform | null
  readonly sectionColumns: readonly AnnDataSectionColumn[]
  readonly inCollection: boolean
  readonly pathname: string
}): SectionSplitLink | null {
  if (
    datasetUrl === null ||
    (platform !== 'h5ad' && platform !== 'visium') ||
    inCollection ||
    parseAnnDataSectionUrl(datasetUrl) !== null
  ) {
    return null
  }

  const split = sectionColumns.find(
    ({ column, sectionCount, library }) =>
      (library === true || (platform === 'h5ad' && isSectionColumnName(column))) &&
      sectionCount >= 2 &&
      sectionCount <= MAX_COLLECTION_DATASETS,
  )

  if (split === undefined) return null

  const collectionUrl = annDataSectionUrl(datasetUrl, split.column)
  // A file opened by an S3 address is linked by it (s3Address.ts).
  const s3 = s3SourceOf(collectionUrl)

  return {
    href:
      s3 === undefined
        ? collectionLinkHref(shareableUrl(collectionUrl), pathname)
        : collectionLinkHref(s3.address, pathname, s3.settings),
    collectionUrl,
    column: split.column,
    sectionCount: split.sectionCount,
  }
}
