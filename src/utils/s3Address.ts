// S3 addresses (`s3://bucket/key`). A link, a recent dataset, a manifest or a
// collection keeps the address as written; the readers fetch the object's
// unsigned HTTPS address, built from the bucket, the key and the endpoint
// settings (`s3Endpoint=`, `s3Region=`, `s3Style=` in a link). The address is
// turned into HTTPS where it comes in: the address form, a link, a recent
// dataset, a manifest or collection entry. Every HTTPS address built here is
// remembered with the S3 address it came from, so links, recent datasets and
// collection navigation write the S3 address again. An HTTPS address the app
// did not build here is never taken for an S3 one, however it looks.

export type S3AddressingStyle = 'virtual' | 'path'

// As a link or the address form gives them. A missing field takes its
// default: Amazon S3 in us-east-1, virtual-hosted addressing on Amazon (path
// style for a bucket name with dots, whose host the certificate does not
// cover) and path style on another endpoint.
export interface S3Settings {
  readonly endpoint?: string
  readonly region?: string
  readonly style?: S3AddressingStyle
}

export const DEFAULT_S3_REGION = 'us-east-1'

// Regions offered beside the address field. Any other region can be typed.
export const AWS_S3_REGIONS: readonly string[] = [
  'us-east-1',
  'us-east-2',
  'us-west-1',
  'us-west-2',
  'ca-central-1',
  'sa-east-1',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-central-1',
  'eu-central-2',
  'eu-north-1',
  'eu-south-1',
  'eu-south-2',
  'ap-south-1',
  'ap-northeast-1',
  'ap-northeast-2',
  'ap-northeast-3',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-east-1',
  'me-central-1',
  'af-south-1',
]

export const S3_ADDRESS_ERROR_NAME = 'S3AddressError'

// An S3 address, or its endpoint settings, that cannot be turned into an
// address to read. Nothing was requested.
export class S3AddressError extends Error {
  constructor(message: string) {
    super(message)
    this.name = S3_ADDRESS_ERROR_NAME
  }
}

export function isS3Address(text: string): boolean {
  return /^s3:\/\//i.test(text.trim())
}

// An object, or a folder (a key ending in '/'), in a bucket.
export interface S3Location {
  readonly bucket: string
  // The key as written: percent escapes stand for the bytes they encode.
  readonly keyText: string
  // The key itself.
  readonly key: string
  // An object's version, from `?versionId=` (plan 37); the current version
  // when absent.
  readonly versionId?: string
}

// An S3 address with the HTTPS address it is read from.
export interface S3Source extends S3Location {
  // `s3://bucket/key`, as written.
  readonly address: string
  readonly settings: S3Settings
  readonly url: string
}

export function parseS3Address(text: string): S3Location {
  const trimmed = text.trim()

  if (!isS3Address(trimmed)) {
    throw new S3AddressError(`"${trimmed}" is not an S3 address (s3://bucket/key).`)
  }

  const rest = trimmed.slice('s3://'.length)
  const queryStart = rest.indexOf('?')
  const path = queryStart === -1 ? rest : rest.slice(0, queryStart)
  const slash = path.indexOf('/')
  const bucket = slash === -1 ? path : path.slice(0, slash)
  const keyText = slash === -1 ? '' : path.slice(slash + 1)

  checkBucket(bucket, trimmed)
  const key = decodeKey(keyText, trimmed)

  if (queryStart === -1) {
    return { bucket, keyText, key }
  }

  const versionId = parseVersionQuery(rest.slice(queryStart + 1), trimmed)

  if (keyText === '' || keyText.endsWith('/')) {
    throw new S3AddressError(
      `${trimmed} names a folder, which has no versions: a versionId names a version of one object.`,
    )
  }

  return { bucket, keyText, key, versionId }
}

