import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createIndexedDbByteRangeCache,
  clearPersistentByteRangeCache,
} from '../../data/persistentByteRangeCache'
import {
  clearVolumePlaneCache,
  createVolumePlaneCache,
} from '../../data/volumePlaneCache'
import {
  clearTranscriptScanCache,
  createTranscriptScanCache,
} from '../../data/transcriptScanCache'
import { memoryStorage } from '../../test/memoryStorage'
import {
  forgetAccessUrls,
  setAccessUrlStorage,
  shareableUrl,
  accessUrl,
} from '../../utils/urlCredentials'
import {
  COLLECTION_PREVIEW_READING_KEY,
  readAllCollectionPreviews,
  writeReadAllCollectionPreviews,
} from '../collection/collectionModel'
import {
  addPythonHistory,
  KEEP_PYTHON_HISTORY_KEY,
  readPythonHistory,
  writeKeepPythonHistory,
} from '../python/pythonHistory'
import { readPromptHeight, writePromptHeight } from '../python/pythonPromptHeight'
import {
  DEFAULT_EXAMPLES_INDEX_URL,
  readCachedExamples,
  writeCachedExamples,
} from '../start/examplesIndex'
import {
  readRecentDatasets,
  RECENT_DATASETS_KEY,
  writeRecentDatasets,
} from '../start/recentDatasets'
import {
  clearSavedData,
  SAVED_DATA_CLEARED_MESSAGE,
  type SavedDataTargets,
} from './savedDataModel'
import {
  getSingleKeyShortcuts,
  setSingleKeyShortcuts,
  setSingleKeyShortcutsStorage,
  SINGLE_KEY_SHORTCUTS_KEY,
} from './singleKeyShortcuts'

const SIGNED = 'https://bucket.example.invalid/run.h5ad?X-Amz-Signature=fake-signature'

afterEach(() => {
  setAccessUrlStorage(() => null)
  forgetAccessUrls()
  setSingleKeyShortcutsStorage()
})

// Every store the app writes, filled, beside keys that belong to other pages
// of the same origin.
async function filledTargets(): Promise<{
  readonly targets: SavedDataTargets
  readonly local: Storage
  readonly session: Storage
  readonly indexedDb: IDBFactory
}> {
  const local = memoryStorage()
  const session = memoryStorage()
  const indexedDb = new FakeIDBFactory()
  setAccessUrlStorage(() => session)

  writeRecentDatasets(local, [{ url: 'https://example.invalid/run', name: 'run' }])
  addPythonHistory([], 'len(cells)', local)
  writePromptHeight(120, local)
  writeReadAllCollectionPreviews(false, local)
  writeCachedExamples(session, DEFAULT_EXAMPLES_INDEX_URL, [])
  writeCachedExamples(session, 'https://other.example.invalid/index.json', [])
  shareableUrl(SIGNED)

  const cache = createIndexedDbByteRangeCache({ indexedDB: indexedDb })
  if (cache === null) throw new Error('No cache')
  await cache.write(
    {
      namespace: 'zarr-range',
      url: 'https://example.invalid/run.zarr/x',
      version: '1:"v"',
      start: 0,
      end: 4,
    },
    new Uint8Array([1, 2, 3, 4]),
  )
  await createVolumePlaneCache({ indexedDB: indexedDb })?.write(
    {
      namespace: 'czi-plane',
      url: 'https://example.invalid/stack.czi',
      version: '18686304',
      plane: 544,
      factor: 16,
    },
    new Uint8Array([5, 6]),
  )
  await createTranscriptScanCache({ indexedDB: indexedDb })?.write(
    {
      namespace: 'atera-scan',
      url: 'https://example.invalid/transcripts.zarr.zip',
      version: '48600000000',
      selection: '{"kind":"box"}',
    },
    new Uint8Array([7]),
  )

  // Other pages on cellgeni.github.io share both storages.
  local.setItem('other-project.theme', 'dark')
  local.setItem('explorer', 'a key that only starts like ours')
  session.setItem('other-project.draft', 'text')

  return {
    targets: {
      local,
      session,
      clearByteRanges: () => clearPersistentByteRangeCache(indexedDb),
      clearVolumePlanes: () => clearVolumePlaneCache(indexedDb),
      clearTranscriptScans: () => clearTranscriptScanCache(indexedDb),
    },
    local,
    session,
    indexedDb,
  }
}

