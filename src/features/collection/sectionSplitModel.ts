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
  readonly href: string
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

  return split === undefined
    ? null
    : {
        // Without a signature, which this tab remembers (S1).
        href: collectionLinkHref(
          shareableUrl(annDataSectionUrl(datasetUrl, split.column)),
          pathname,
        ),
        column: split.column,
        sectionCount: split.sectionCount,
      }
}