// The one query an S3 address takes, `versionId=<id>`: the version of the
// object it names, read as S3 reads it in a GET's query, and the one query a
// grant signs (s3Access). The id is written as in a URL, `%2F` for a slash.
function parseVersionQuery(query: string, address: string): string {
  const match = /^versionId=([^&#]+)$/.exec(query)

  if (match === null) {
    throw new S3AddressError(
      `${address} has a query or fragment other than one versionId=<id>, the only query an S3 address takes. Write "?" and "#" in a key as %3F and %23.`,
    )
  }

  let versionId: string

  try {
    versionId = decodeURIComponent(match[1] ?? '')
  } catch {
    throw new S3AddressError(
      `The versionId in ${address} holds a "%" that starts no escape, or escapes that are not UTF-8 text.`,
    )
  }

  if (versionId === '' || [...versionId].some((character) => isControl(character))) {
    throw new S3AddressError(
      `The versionId in ${address} is empty or holds a control character.`,
    )
  }

  return versionId
}

function isControl(character: string): boolean {
  const code = character.charCodeAt(0)
  return code < 0x20 || code === 0x7f
}

// The settings as a link writes them: an endpoint without a trailing slash,
// a lower-case region. Throws when one cannot be used.
export function normalizeS3Settings(settings: S3Settings): S3Settings {
  const endpoint =
    settings.endpoint === undefined || settings.endpoint.trim() === ''
      ? undefined
      : endpointText(checkS3Endpoint(settings.endpoint))
  const region =
    settings.region === undefined || settings.region.trim() === ''
      ? undefined
      : settings.region.trim().toLowerCase()

  if (region !== undefined) {
    checkRegion(region, endpoint === undefined)
  }

  return {
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(region === undefined ? {} : { region }),
    ...(settings.style === undefined ? {} : { style: settings.style }),
  }
}

export function parseS3Style(value: string | undefined): S3AddressingStyle | undefined {
  const style = value?.trim().toLowerCase()
  return style === 'virtual' || style === 'path' ? style : undefined
}

// The HTTPS address an object is read from, unsigned.
export function s3HttpsUrl(location: S3Location, settings: S3Settings = {}): string {
  const { endpoint, region, style: givenStyle } = normalizeS3Settings(settings)
  const effectiveRegion = region ?? DEFAULT_S3_REGION
  const hostable = isVirtualHostable(location.bucket)
  const style: S3AddressingStyle =
    givenStyle ?? (endpoint === undefined && hostable ? 'virtual' : 'path')

  if (style === 'virtual' && !hostable) {
    throw new S3AddressError(
      `The bucket "${location.bucket}" cannot be addressed virtual-hosted: its name is not one host name label (lower-case letters, digits and hyphens, no dots). Use path-style addressing.`,
    )
  }

  const path = encodeKey(location.key)
  let url: string

  if (endpoint === undefined) {
    const host = `s3.${effectiveRegion}.${effectiveRegion.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com'}`
    url =
      style === 'virtual'
        ? `https://${location.bucket}.${host}/${path}`
        : `https://${host}/${location.bucket}/${path}`
  } else {
    const parsed = new URL(endpoint)
    const basePath = parsed.pathname.replace(/\/+$/, '')
    url =
      style === 'virtual'
        ? `${parsed.protocol}//${location.bucket}.${parsed.host}${basePath}/${path}`
        : `${parsed.origin}${basePath}/${location.bucket}/${path}`
  }

  if (location.versionId !== undefined) {
    url = `${url}?versionId=${encodeKey(location.versionId).replaceAll('/', '%2F')}`
  }

  // The address is built so the browser reads it as written. Should its URL
  // parser change it all the same, the request would go elsewhere; a
  // virtual-hosted bucket on an endpoint given by IP address is no host at
  // all.
  if (!readsAsWritten(url)) {
    throw new S3AddressError(
      `s3://${location.bucket}/${location.keyText} does not make an address the browser reads as written${style === 'virtual' ? '; try path-style addressing' : ''}.`,
    )
  }

  return url
}

function readsAsWritten(url: string): boolean {
  try {
    return new URL(url).href === url
  } catch {
    return false
  }
}

// Turns an S3 address into the HTTPS address it is read from, and remembers
// it, so the S3 address is written again where the HTTPS one is shown. The
// viewer's own fragment on a file (an AnnData section, `#obs.<column>=…`)
// stays on both.
export function resolveS3Address(text: string, settings: S3Settings = {}): S3Source {
  const { address, fragment } = splitViewerFragment(text.trim())
  const location = parseS3Address(address)
  const normalized = normalizeS3Settings(settings)
  const url = s3HttpsUrl(location, normalized)

  return remember({
    ...location,
    address: `s3://${address.slice('s3://'.length)}${fragment}`,
    settings: normalized,
    url: `${url}${fragment}`,
  })
}

// A fragment the viewer writes on an address it builds, which names part of
// the file and is never sent: an AnnData section (annDataSections.ts). Any
// other "#" in an S3 address is refused, as a key holds it as %23.
const VIEWER_FRAGMENT = /#obs\.[^#]*$/

function splitViewerFragment(text: string): {
  readonly address: string
  readonly fragment: string
} {
  const match = VIEWER_FRAGMENT.exec(text)
  return match === null
    ? { address: text, fragment: '' }
    : { address: text.slice(0, match.index), fragment: match[0] }
}

// The HTTPS address to read for an address as given: an S3 address in the
// HTTPS form, with these settings; another address unchanged. An S3 address
// that cannot be used is returned unchanged too, for the reader to report
// (s3AddressProblem).
export function readableAddress(
  text: string,
  settings: S3Settings = activeSettings,
): string {
  if (!isS3Address(text)) return text

  try {
    return resolveS3Address(text, settings).url
  } catch {
    return text.trim()
  }
}

// What the address form says an S3 address is read at, before it is opened:
// the HTTPS address, or why there is none. Nothing is remembered.
export function previewS3Address(
  text: string,
  settings: S3Settings,
): { readonly url: string } | { readonly error: string } {
  try {
    const { address, fragment } = splitViewerFragment(text.trim())
    return { url: `${s3HttpsUrl(parseS3Address(address), settings)}${fragment}` }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

// Whether any setting differs from its default.
export function hasS3Settings(settings: S3Settings): boolean {
  return (
    (settings.endpoint ?? '').trim() !== '' ||
    (settings.region ?? '').trim() !== '' ||
    settings.style !== undefined
  )
}

// Why an S3 address given to a reader unchanged cannot be read.
export function s3AddressProblem(
  text: string,
  settings: S3Settings = activeSettings,
): S3AddressError {
  try {
    resolveS3Address(text, settings)
  } catch (error) {
    if (error instanceof S3AddressError) return error
  }

  return new S3AddressError(`${text.trim()} was not turned into an address to read.`)
}

// The S3 address an HTTPS address was built from, as it was written, with
// the settings it was built with; undefined for any other address. The same
// address with or without a trailing slash names the same folder.
export function s3SourceOf(url: string): S3Source | undefined {
  const exact = sources.get(url)
  if (exact !== undefined) return exact

  const { address: withoutFragment, fragment } = splitViewerFragment(url)

  if (fragment !== '') {
    const source = s3SourceOf(withoutFragment)
    return source === undefined
      ? undefined
      : { ...source, address: `${source.address}${fragment}`, url }
  }

  const trimmed = url.replace(/\/+$/, '')

  for (const candidate of [trimmed, `${trimmed}/`]) {
    const source = candidate === url ? undefined : sources.get(candidate)

    if (source !== undefined) {
      const slashes = url.slice(trimmed.length)
      const keyText = `${source.keyText.replace(/\/+$/, '')}${slashes}`
      return withKeyText(source, keyText)
    }
  }

  return undefined
}

// The address of a file found beside an object, such as an `.h5ad` file's
// `.json` reference, which has versions of its own: `url` without the
// version its S3 address names. Any other address is returned unchanged.
export function unversionedS3Url(url: string): string {
  const { address, fragment } = splitViewerFragment(url)
  const source = s3SourceOf(address)

  if (source?.versionId === undefined) {
    return url
  }

  return `${remember(withKeyText(source, source.keyText)).url}${fragment}`
}

// The HTTPS address of the bucket that an address built here, or one in a
// folder built here, lies in, ending in '/': where the bucket's listing is
// asked for, in the addressing its settings give. Undefined for an address
// not under one built from an S3 address.
export function s3BucketRootOf(url: string): string | undefined {
  const address = splitViewerFragment(url).address.replace(/\?.*$/, '')
  let candidate = address

  for (;;) {
    const source = s3SourceOf(candidate)

    if (source !== undefined) {
      const root = s3HttpsUrl(
        { bucket: source.bucket, keyText: '', key: '' },
        source.settings,
      )
      return `${address.replace(/\/+$/, '')}/`.startsWith(root) ? root : undefined
    }

    const parent = candidate.replace(/\/+$/, '').replace(/\/[^/]*$/, '')

    if (parent === candidate || !/^[a-z][a-z\d+.-]*:\/\/[^/]+\//i.test(`${parent}/`)) {
      return undefined
    }

    candidate = parent
  }
}

// The address to show and to write for one read here: its S3 address when it
// was built from one.
export function displayAddress(url: string): string {
  return s3SourceOf(url)?.address ?? url
}

// A path in a manifest or collection read from S3, resolved against the
// folder `base` names, as the S3 address it stands for: `..` stops at the
// bucket and `/` starts there. An absolute S3 address takes the same
// settings as the base.
export function resolveS3Path(base: S3Source, path: string): S3Source {
  if (isS3Address(path)) return resolveS3Address(path, base.settings)

  if (
    /[?#]/.test(path) ||
    path.startsWith('//') ||
    /^[a-z][a-z\d+.-]*:\/\//i.test(path)
  ) {
    throw new S3AddressError(
      `"${path}" cannot be resolved in s3://${base.bucket}/: a path there has no query, fragment or host. Write "?" as %3F and "#" as %23.`,
    )
  }

  const folder = base.keyText.replace(/\/+$/, '')
  const segments = path.startsWith('/') || folder === '' ? [] : folder.split('/')
  const parts = path.replace(/^\/+/, '').split('/')
  let folderEnd = false

  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1
    folderEnd = last && (part === '' || part === '.' || part === '..')

    if (part === '.') continue
    if (part === '..') {
      segments.pop()
      continue
    }
    if (part === '' && last) continue
    segments.push(part)
  }

  const keyText = `${segments.join('/')}${folderEnd && segments.length > 0 ? '/' : ''}`
  return remember(withKeyText(base, keyText))
}

// The folder holding the object or folder `source` names, without a
// trailing slash, as parentUrl gives it for an HTTPS address.
export function s3ParentOf(source: S3Source): S3Source {
  const keyText = `/${source.keyText}`
    .replace(/\/[^/]*$/, '')
    .replace(/\/+$/, '')
    .replace(/^\//, '')
  return remember(withKeyText(source, keyText))
}

// The settings shared by the S3 addresses of this tab that came without
// their own: those of the link it opened, or of the address form. Applied to
// S3 addresses only.
let activeSettings: S3Settings = {}

export function activeS3Settings(): S3Settings {
  return activeSettings
}

export function setActiveS3Settings(settings: S3Settings): void {
  activeSettings = settings
}

// Whether the address an S3 address was built into is the one `settings`
// build: a link writes one set of settings for all its S3 addresses.
export function readsSameWith(source: S3Source, settings: S3Settings): boolean {
  try {
    return s3HttpsUrl(source, settings) === splitViewerFragment(source.url).address
  } catch {
    return false
  }
}

// For tests.
export function forgetS3Sources(): void {
  sources.clear()
  activeSettings = {}
}

// The HTTPS addresses built here, newest last. A collection lists at most
// 500 datasets, each with a few images and files, so this holds a study's
// worth; the oldest go first.
const MAX_SOURCES = 4096
const sources = new Map<string, S3Source>()

function remember(source: S3Source): S3Source {
  sources.delete(source.url)
  sources.set(source.url, source)

  while (sources.size > MAX_SOURCES) {
    const oldest = sources.keys().next().value
    if (oldest === undefined) break
    sources.delete(oldest)
  }

  return source
}

function withKeyText(source: S3Source, keyText: string): S3Source {
  const address = `s3://${source.bucket}/${keyText}`
  const location: S3Location = {
    bucket: source.bucket,
    keyText,
    key: decodeKey(keyText, address),
  }

  return {
    ...location,
    address,
    settings: source.settings,
    url: s3HttpsUrl(location, source.settings),
  }
}

// Bucket names as S3 and S3-compatible stores allow them: 3 to 255 letters,
// digits, dots, hyphens and underscores, beginning and ending with a letter or
// digit. Upper case and underscores are left from older Amazon buckets.
function checkBucket(bucket: string, address: string): void {
  if (bucket === '') {
    throw new S3AddressError(`${address} names no bucket: write s3://bucket/key.`)
  }

  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]{1,253})[A-Za-z0-9]$/.test(bucket)) {
    throw new S3AddressError(
      `"${bucket}" in ${address} is not a bucket name: 3 to 255 letters, digits, dots, hyphens or underscores, beginning and ending with a letter or digit.`,
    )
  }
}

// A name a virtual-hosted address can carry as its first host label: the
// browser lower-cases a host, and a wildcard certificate covers one label, so
// a name with capitals or dots would be read from elsewhere or refused.
function isVirtualHostable(bucket: string): boolean {
  return (
    bucket.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(bucket) &&
    !/^xn--/.test(bucket)
  )
}

const UTF8 = new TextDecoder('utf-8', { fatal: true })
const ENCODER = new TextEncoder()

// The key a key as written names. Percent escapes stand for bytes, as in a
// URL; other characters, spaces and plus signs among them, for themselves.
// Refused: a query or fragment, which a URL would split off; control
// characters; a `%` that starts no escape; bytes that are not UTF-8; and `.`
// or `..` as a whole segment, which the browser would resolve away.
function decodeKey(keyText: string, address: string): string {
  for (const character of keyText) {
    if (isControl(character)) {
      throw new S3AddressError(
        `${JSON.stringify(address)} holds a control character such as a tab or line break.`,
      )
    }
  }

  if (/[?#]/.test(keyText)) {
    throw new S3AddressError(
      `${address} holds "?" or "#", which an address would read as a query or fragment. Write them in the key as %3F and %23.`,
    )
  }

  if (/%(?![0-9A-Fa-f]{2})/.test(keyText)) {
    throw new S3AddressError(
      `${address} holds a "%" that starts no escape. Write a "%" in the key as %25.`,
    )
  }

  const bytes: number[] = []

  for (let index = 0; index < keyText.length;) {
    if (keyText[index] === '%') {
      bytes.push(Number.parseInt(keyText.slice(index + 1, index + 3), 16))
      index += 3
      continue
    }

    const codePoint = keyText.codePointAt(index) ?? 0
    const character = String.fromCodePoint(codePoint)
    bytes.push(...ENCODER.encode(character))
    index += character.length
  }

  let key: string

  try {
    key = UTF8.decode(new Uint8Array(bytes))
  } catch {
    throw new S3AddressError(`${address} holds escapes that are not UTF-8 text.`)
  }

  if (key.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new S3AddressError(
      `${address} has "." or ".." as a folder name, which the browser would resolve to another key.`,
    )
  }

  return key
}

// The key as an address path: each byte but letters, digits, '-', '_', '.',
// '~' and '/' percent-encoded, as S3 signs a key. A plus sign is encoded, so
// no host reads it as a space.
export function encodeKey(key: string): string {
  let path = ''

  for (const byte of ENCODER.encode(key)) {
    const character = String.fromCharCode(byte)
    path += /[A-Za-z0-9\-_.~/]/.test(character)
      ? character
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }

  return path
}

// An endpoint: an https address with no user name, password, query or
// fragment. Plain http only for this computer, for a test store.
export function checkS3Endpoint(endpoint: string): URL {
  const trimmed = endpoint.trim()
  let url: URL

  try {
    url = new URL(trimmed)
  } catch {
    throw new S3AddressError(
      `The S3 endpoint "${trimmed}" is not an address: give one such as https://s3.example.org.`,
    )
  }

  if (url.username !== '' || url.password !== '') {
    throw new S3AddressError(
      'The S3 endpoint has a user name or password. Give the endpoint alone.',
    )
  }

  if (/[?#]/.test(trimmed)) {
    throw new S3AddressError(
      `The S3 endpoint ${url.origin} has a query or fragment. Give the endpoint alone.`,
    )
  }

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url))) {
    throw new S3AddressError(
      `The S3 endpoint ${url.origin} is not https. Use the endpoint's https address (plain http only for this computer).`,
    )
  }

  return url
}

function endpointText(url: URL): string {
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

function isLoopback(url: URL): boolean {
  return (
    url.hostname === 'localhost' ||
    url.hostname.endsWith('.localhost') ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]'
  )
}

// Amazon's regions name its hosts, so only their form is taken there
// (us-east-1, ap-southeast-2, us-gov-west-1). Another endpoint's region only
// signs requests; S3-compatible stores name theirs freely ("default").
function checkRegion(region: string, aws: boolean): void {
  const valid = aws
    ? /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)
    : /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/.test(region)

  if (!valid) {
    throw new S3AddressError(
      aws
        ? `"${region}" is not an Amazon S3 region, such as us-east-1 or eu-west-2.`
        : `"${region}" is not a region name: letters, digits, hyphens and underscores.`,
    )
  }
}
