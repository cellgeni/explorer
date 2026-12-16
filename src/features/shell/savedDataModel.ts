import { clearCellMeasurementCache } from '../../data/cellMeasurementCache'
import { clearPersistentByteRangeCache } from '../../data/persistentByteRangeCache'
import { clearTranscriptScanCache } from '../../data/transcriptScanCache'
import { clearVolumePlaneCache } from '../../data/volumePlaneCache'
import { clearModelStore } from '../../segmentation/modelStore'
import { forgetAccessUrls } from '../../utils/urlCredentials'
import { revokeS3Access } from '../../data/s3Access'
import { clearReadAllCollectionPreviews } from '../collection/collectionModel'
import { clearPythonHistory } from '../python/pythonHistory'
import { clearPromptHeight } from '../python/pythonPromptHeight'
import { clearAllCachedExamples, sessionStorageOrNull } from '../start/examplesIndex'
import { clearRecentDatasets, localStorageOrNull } from '../start/recentDatasets'

// Clear Saved Data (Settings): what this app keeps in the browser, deleted
// key by key. Never `localStorage.clear()`: on GitHub Pages the origin is
// shared with other project pages, whose data is not ours to delete.

export interface SavedDataTargets {
  readonly local: Storage | null
  readonly session: Storage | null
  // Deletes the IndexedDB range cache.
  readonly clearByteRanges: () => Promise<void>
  // Deletes the channel means kept for an image's cells (plan 34-D11).
  readonly clearCellMeasurements?: () => Promise<void>
  // Deletes the planes kept for the 3D view (volumePlaneCache.ts).
  readonly clearVolumePlanes?: () => Promise<void>
  // Deletes the transcript scans kept for selections (transcriptScanCache.ts).
  readonly clearTranscriptScans?: () => Promise<void>
  // Deletes the Cellpose-SAM and StarDist models kept for Segment Region
  // (plan 45, D10; plan 46, D9).
  readonly clearSegmentationModels?: () => Promise<void>
}

export function savedDataTargets(): SavedDataTargets {
  return {
    local: localStorageOrNull(),
    session: sessionStorageOrNull(),
    clearByteRanges: () => clearPersistentByteRangeCache(),
    clearCellMeasurements: () => clearCellMeasurementCache(),
    clearVolumePlanes: () => clearVolumePlaneCache(),
    clearTranscriptScans: () => clearTranscriptScanCache(),
    clearSegmentationModels,
  }
}

// Both models are tried even if one fails. cellpose-js is loaded only to
// delete its cache entry.
async function clearSegmentationModels(): Promise<void> {
  const results = await Promise.allSettled([
    import('../../segmentation/cellposeSegmenter').then(({ createCellposeSegmenter }) =>
      createCellposeSegmenter().removeModel(),
    ),
    clearModelStore(),
  ])
  const failure = results.find((result) => result.status === 'rejected')

  if (failure !== undefined) throw failure.reason
}

export const SAVED_DATA_CLEARED_MESSAGE = 'Saved data cleared.'

// What is deleted, for the confirmation and its tooltip.
export const SAVED_DATA_SUMMARY =
  'Recent datasets, the Python input history, cached file ranges, kept cell measurements, kept 3D planes, kept transcript scans, the kept Cellpose-SAM and StarDist models, signed addresses this tab remembers, private bucket credentials, the examples list, the Python input height, and the collection reading choice. The Python history and single-key shortcut switches stay as they are.'

// The switches that stop the app keeping history or acting on single keys
// are kept: clearing must not quietly store history again, or give a speech
// input user back the shortcuts they turned off.

// Deletes the saved data and says what happened. Each part is tried even if
// another fails; the message names the parts that could not be deleted.
export async function clearSavedData(
  targets: SavedDataTargets = savedDataTargets(),
): Promise<string> {
  const failed: string[] = []

  clearRecentDatasets(targets.local)
  clearPythonHistory(targets.local)
  clearPromptHeight(targets.local)
  clearReadAllCollectionPreviews(targets.local)
  clearAllCachedExamples(targets.session)
  forgetAccessUrls()
  // Credentials for private buckets, which only this tab's memory holds.
  revokeS3Access()

  try {
    await targets.clearByteRanges()
  } catch (error) {
    failed.push(
      `the cached file ranges (${error instanceof Error ? error.message : String(error)})`,
    )
  }

  try {
    await targets.clearCellMeasurements?.()
  } catch (error) {
    failed.push(
      `the kept cell measurements (${error instanceof Error ? error.message : String(error)})`,
    )
  }

  try {
    await targets.clearVolumePlanes?.()
  } catch (error) {
    failed.push(
      `the kept 3D planes (${error instanceof Error ? error.message : String(error)})`,
    )
  }

  try {
    await targets.clearTranscriptScans?.()
  } catch (error) {
    failed.push(
      `the kept transcript scans (${error instanceof Error ? error.message : String(error)})`,
    )
  }

  try {
    await targets.clearSegmentationModels?.()
  } catch (error) {
    failed.push(
      `the kept segmentation models (${error instanceof Error ? error.message : String(error)})`,
    )
  }

  return failed.length === 0
    ? SAVED_DATA_CLEARED_MESSAGE
    : `Saved data cleared, except ${failed.join(' and ')}.`
}
