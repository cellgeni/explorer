// The files a multi-file OME-TIFF's OME-XML names (`TiffData/UUID/@FileName`)
// lie beside the image: the name is a file of its own folder, and the
// viewer reads it from the image's host, with a range request, as it reads
// the image. The name comes from the file, so what it resolves to is checked
// before anything is requested: another host, or a data:, blob: or file:
// address, would make the page read what the file asked for, with no one
// having named it.

// Where `fileName` lies beside `imageUrl`: the name resolved against it, as
// ever, so a relative name drops the image's query and hash. Beside a Zenodo
// file's `…/files/<name>/content` lies `…/files/<other>/content`. Null for a
// name that resolves to another origin or to anything but http(s).
export function omeCompanionUrl(imageUrl: string, fileName: string): string | null {
  try {
    const zenodoPath = zenodoFilePath(imageUrl)
    const resolved =
      zenodoPath === null
        ? new URL(fileName, imageUrl)
        : new URL(fileName, new URL(zenodoPath, imageUrl))

    if (zenodoPath !== null) {
      resolved.pathname = `${resolved.pathname}/content`
    }

    return (resolved.protocol === 'https:' || resolved.protocol === 'http:') &&
      resolved.origin === new URL(imageUrl).origin
      ? resolved.toString()
      : null
  } catch {
    return null
  }
}

export class OmeCompanionFileError extends Error {
  constructor(imageUrl: string, fileName: string) {
    super(
      `The OME-XML of ${imageFileName(imageUrl)} names ${quoted(fileName)}, which is not read: a companion file must be an http(s) address on the image's own host (${originOf(imageUrl)}).`,
    )
    this.name = 'OmeCompanionFileError'
  }
}

// As omeCompanionUrl, for a file the image's channels need: the image cannot
// be opened without it, so a name that is refused fails the open, as a file
// that cannot be read does.
export function requireOmeCompanionUrl(imageUrl: string, fileName: string): string {
  const url = omeCompanionUrl(imageUrl, fileName)

  if (url === null) throw new OmeCompanionFileError(imageUrl, fileName)

  return url
}

function imageFileName(imageUrl: string): string {
  try {
    const segments = new URL(imageUrl).pathname.split('/').filter(Boolean)
    return (
      (zenodoFilePath(imageUrl) === null ? segments.at(-1) : segments.at(-2)) ?? imageUrl
    )
  } catch {
    return imageUrl
  }
}

// A Zenodo file's address is `…/files/<name>/content`: the path to the file
// without `/content`, or null for any other address.
export function zenodoFilePath(url: string): string | null {
  try {
    const { pathname } = new URL(url)
    return /\/files\/[^/]+\/content$/.test(pathname)
      ? pathname.slice(0, -'/content'.length)
      : null
  } catch {
    return null
  }
}

function originOf(imageUrl: string): string {
  try {
    return new URL(imageUrl).origin
  } catch {
    return 'the image'
  }
}

// The name as written, cut where a file made it long.
function quoted(fileName: string): string {
  const shown = fileName.length > 100 ? `${fileName.slice(0, 100)}…` : fileName
  return `"${shown}"`
}
