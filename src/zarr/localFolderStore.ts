import type * as zarr from 'zarrita'

// A Zarr store in a folder picked from disk (an <input webkitdirectory>):
// each key is the file at that path in the folder, read only when zarrita
// asks for it, so a large label image is never held whole.

export interface LocalFolder {
  // The picked folder's name.
  readonly name: string
  // Its files by their path in it, `/`-separated.
  readonly files: ReadonlyMap<string, File>
}

// The folder a directory picker's files came from: each file's
// webkitRelativePath starts with the picked folder's name. Null for no
// files, or files picked one by one.
export function localFolderFromFiles(files: ArrayLike<File>): LocalFolder | null {
  let name: string | null = null
  const byPath = new Map<string, File>()

  for (const file of Array.from(files)) {
    // Empty for a file picked alone; jsdom leaves it out.
    const parts = (file.webkitRelativePath as string | undefined)?.split('/') ?? []
    if (parts.length < 2) return null

    name ??= parts[0] ?? ''
    byPath.set(parts.slice(1).join('/'), file)
  }

  return name === null || name === '' ? null : { name, files: byPath }
}

export function localFolderStore(folder: LocalFolder): zarr.AsyncReadable {
  const fileAt = (key: string) => folder.files.get(key.replace(/^\/+/, ''))

  return {
    get: async (key) => {
      const file = fileAt(key)
      return file === undefined ? undefined : new Uint8Array(await file.arrayBuffer())
    },
    getRange: async (key, range) => {
      const file = fileAt(key)
      if (file === undefined) return undefined

      const slice =
        'suffixLength' in range
          ? file.slice(Math.max(0, file.size - range.suffixLength))
          : file.slice(range.offset, range.offset + range.length)
      return new Uint8Array(await slice.arrayBuffer())
    },
  }
}
