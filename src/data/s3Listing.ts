// One folder of an S3 bucket by ListObjectsV2, as Zarr stores (their folders'
// files) and Browse Folder (any folder of a bucket) read it.

export interface ListedFile {
  readonly name: string
  // Bytes, when the listing gives them (S3 does; index pages do not).
  readonly size?: number
}

export type S3ListingResponse =
  | {
      readonly kind: 'listed'
      // Child folder names, without a trailing '/'.
      readonly folders: readonly string[]
      readonly files: readonly ListedFile[]
      // More children than the pages read.
      readonly truncated: boolean
    }
  // An S3 error answer refusing the listing: the host is a bucket, but its
  // policy does not let this reader list it. The bucket's name, when the
  // answer gives it.
  | { readonly kind: 'denied'; readonly bucket: string | null }

export interface RequestS3ListingOptions {
  readonly signal?: AbortSignal
  // At most this many pages of up to 1,000 keys are read.
  readonly maxPages?: number
}

const LISTING_TIMEOUT_MS = 15_000
const DEFAULT_MAX_PAGES = 20
// An S3 error answer is a few hundred bytes of XML; a larger or other error
// answer is not read.
const MAX_ERROR_BYTES = 64 * 1024

// Child folders and files under `prefix` (which ends in '/', or is '' for the
// bucket's root), or null when the endpoint gives no S3 answer: another kind
// of host, a network failure, or an error the browser cannot read for want
// of CORS headers. Throws only when `signal` aborts.
export async function requestS3Listing(
  fetcher: typeof fetch,
  endpointUrl: string,
  prefix: string,
  options: RequestS3ListingOptions = {},
): Promise<S3ListingResponse | null> {
  const folders: string[] = []
  const files: ListedFile[] = []
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES
  let continuationToken: string | undefined

  for (let page = 0; page < maxPages; page += 1) {
    const query = [
      'list-type=2',
      'delimiter=%2F',
      `prefix=${encodeURIComponent(prefix)}`,
      ...(continuationToken === undefined
        ? []
        : [`continuation-token=${encodeURIComponent(continuationToken)}`]),
    ].join('&')
    const timeout = AbortSignal.timeout(LISTING_TIMEOUT_MS)
    let text: string

    try {
      const response = await fetcher(`${endpointUrl}?${query}`, {
        signal:
          options.signal === undefined
            ? timeout
            : AbortSignal.any([options.signal, timeout]),
      })

      if (!response.ok) {
        if (page > 0 || !isSmallXml(response)) {
          await response.body?.cancel()
          return null
        }

        return deniedListing(await response.text())
      }

      text = await response.text()
    } catch (cause) {
      if (options.signal?.aborted === true) throw cause
      return null
    }

    if (!/<ListBucketResult[\s>]/.test(text)) {
      return null
    }

    for (const match of text.matchAll(/<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>/g)) {
      const name = childName(decodeXmlText(match[1] ?? ''), prefix).replace(/\/$/, '')

      if (name.length > 0) {
        folders.push(name)
      }
    }

    for (const match of text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const body = match[1] ?? ''
      const key = /<Key>([^<]*)<\/Key>/.exec(body)?.[1]
      const name = key === undefined ? '' : childName(decodeXmlText(key), prefix)
      const size = Number(/<Size>\s*(\d+)\s*<\/Size>/.exec(body)?.[1] ?? Number.NaN)

      if (name.length > 0 && !name.includes('/')) {
        files.push(Number.isFinite(size) ? { name, size } : { name })
      }
    }

    const nextToken = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(
      text,
    )?.[1]

    if (!/<IsTruncated>\s*true\s*<\/IsTruncated>/.test(text) || nextToken === undefined) {
      return { kind: 'listed', folders, files, truncated: false }
    }

    continuationToken = decodeXmlText(nextToken)
  }

  return { kind: 'listed', folders, files, truncated: true }
}

function isSmallXml(response: Response): boolean {
  const length = Number(response.headers.get('Content-Length') ?? 0)
  return (
    /xml/i.test(response.headers.get('Content-Type') ?? '') && !(length > MAX_ERROR_BYTES)
  )
}

// An S3 `<Error>` answer whose code refuses access. Any other failure (a web
// page, a 404 from a server that is no bucket) is no answer at all.
function deniedListing(text: string): S3ListingResponse | null {
  if (!/<Error[\s>]/.test(text)) return null

  const code = /<Code>([^<]*)<\/Code>/.exec(text)?.[1]?.trim()

  if (code !== 'AccessDenied' && code !== 'AllAccessDisabled') return null

  const bucket = /<BucketName>([^<]*)<\/BucketName>/.exec(text)?.[1]?.trim()
  return { kind: 'denied', bucket: bucket ? decodeXmlText(bucket) : null }
}

function childName(key: string, prefix: string): string {
  return key.startsWith(prefix) ? key.slice(prefix.length) : ''
}

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

// A reference past U+10FFFF is left as written: String.fromCodePoint would
// throw outside the listing's catch.
function decodeXmlText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith('#')) {
      const codePoint =
        name.startsWith('#x') || name.startsWith('#X')
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10)
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity
    }

    return XML_ENTITIES[name.toLowerCase()] ?? entity
  })
}
