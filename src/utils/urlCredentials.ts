// Query parameters that sign or authorise a request: S3 and Google Cloud
// presigned URLs, CloudFront and Azure SAS signatures, bearer tokens and API
// keys. A list of names cannot recognise every secret a host might accept,
// so links and stored addresses also drop user names and passwords, and
// addresses nested in another address's query.
const CREDENTIAL_PARAMETER =
  /^(?:x-amz-|x-goog-)|^(?:signature|sig|token|access_token|id_token|refresh_token|awsaccessid|awsaccesskeyid|googleaccessid|key-pair-id|api_key|apikey|x-api-key|password|secret|client_secret|jwt)$/i

// Resolves an address on this site (`/data/run.h5ad`, `./run.h5ad`), which
// the app accepts, so its query can be read.
const RELATIVE_BASE = 'https://relative.invalid/'

// How deep an address in another's query (a proxy's `?url=`) is checked.
const NESTED_DEPTH = 2

// The address without what would grant access to it: its query string when
// the query carries a credential, since a presigned URL's other parameters
// are part of its signature (EXP-026), and any user name and password.
// `signed` says something was removed. An address on this site stays
// relative.
export function urlWithoutCredentials(address: string): {
  readonly url: string
  readonly signed: boolean
} {
  let url: URL
  let relative = false

  try {
    url = new URL(address)
  } catch {
    try {
      url = new URL(address, RELATIVE_BASE)
      relative = true
    } catch {
      return { url: address, signed: false }
    }
  }

  const userinfo = !relative && (url.username !== '' || url.password !== '')
  const signedQuery = queryHasCredentials(url.searchParams, NESTED_DEPTH)

  if (!userinfo && !signedQuery) {
    return { url: address, signed: false }
  }

  if (relative) {
    return { url: address.replace(/\?[^#]*/, ''), signed: true }
  }

  url.username = ''
  url.password = ''

  if (signedQuery) {
    url.search = ''
  }

  return { url: url.toString(), signed: true }
}

export function hasUrlCredentials(address: string): boolean {
  return urlWithoutCredentials(address).signed
}

// Whether the address names a user or password (`https://user:pass@host/`).
// Browsers refuse to fetch such an address, so the app does not accept it.
export function hasUrlUserinfo(address: string): boolean {
  try {
    const url = new URL(address)
    return url.username !== '' || url.password !== ''
  } catch {
    return false
  }
}

function queryHasCredentials(params: URLSearchParams, depth: number): boolean {
  for (const [key, value] of params) {
    if (CREDENTIAL_PARAMETER.test(key)) return true
    if (depth > 0 && nestedAddressHasCredentials(value, depth - 1)) return true
  }

  return false
}

function nestedAddressHasCredentials(value: string, depth: number): boolean {
  if (!/^https?:\/\//i.test(value)) return false

  try {
    const url = new URL(value)
    return (
      url.username !== '' ||
      url.password !== '' ||
      queryHasCredentials(url.searchParams, depth)
    )
  } catch {
    return false
  }
}

// Signed addresses this tab opened, by the address links show for them, so
// a reload, Back or Forward of a link without the signature reads with it
// again (S1). Kept in memory and in sessionStorage, which the browser clears
// with the tab, never in a link, history entry or localStorage.
const ACCESS_URLS_KEY = 'explorer.accessUrls'
const MAX_ACCESS_URLS = 50
let accessUrls: Map<string, string> | null = null
let accessStorage: () => Storage | null = defaultSessionStorage

// The address a link shows for `address`: without its credentials, which are
// remembered for this tab.
export function shareableUrl(address: string): string {
  const { url, signed } = urlWithoutCredentials(address)

  if (!signed) return address

  const urls = loadAccessUrls()

  if (urls.get(url) !== address) {
    urls.delete(url)
    urls.set(url, address)

    while (urls.size > MAX_ACCESS_URLS) {
      const oldest = urls.keys().next().value
      if (oldest === undefined) break
      urls.delete(oldest)
    }

    saveAccessUrls(urls)
  }

  return url
}

// The address to read for one a link shows: the signed address this tab
// opened it with, if any.
export function accessUrl(address: string): string {
  if (address === '' || hasUrlCredentials(address)) return address
  return loadAccessUrls().get(address) ?? address
}

// Whether a link shows `address` without credentials this tab holds for it.
export function hasRememberedAccess(address: string): boolean {
  return address !== '' && loadAccessUrls().has(address)
}

// Forgets the signed addresses (Clear Data, and tests).
export function forgetAccessUrls(): void {
  accessUrls = new Map()

  try {
    accessStorage()?.removeItem(ACCESS_URLS_KEY)
  } catch {
    // Storage is unavailable; the memory copy is cleared.
  }
}

// For tests: where the signed addresses are kept between reloads.
export function setAccessUrlStorage(storage: () => Storage | null): void {
  accessStorage = storage
  accessUrls = null
}

function loadAccessUrls(): Map<string, string> {
  if (accessUrls !== null) return accessUrls

  accessUrls = new Map()

  try {
    const parsed: unknown = JSON.parse(accessStorage()?.getItem(ACCESS_URLS_KEY) ?? '[]')

    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'string'
        ) {
          accessUrls.set(entry[0], entry[1])
        }
      }
    }
  } catch {
    // Unreadable or unavailable: start empty.
  }

  return accessUrls
}

function saveAccessUrls(urls: Map<string, string>): void {
  try {
    accessStorage()?.setItem(ACCESS_URLS_KEY, JSON.stringify([...urls]))
  } catch {
    // Storage is full or unavailable: the memory copy serves this page.
  }
}

function defaultSessionStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}
