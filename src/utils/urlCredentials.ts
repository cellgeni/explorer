// Query parameters that sign or authorise a request: S3 and Google Cloud
// presigned URLs, CloudFront and Azure SAS signatures, bearer tokens and API
// keys (`key` is Dataverse's and Google APIs'). A list of names cannot
// recognise every secret a host might accept, so links and stored addresses
// also drop user names and passwords, and redact addresses nested in another
// address's query.
const CREDENTIAL_PARAMETER =
  /^(?:x-amz-|x-goog-)|^(?:signature|sig|token|access_token|id_token|refresh_token|awsaccessid|awsaccesskeyid|googleaccessid|key-pair-id|key|api_key|apikey|x-api-key|password|secret|client_secret|jwt)$/i

// Parameters that are part of a signature but grant nothing alone: a
// CloudFront or Google expiry and policy, and an Azure SAS token's fields.
// Dropped with the credential they belong to, and only then.
const SIGNING_PARAMETER =
  /^(?:expires|policy|sv|ss|srt|sp|se|st|spr|sr|si|sip|skoid|sktid|skt|ske|sks|skv|sdd|ses|rscc|rscd|rsce|rscl|rsct)$/i

// Resolves an address on this site (`/data/run.h5ad`, `./run.h5ad`), which
// the app accepts, so its query can be read.
const RELATIVE_BASE = 'https://relative.invalid/'

// How deep an address in another's query (a proxy's `?url=`) is checked.
const NESTED_DEPTH = 2

// The address without what would grant access to it: the query parameters
// that sign or authorise it, with their signing companions, and any user
// name and password. Other parameters, such as the one naming the file
// (`?file=a.h5ad&token=…`), stay, so two signed addresses keep apart in
// links and in this tab's remembered access. An address nested in the query
// is redacted the same way. `signed` says something was removed. An address
// on this site stays relative.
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
  const search = searchWithoutCredentials(url.searchParams, NESTED_DEPTH)

  if (!userinfo && search === null) {
    return { url: address, signed: false }
  }

  if (relative) {
    return {
      url: search === null ? address : address.replace(/\?[^#]*/, search),
      signed: true,
    }
  }

  url.username = ''
  url.password = ''

  if (search !== null) {
    url.search = search
  }

  return { url: url.toString(), signed: true }
}

// An address on its own, or addresses in a message.
const ADDRESS = /^(?:https?:\/\/|\.{0,2}\/)\S*$/i
const URL_IN_TEXT = /https?:\/\/[^\s"'<>`]+/gi

// A message, such as a log line or an error, with every address in it
// without its credentials (EXP-026, EXP-198). Other text is unchanged.
export function textWithoutCredentials(text: string): string {
  if (ADDRESS.test(text)) {
    return urlWithoutCredentials(text).url
  }

  return text.replace(URL_IN_TEXT, (match) => {
    // Sentence punctuation after an address in a message is not part of it.
    const [, address = match, after = ''] = /^(.*?)([.,;:)]*)$/.exec(match) ?? []
    return `${urlWithoutCredentials(address).url}${after}`
  })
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

// The query (`?…`, or '' when nothing is left) without its credentials, or
// null when it has none.
function searchWithoutCredentials(params: URLSearchParams, depth: number): string | null {
  const kept = new URLSearchParams()
  let credential = false
  let nested = false

  for (const [key, value] of params) {
    if (CREDENTIAL_PARAMETER.test(key)) {
      credential = true
      continue
    }

    const redacted = depth > 0 ? nestedAddressWithoutCredentials(value, depth - 1) : null
    nested ||= redacted !== null
    kept.append(key, redacted ?? value)
  }

  if (!credential && !nested) return null

  if (credential) {
    for (const key of [...kept.keys()]) {
      if (SIGNING_PARAMETER.test(key)) kept.delete(key)
    }
  }

  const query = kept.toString()
  return query === '' ? '' : `?${query}`
}

// A nested address without its credentials, or null when it has none.
function nestedAddressWithoutCredentials(value: string, depth: number): string | null {
  if (!/^https?:\/\//i.test(value)) return null

  let url: URL

  try {
    url = new URL(value)
  } catch {
    return null
  }

  const userinfo = url.username !== '' || url.password !== ''
  const search = searchWithoutCredentials(url.searchParams, depth)

  if (!userinfo && search === null) return null

  url.username = ''
  url.password = ''
  if (search !== null) url.search = search
  return url.toString()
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
