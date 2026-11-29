import { describe, expect, it } from 'vitest'
import { localFolderFromFiles, localFolderStore } from './localFolderStore'

// A file as a directory picker gives it, with its path from the picked folder.
function picked(path: string, text: string): File {
  const file = new File([text], path.slice(path.lastIndexOf('/') + 1))
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}

describe('localFolderStore', () => {
  it('reads the files of a picked folder by their keys, whole or in ranges', async () => {
    const folder = localFolderFromFiles([
      picked('cells.zarr/.zattrs', '{"multiscales":[]}'),
      picked('cells.zarr/0/0.0', 'abcdefgh'),
    ])
    if (folder === null) throw new Error('Expected a folder')
    const store = localFolderStore(folder)
    const text = (bytes: Uint8Array | undefined) =>
      bytes === undefined ? undefined : new TextDecoder().decode(bytes)

    expect(folder.name).toBe('cells.zarr')
    expect([...folder.files.keys()]).toEqual(['.zattrs', '0/0.0'])
    expect(text(await store.get('/.zattrs'))).toBe('{"multiscales":[]}')
    expect(await store.get('/missing/.zarray')).toBeUndefined()
    expect(text(await store.getRange?.('/0/0.0', { offset: 2, length: 3 }))).toBe('cde')
    expect(text(await store.getRange?.('/0/0.0', { suffixLength: 2 }))).toBe('gh')
  })

  it('takes no folder from files picked one by one, or none', () => {
    expect(localFolderFromFiles([new File(['x'], 'mask.tif')])).toBeNull()
    expect(localFolderFromFiles([])).toBeNull()
  })
})