describe('Clear Saved Data', () => {
  it('empties every store the app keeps and leaves other pages data alone', async () => {
    const { targets, local, session, indexedDb } = await filledTargets()
    const clear = vi.spyOn(local, 'clear')
    const sessionClear = vi.spyOn(session, 'clear')
    expect(accessUrl('https://bucket.example.invalid/run.h5ad')).toBe(SIGNED)
    expect(readPythonHistory(local)).toEqual(['len(cells)'])

    await expect(clearSavedData(targets)).resolves.toBe(SAVED_DATA_CLEARED_MESSAGE)

    expect(readRecentDatasets(local)).toEqual([])
    expect(local.getItem(RECENT_DATASETS_KEY)).toBeNull()
    expect(readPythonHistory(local)).toEqual([])
    expect(readPromptHeight(local)).toBeNull()
    expect(local.getItem(COLLECTION_PREVIEW_READING_KEY)).toBeNull()
    expect(readAllCollectionPreviews(local)).toBe(true)
    expect(readCachedExamples(session, DEFAULT_EXAMPLES_INDEX_URL)).toBeNull()
    expect(
      readCachedExamples(session, 'https://other.example.invalid/index.json'),
    ).toBeNull()
    // The tab no longer holds the signed address behind the link's.
    expect(accessUrl('https://bucket.example.invalid/run.h5ad')).toBe(
      'https://bucket.example.invalid/run.h5ad',
    )
    expect(session.getItem('explorer.accessUrls')).toBeNull()
    const databases = (await indexedDb.databases()).map((database) => database.name)
    expect(databases).not.toContain('cellgeni-byte-range-cache')
    expect(databases).not.toContain('cellgeni-volume-planes')
    expect(databases).not.toContain('cellgeni-transcript-scans')

    expect(local.getItem('other-project.theme')).toBe('dark')
    expect(local.getItem('explorer')).toBe('a key that only starts like ours')
    expect(session.getItem('other-project.draft')).toBe('text')
    expect(local.length).toBe(2)
    expect(session.length).toBe(1)
    expect(clear).not.toHaveBeenCalled()
    expect(sessionClear).not.toHaveBeenCalled()
  })

  it('keeps the choice to turn the single-key shortcuts off', async () => {
    const { targets, local } = await filledTargets()
    setSingleKeyShortcutsStorage(local)
    setSingleKeyShortcuts(false)

    await clearSavedData(targets)

    expect(getSingleKeyShortcuts()).toBe(false)
    expect(local.getItem(SINGLE_KEY_SHORTCUTS_KEY)).toBe('false')
    expect(local.getItem('other-project.theme')).toBe('dark')
  })

  it('keeps the choice to stop keeping Python history', async () => {
    const { targets, local } = await filledTargets()
    writeKeepPythonHistory(false, local)

    await clearSavedData(targets)

    expect(local.getItem(KEEP_PYTHON_HISTORY_KEY)).toBe('false')
  })

  it('still clears the rest, and says so, when the range cache cannot be deleted', async () => {
    const { targets, local } = await filledTargets()

    const message = await clearSavedData({
      ...targets,
      clearByteRanges: () => Promise.reject(new Error('Blocked by another tab')),
    })

    expect(message).toBe(
      'Saved data cleared, except the cached file ranges (Blocked by another tab).',
    )
    expect(readRecentDatasets(local)).toEqual([])
  })

  it('deletes the kept segmentation models, and says when it cannot', async () => {
    const { targets } = await filledTargets()
    const clearSegmentationModels = vi.fn(() => Promise.resolve())

    await expect(clearSavedData({ ...targets, clearSegmentationModels })).resolves.toBe(
      SAVED_DATA_CLEARED_MESSAGE,
    )
    expect(clearSegmentationModels).toHaveBeenCalledTimes(1)
    await expect(
      clearSavedData({
        ...targets,
        clearSegmentationModels: () => Promise.reject(new Error('Quota')),
      }),
    ).resolves.toBe('Saved data cleared, except the kept segmentation models (Quota).')
  })

  it('works without storage', async () => {
    await expect(
      clearSavedData({
        local: null,
        session: null,
        clearByteRanges: () => Promise.resolve(),
      }),
    ).resolves.toBe(SAVED_DATA_CLEARED_MESSAGE)
  })
})
