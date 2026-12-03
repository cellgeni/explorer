// Private S3 buckets (plan 37, M2): the reader's own credentials, bound to
// the one destination they were given for, and the presigned addresses the
// app reads that bucket's objects at.
//
// - A grant is an endpoint, a bucket, its addressing and the signing region,
//   with an access key, a secret and an optional session token. It is kept in
//   this module's memory only: never in storage, a link, a log, a worker
//   message or an error. Reloading the page, or another tab, needs the
//   credentials again. Replacing a grant gives it a new generation, so
//   nothing signed or cached for the old one is used again.
// - An address is read with a grant only when it is that bucket's own route:
//   an object under the bucket's HTTPS root (`https://bucket.host/…` or
//   `https://host/bucket/…`), or the bucket's ListObjectsV2 listing. A link,
//   a redirect, a manifest entry or a collection never carries a grant to
//   another bucket or endpoint; a second bucket needs its own.
// - Each read is signed in its query (SigV4, service s3) for its exact
//   method, path and query, just before it is sent; Range is not signed, so
//   one GET address serves every range of the object until it is renewed.
//   No Authorization header is sent.
// - A presigned address lives 15 minutes (S3_URL_LIFETIME_MS), never past the
//   credentials' own expiry, and is renewed a minute before it ends. Readers
//   that send their own requests (h5wasm, DuckDB) ask for one with
//   presignS3Url; the others fetch through fetchWithS3Access.
// - A worker that reads dataset files is given the granted buckets' routes,
//   never their credentials, and a port to ask the page for presigned
//   addresses (connectS3Access on the page, acceptS3Access in the worker).

import {
  isS3Address,
  normalizeS3Settings,
  s3HttpsUrl,
  type S3Settings,
} from '../utils/s3Address'

export const S3_URL_LIFETIME_MS = 15 * 60_000
export const S3_URL_RENEW_BEFORE_MS = 60_000
const DEFAULT_REGION = 'us-east-1'
const MAX_SIGNED_URLS = 2048

export interface S3Credentials {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly sessionToken?: string | undefined
  // When temporary credentials end, if known.
  readonly expiration?: Date | undefined
}

export interface S3AccessDestination {
  readonly bucket: string
  // The endpoint, signing region and addressing, as the address field gives
  // them (s3Address.ts).
  readonly settings: S3Settings
}

// A grant as the rest of the app sees it: where it reads, never how.
export interface S3AccessGrant {
  // Opaque, and new each time credentials are given or replaced.
  readonly generation: string
  readonly bucket: string
  readonly settings: S3Settings
  readonly region: string
  // The bucket's HTTPS root, ending in '/'.
  readonly root: string
  // "s3://bucket on host (region)", for messages.
  readonly label: string
  // When the credentials end, in ms since the epoch, if known.
  readonly expiresAt?: number
}

export type S3Operation = 'object' | 'list'

export const S3_ACCESS_ERROR_NAME = 'S3AccessError'

// A private read that cannot be signed or was refused for its credentials:
// its message names the operation, the status and the bucket, never the
// signed address.
export class S3AccessError extends Error {
  readonly bucketLabel: string | undefined
  readonly status: number | undefined
  // Credentials that have ended or were refused: replacing them is the fix.
  readonly needsCredentials: boolean

  constructor(
    message: string,
    options: {
      readonly bucketLabel?: string
      readonly status?: number
      readonly needsCredentials?: boolean
    } = {},
  ) {
    super(message)
    this.name = S3_ACCESS_ERROR_NAME
    this.bucketLabel = options.bucketLabel
    this.status = options.status
    this.needsCredentials = options.needsCredentials ?? false
  }
}

interface Grant extends S3AccessGrant {
  // The page's grants only: a worker's are signed by the page.
  readonly credentials?: S3Credentials
  // The bucket's listing route: the root without its trailing slash for
  // path style, the root itself virtual-hosted.
  readonly listRoots: readonly string[]
}

const grants = new Map<string, Grant>()
// Buckets whose credentials were disconnected or replaced, by root, with
// their labels: their reads are refused, unsent, until credentials are given
// again, so nothing read with the old ones is read again without them, and a
// copy kept from before is not taken for theirs.
const endedRoots = new Map<string, string>()
let snapshot: readonly S3AccessGrant[] = []
const listeners = new Set<() => void>()
let clock: () => number = () => Date.now()
let urlLifetime = S3_URL_LIFETIME_MS
let generations = 0

// Binds credentials to one bucket, in place of any for the same bucket and
// endpoint. Throws S3AddressError for settings that make no address.
export function grantS3Access(
  destination: S3AccessDestination,
  credentials: S3Credentials,
): S3AccessGrant {
  const settings = normalizeS3Settings(destination.settings)
  const root = s3HttpsUrl({ bucket: destination.bucket, keyText: '', key: '' }, settings)
  const accessKeyId = credentials.accessKeyId.trim()
  const secretAccessKey = credentials.secretAccessKey.trim()
  const sessionToken = credentials.sessionToken?.trim()

  if (accessKeyId === '' || secretAccessKey === '') {
    throw new S3AccessError('An access key ID and a secret access key are needed.')
  }

  // What the old credentials read is not read with the new ones: readers
  // opened with them are told (subscribeS3Access) and open again.
  for (const [generation, grant] of grants) {
    if (grant.root === root) {
      grants.delete(generation)
      forgetSigned(generation)
    }
  }

  endedRoots.delete(root)
  generations += 1
  const region = settings.region ?? DEFAULT_REGION
  const host = new URL(root).host
  const generation = `g${generations.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const expiresAt = credentials.expiration?.getTime()
  const grant: Grant = {
    generation,
    bucket: destination.bucket,
    settings,
    region,
    root,
    label: `s3://${destination.bucket} on ${host} (${region})`,
    ...(expiresAt === undefined || !Number.isFinite(expiresAt) ? {} : { expiresAt }),
    credentials: {
      accessKeyId,
      secretAccessKey,
      ...(sessionToken === undefined || sessionToken === '' ? {} : { sessionToken }),
    },
    listRoots: root.endsWith('/') ? [root, root.slice(0, -1)] : [root],
  }

  grants.set(generation, grant)
  notify()
  return publicGrant(grant)
}

// The label a grant for this destination would have, for the form to show
// before the credentials are applied; undefined when the settings make no
// address.
export function s3DestinationLabel(destination: S3AccessDestination): string | undefined {
  try {
    const settings = normalizeS3Settings(destination.settings)
    const root = s3HttpsUrl(
      { bucket: destination.bucket, keyText: '', key: '' },
      settings,
    )
    return `s3://${destination.bucket} on ${new URL(root).host} (${settings.region ?? DEFAULT_REGION})`
  } catch {
    return undefined
  }
}

// Disconnects one grant, or all of them (Clear Data).
export function revokeS3Access(generation?: string): void {
  const revoked =
    generation === undefined
      ? [...grants.values()]
      : [grants.get(generation)].filter((grant) => grant !== undefined)

  if (revoked.length === 0) return

  for (const grant of revoked) {
    grants.delete(grant.generation)
    forgetSigned(grant.generation)
    endedRoots.set(grant.root, grant.label)
  }

  notify()
}

// The label of the bucket `address` is under, when its credentials were
// disconnected or replaced and none given since; such a read is refused.
export function endedS3Access(address: string): string | undefined {
  if (endedRoots.size === 0 || s3AccessFor(address) !== undefined) return undefined

  const { base } = splitAddress(address)

  for (const [root, label] of endedRoots) {
    if (base.startsWith(root) || `${base}/` === root) return label
  }

  return undefined
}

// The grants given, the same array until one changes (for
// useSyncExternalStore).
export function s3AccessGrants(): readonly S3AccessGrant[] {
  return snapshot
}

// Told when a grant is given, replaced or revoked: readers drop what they
// read with an old one.
export function subscribeS3Access(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// The grant an address is read with, and what it reads, or undefined for an
// address that is no granted bucket's own. Addresses are compared as the
// resolver builds them; a query other than an object's versionId or the
// listing's parameters is no recognised read.
export function s3AccessFor(
  address: string,
): { readonly grant: S3AccessGrant; readonly operation: S3Operation } | undefined {
  if (grants.size === 0 || isS3Address(address)) return undefined

  const { base, query } = splitAddress(address)

  for (const grant of grants.values()) {
    if (grant.listRoots.includes(base) && isListQuery(query)) {
      return { grant: publicGrant(grant), operation: 'list' }
    }

    if (base.startsWith(grant.root) && base !== grant.root && isObjectQuery(query)) {
      return { grant: publicGrant(grant), operation: 'object' }
    }
  }

  return undefined
}

// Whether the address is read with a grant, or was until its credentials
// were disconnected: such reads stay out of the persistent byte-range cache,
// and out of any public copy of the object.
export function isPrivateS3Address(address: string): boolean {
  return s3AccessFor(address) !== undefined || endedS3Access(address) !== undefined
}

// The bucket a private address belongs to, for an error message.
export function s3AccessLabel(address: string): string | undefined {
  return s3AccessFor(address)?.grant.label
}

export interface PresignOptions {
  // Sign again even if an address signed earlier is still current.
  readonly renew?: boolean
  // Sign again unless the current address lives at least this long: for a
  // reader that cannot ask again part way (h5wasm's synchronous reads).
  readonly atLeastMs?: number
}

// The address to send a GET or HEAD for `address` to, signed for that method
// alone. Reused until a minute before it ends; renewals of one address run
// once. Throws S3AccessError for an address no grant reads, or for
// credentials that have ended.
export async function presignS3Url(
  method: 'GET' | 'HEAD',
  address: string,
  options: PresignOptions = {},
): Promise<string> {
  return (await presignSigned(method, address, options)).url
}

// The address signed for `method` and `address` while it has more than
// `atLeastMs` to live, for a synchronous read; undefined when none has
// (presignS3Url first).
export function signedS3UrlNow(
  method: 'GET' | 'HEAD',
  address: string,
  atLeastMs = 0,
): string | undefined {
  const access = s3AccessFor(address)
  if (access === undefined) return undefined

  const key = `${access.grant.generation}\n${method}\n${splitAddress(address).withoutFragment}`
  const known = signed.get(key)

  return known !== undefined && known.expiresAt - clock() > atLeastMs
    ? known.url
    : undefined
}

async function presignSigned(
  method: 'GET' | 'HEAD',
  address: string,
  options: PresignOptions,
): Promise<Signed> {
  const access = s3AccessFor(address)

  if (access === undefined) {
    throw (
      endedError(address) ??
      new S3AccessError(
        `${method} is not a read of a bucket this tab has credentials for.`,
      )
    )
  }

  const grant = grants.get(access.grant.generation)
  if (grant === undefined) throw new S3AccessError('The credentials were disconnected.')

  const url = splitAddress(address).withoutFragment
  const key = `${grant.generation}\n${method}\n${url}`
  const now = clock()
  const known = signed.get(key)

  const lastsLongEnough = (entry: Signed) =>
    now < entry.renewAt && entry.expiresAt - now >= (options.atLeastMs ?? 0)

  if (options.renew !== true && known !== undefined && lastsLongEnough(known)) {
    return known
  }

  const running = pending.get(key)
  if (running !== undefined && options.renew !== true) return running

  const signing = (
    grant.credentials === undefined
      ? signOnPage(grant, method, url, options)
      : sign(grant, grant.credentials, method, url, now)
  ).then(
    (result) => {
      if (pending.get(key) === signing) pending.delete(key)
      // A grant revoked while signing leaves nothing behind.
      if (!grants.has(grant.generation)) {
        throw new S3AccessError('The credentials were disconnected.')
      }
      signed.delete(key)
      signed.set(key, result)
      while (signed.size > MAX_SIGNED_URLS) {
        const oldest = signed.keys().next().value
        if (oldest === undefined) break
        signed.delete(oldest)
      }
      return result
    },
    (error: unknown) => {
      if (pending.get(key) === signing) pending.delete(key)
      throw error
    },
  )

  pending.set(key, signing)
  return signing
}

// A fetch for the app's own reads: a granted bucket's object or listing is
// read at its presigned address, with no redirects followed and nothing
// kept in the HTTP cache; any other address is fetched as it is. A
// signature that has expired is renewed and the read sent once more; a
// refusal for the credentials themselves throws S3AccessError, so a reader
// does not take it for a missing file.
export async function fetchWithS3Access(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const address =
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const access = s3AccessFor(address)

  if (access === undefined) {
    const ended = endedError(address)
    if (ended !== undefined) throw ended
    // Passed on as given, so the page's fetch sees what it would have.
    return init === undefined ? fetchImpl(input) : fetchImpl(input, init)
  }

  const requestInit: RequestInit =
    typeof input === 'string' || input instanceof URL
      ? (init ?? {})
      : {
          method: input.method,
          headers: input.headers,
          signal: input.signal,
          ...init,
        }
  const method = (requestInit.method ?? 'GET').toUpperCase()

  if (method !== 'GET' && method !== 'HEAD') {
    throw new S3AccessError(`${method} is not a read; only GET and HEAD are signed.`, {
      bucketLabel: access.grant.label,
    })
  }

  const send = async (renew: boolean) => {
    const url = await presignS3Url(method, address, { renew })
    requestInit.signal?.throwIfAborted()
    const response = await fetchImpl(url, {
      ...requestInit,
      method,
      redirect: 'manual',
      cache: 'no-store',
    })
    // When the host answered: a refusal it does not explain came after the
    // signature ended, or not.
    return { response, answeredAt: clock(), url }
  }

  const first = await send(false)
  checkRedirect(first.response, access.grant.label)

  const refusal = await classifyRefusal(first.response, method)

  if (
    refusal === 'expired-signature' ||
    (refusal === 'unknown' && signatureEnded(first.url, first.answeredAt))
  ) {
    await first.response.body?.cancel()
    const second = await send(true)
    checkRedirect(second.response, access.grant.label)
    const again = await classifyRefusal(second.response, method)
    if (again !== 'none' && again !== 'unknown' && again !== 'denied') {
      throw refusalError(again, access.grant.label, second.response.status)
    }
    return unsignedResponse(second.response, address)
  }

  if (refusal !== 'none' && refusal !== 'unknown' && refusal !== 'denied') {
    await first.response.body?.cancel()
    throw refusalError(refusal, access.grant.label, first.response.status)
  }

  return unsignedResponse(first.response, address)
}

// The response as the reader asked for it: its `url` is the object's own
// address, so a reader that names it in a message or a log never shows the
// signed one.
function unsignedResponse(response: Response, address: string): Response {
  Object.defineProperty(response, 'url', { value: splitAddress(address).withoutFragment })
  return response
}

function endedError(address: string): S3AccessError | undefined {
  const label = endedS3Access(address)

  return label === undefined
    ? undefined
    : new S3AccessError(
        `The credentials for ${label} were disconnected or replaced. Give credentials for it to read it again.`,
        { bucketLabel: label, needsCredentials: true },
      )
}

// For tests: the time presigned addresses are dated by.
export function setS3AccessClock(now: () => number): void {
  clock = now
}

// How long a presigned address lives: S3_URL_LIFETIME_MS unless a test
// shortens it to see renewal.
export function setS3UrlLifetime(milliseconds: number): void {
  urlLifetime = milliseconds
}

// For tests.
export function resetS3Access(): void {
  grants.clear()
  endedRoots.clear()
  snapshot = []
  signed.clear()
  pending.clear()
  clock = () => Date.now()
  urlLifetime = S3_URL_LIFETIME_MS
  pagePort?.close()
  pagePort = null
  for (const { reject } of awaiting.values()) {
    reject(new S3AccessError('The credentials were disconnected.'))
  }
  awaiting.clear()
}

// Workers. The page sends a worker the routes of its grants (generation,
// bucket, root, label; no credentials) with a port, before the worker's first
// request. The worker asks on the port for each address it reads; the page
// signs it only if one of its own grants, of the same generation, reads it,
// so a worker cannot reach another bucket or outlive a replaced grant. The
// routes follow the page's grants for as long as the port is open.

const ACCESS_MESSAGE = 'explorerS3Access'

// The routes a worker is given: a grant without its credentials.
type S3Route = Omit<Grant, 'credentials'>

interface SigningRequest {
  readonly id: number
  readonly generation: string
  readonly method: 'GET' | 'HEAD'
  readonly url: string
  readonly renew: boolean
  readonly atLeastMs: number
}

type SigningReply =
  | { readonly id: number; readonly signed: Signed }
  | {
      readonly id: number
      readonly error: {
        readonly message: string
        readonly bucketLabel?: string
        readonly status?: number
        readonly needsCredentials: boolean
      }
    }

// The part of a Worker connectS3Access posts to.
export interface S3AccessWorker {
  postMessage(message: unknown, transfer: Transferable[]): void
}

// Gives `worker` the routes of this tab's grants and a port to have its reads
// signed on the page, before the worker is sent anything else. Without grants
// nothing is sent, unless `always` (a worker that outlives a dataset, which a
// later grant may be for). Returns the function that closes the port.
export function connectS3Access(
  worker: S3AccessWorker,
  options: { readonly always?: boolean } = {},
): (() => void) | undefined {
  if (grants.size === 0 && options.always !== true) return undefined

  const channel = new MessageChannel()
  const port = channel.port1
  const unsubscribe = subscribeS3Access(() => {
    port.postMessage({ routes: workerRoutes() })
  })

  port.onmessage = (event: MessageEvent<unknown>) => {
    void answerSigning(port, event.data)
  }
  worker.postMessage({ [ACCESS_MESSAGE]: { routes: workerRoutes() } }, [channel.port2])

  return () => {
    unsubscribe()
    port.onmessage = null
    port.close()
  }
}

// In a worker that reads dataset files: takes the page's routes and port
// (connectS3Access). Call it before the worker sets its own message handler,
// which then never sees them.
export function acceptS3Access(scope: EventTarget = globalThis): void {
  scope.addEventListener('message', (event) => {
    const message = event as MessageEvent<unknown>
    const data = message.data

    if (!isAccessMessage(data)) return

    message.stopImmediatePropagation()
    const port = message.ports[0]
    if (port === undefined) return

    pagePort?.close()
    pagePort = port
    takeRoutes(data[ACCESS_MESSAGE].routes)
    port.onmessage = (reply: MessageEvent<unknown>) => {
      takePageMessage(reply.data)
    }
  })
}

let pagePort: MessagePort | null = null
let nextSigningRequest = 0
const awaiting = new Map<
  number,
  { readonly resolve: (signed: Signed) => void; readonly reject: (error: Error) => void }
>()

interface WorkerRoutes {
  readonly routes: readonly S3Route[]
  // Ended roots and their labels (endedRoots).
  readonly ended: readonly (readonly [string, string])[]
}

function workerRoutes(): WorkerRoutes {
  return {
    routes: [...grants.values()].map((grant) => ({
      ...publicGrant(grant),
      listRoots: grant.listRoots,
    })),
    ended: [...endedRoots],
  }
}

function isAccessMessage(
  data: unknown,
): data is { readonly [ACCESS_MESSAGE]: { readonly routes: WorkerRoutes } } {
  return (
    typeof data === 'object' &&
    data !== null &&
    ACCESS_MESSAGE in data &&
    isWorkerRoutes((data as Record<string, { routes?: unknown }>)[ACCESS_MESSAGE]?.routes)
  )
}

function isWorkerRoutes(value: unknown): value is WorkerRoutes {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as Partial<WorkerRoutes>).routes) &&
    Array.isArray((value as Partial<WorkerRoutes>).ended)
  )
}

// The worker's grants become the page's routes; anything signed for a
// generation the page no longer has is forgotten.
function takeRoutes({ routes, ended }: WorkerRoutes): void {
  grants.clear()
  for (const route of routes) grants.set(route.generation, { ...route })
  endedRoots.clear()
  for (const [root, label] of ended) endedRoots.set(root, label)

  for (const key of [...signed.keys(), ...pending.keys()]) {
    if (!grants.has(key.slice(0, key.indexOf('\n')))) {
      signed.delete(key)
      pending.delete(key)
    }
  }

  notify()
}

function takePageMessage(data: unknown): void {
  if (typeof data !== 'object' || data === null) return

  if ('routes' in data && isWorkerRoutes(data.routes)) {
    takeRoutes(data.routes)
    return
  }

  const reply = data as SigningReply
  const waiting = awaiting.get(reply.id)
  if (waiting === undefined) return
  awaiting.delete(reply.id)

  if ('signed' in reply) {
    waiting.resolve(reply.signed)
  } else {
    waiting.reject(
      new S3AccessError(reply.error.message, {
        ...(reply.error.bucketLabel === undefined
          ? {}
          : { bucketLabel: reply.error.bucketLabel }),
        ...(reply.error.status === undefined ? {} : { status: reply.error.status }),
        needsCredentials: reply.error.needsCredentials,
      }),
    )
  }
}

// In a worker: has the page sign `url` with the grant the worker read it with.
function signOnPage(
  grant: Grant,
  method: 'GET' | 'HEAD',
  url: string,
  options: PresignOptions,
): Promise<Signed> {
  const port = pagePort

  if (port === null) {
    return Promise.reject(
      new S3AccessError(`This reader cannot sign reads of ${grant.label}.`, {
        bucketLabel: grant.label,
      }),
    )
  }

  nextSigningRequest += 1
  const request: SigningRequest = {
    id: nextSigningRequest,
    generation: grant.generation,
    method,
    url,
    renew: options.renew === true,
    atLeastMs: options.atLeastMs ?? 0,
  }

  return new Promise<Signed>((resolve, reject) => {
    awaiting.set(request.id, { resolve, reject })
    port.postMessage(request)
  })
}

// On the page: signs a worker's read if a grant of the generation it names
// reads it.
async function answerSigning(port: MessagePort, data: unknown): Promise<void> {
  if (!isSigningRequest(data)) return

  try {
    const access = s3AccessFor(data.url)

    if (access === undefined || access.grant.generation !== data.generation) {
      throw new S3AccessError(
        'The credentials this read was started with were replaced or disconnected.',
        access === undefined ? {} : { bucketLabel: access.grant.label },
      )
    }

    const result = await presignSigned(data.method, data.url, {
      renew: data.renew,
      atLeastMs: data.atLeastMs,
    })
    port.postMessage({ id: data.id, signed: result } satisfies SigningReply)
  } catch (cause) {
    const error =
      cause instanceof S3AccessError
        ? cause
        : new S3AccessError(cause instanceof Error ? cause.message : String(cause))
    port.postMessage({
      id: data.id,
      error: {
        message: error.message,
        ...(error.bucketLabel === undefined ? {} : { bucketLabel: error.bucketLabel }),
        ...(error.status === undefined ? {} : { status: error.status }),
        needsCredentials: error.needsCredentials,
      },
    } satisfies SigningReply)
  }
}

function isSigningRequest(data: unknown): data is SigningRequest {
  if (typeof data !== 'object' || data === null) return false
  const request = data as Partial<SigningRequest>
  return (
    typeof request.id === 'number' &&
    typeof request.generation === 'string' &&
    (request.method === 'GET' || request.method === 'HEAD') &&
    typeof request.url === 'string' &&
    typeof request.renew === 'boolean' &&
    typeof request.atLeastMs === 'number'
  )
}

interface Signed {
  readonly url: string
  readonly renewAt: number
  readonly expiresAt: number
}

const signed = new Map<string, Signed>()
const pending = new Map<string, Promise<Signed>>()

function forgetSigned(generation: string): void {
  for (const key of [...signed.keys(), ...pending.keys()]) {
    if (key.startsWith(`${generation}\n`)) {
      signed.delete(key)
      pending.delete(key)
    }
  }
}

function notify(): void {
  snapshot = [...grants.values()].map(publicGrant)
  for (const listener of listeners) listener()
}

function publicGrant(grant: Grant): S3AccessGrant {
  return {
    generation: grant.generation,
    bucket: grant.bucket,
    settings: grant.settings,
    region: grant.region,
    root: grant.root,
    label: grant.label,
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
  }
}

// The parameters of an object read and of the bucket's ListObjectsV2.
const OBJECT_PARAMETERS = new Set(['versionId'])
const LIST_PARAMETERS = new Set([
  'list-type',
  'prefix',
  'delimiter',
  'continuation-token',
  'start-after',
  'max-keys',
  'encoding-type',
  'fetch-owner',
])

function isObjectQuery(query: URLSearchParams): boolean {
  return [...query.keys()].every((key) => OBJECT_PARAMETERS.has(key))
}

function isListQuery(query: URLSearchParams): boolean {
  return (
    query.get('list-type') === '2' &&
    [...query.keys()].every((key) => LIST_PARAMETERS.has(key))
  )
}

function splitAddress(address: string): {
  readonly base: string
  readonly query: URLSearchParams
  readonly withoutFragment: string
} {
  const hash = address.indexOf('#')
  const withoutFragment = hash === -1 ? address : address.slice(0, hash)
  const question = withoutFragment.indexOf('?')

  return {
    base: question === -1 ? withoutFragment : withoutFragment.slice(0, question),
    query: new URLSearchParams(
      question === -1 ? '' : withoutFragment.slice(question + 1),
    ),
    withoutFragment,
  }
}

async function sign(
  grant: Grant,
  credentials: S3Credentials,
  method: string,
  url: string,
  now: number,
): Promise<Signed> {
  const credentialsEnd = grant.expiresAt

  if (credentialsEnd !== undefined && credentialsEnd <= now) {
    throw new S3AccessError(
      `The credentials for ${grant.label} have expired. Give new ones to keep reading.`,
      { bucketLabel: grant.label, needsCredentials: true },
    )
  }

  const lifetime = Math.min(
    urlLifetime,
    credentialsEnd === undefined ? urlLifetime : credentialsEnd - now,
  )
  const expiresIn = Math.max(1, Math.floor(lifetime / 1000))
  const parsed = new URL(url)
  const query: Record<string, string> = {}

  for (const [key, value] of parsed.searchParams) {
    query[key] = value
  }

  const [{ SignatureV4 }, { Sha256 }] = await Promise.all([
    import('@smithy/signature-v4'),
    import('@aws-crypto/sha256-js'),
  ])
  const signer = new SignatureV4({
    service: 's3',
    region: grant.region,
    sha256: Sha256,
    // The path is already encoded as S3 signs a key (s3Address.ts).
    uriEscapePath: false,
    applyChecksum: false,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      ...(credentials.sessionToken === undefined
        ? {}
        : { sessionToken: credentials.sessionToken }),
    },
  })
  // S3 signs a presigned read's payload as UNSIGNED-PAYLOAD; the header says
  // so, and is neither moved into the query nor signed.
  const payloadHeader = new Set(['x-amz-content-sha256'])
  const request = await signer.presign(
    {
      method,
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      ...(parsed.port === '' ? {} : { port: Number(parsed.port) }),
      path: parsed.pathname,
      query,
      headers: { host: parsed.host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
    },
    {
      signingDate: new Date(now),
      expiresIn,
      unhoistableHeaders: payloadHeader,
      unsignableHeaders: payloadHeader,
    },
  )
  const expiresAt = now + expiresIn * 1000

  return {
    url: `${parsed.origin}${parsed.pathname}?${canonicalQuery(request.query ?? {})}`,
    expiresAt,
    // A short-lived address is renewed after half its life.
    renewAt: Math.max(
      now,
      expiresAt - Math.min(S3_URL_RENEW_BEFORE_MS, (expiresIn * 1000) / 2),
    ),
  }
}

// The query as SigV4 orders and encodes it, so the address sent is the one
// signed.
function canonicalQuery(
  query: Readonly<Record<string, string | readonly string[] | null>>,
): string {
  const pairs: string[] = []

  for (const [key, value] of Object.entries(query)) {
    const values = Array.isArray(value) ? value : value === null ? [] : [value as string]
    for (const item of values) pairs.push(`${escapeUri(key)}=${escapeUri(item)}`)
  }

  return pairs.sort().join('&')
}

function escapeUri(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

// The time a presigned address was signed to end at, from its own query.
function signatureEnded(url: string, answeredAt: number): boolean {
  const query = new URL(url).searchParams
  const date = query.get('X-Amz-Date')
  const expires = Number(query.get('X-Amz-Expires'))
  if (date === null || !Number.isFinite(expires)) return false

  const signedAt = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(4, 6)) - 1,
    Number(date.slice(6, 8)),
    Number(date.slice(9, 11)),
    Number(date.slice(11, 13)),
    Number(date.slice(13, 15)),
  )
  return answeredAt >= signedAt + expires * 1000 - 1000
}

type Refusal =
  | 'none'
  | 'denied'
  | 'unknown'
  | 'expired-signature'
  | 'expired-credentials'
  | 'bad-credentials'
  | 'clock-skew'

// What a 400 or 403 says about the credentials, from the S3 error code when
// the host lets the page read it; 'unknown' when it does not (a HEAD, or no
// CORS on errors).
async function classifyRefusal(response: Response, method: string): Promise<Refusal> {
  if (response.status !== 403 && response.status !== 400) return 'none'
  if (method === 'HEAD') return 'unknown'

  let text: string

  try {
    text = await response.clone().text()
  } catch {
    return 'unknown'
  }

  const code = /<Code>([^<]*)<\/Code>/.exec(text)?.[1]
  const message = /<Message>([^<]*)<\/Message>/.exec(text)?.[1] ?? ''

  switch (code) {
    case undefined:
      return 'unknown'
    case 'AccessDenied':
      return /expired/i.test(message) ? 'expired-signature' : 'denied'
    case 'ExpiredToken':
    case 'TokenRefreshRequired':
      return 'expired-credentials'
    case 'InvalidAccessKeyId':
    case 'InvalidToken':
    case 'SignatureDoesNotMatch':
    case 'AuthorizationQueryParametersError':
      return 'bad-credentials'
    case 'RequestTimeTooSkewed':
      return 'clock-skew'
    default:
      return response.status === 403 ? 'denied' : 'none'
  }
}

function refusalError(refusal: Refusal, label: string, status: number): S3AccessError {
  switch (refusal) {
    case 'expired-credentials':
    case 'expired-signature':
      return new S3AccessError(
        `The credentials for ${label} have expired (HTTP ${status}). Give new ones to keep reading.`,
        { bucketLabel: label, status, needsCredentials: true },
      )
    case 'clock-skew':
      return new S3AccessError(
        `${label} refused a read signed with this computer's clock (HTTP ${status}). Set the clock right and try again.`,
        { bucketLabel: label, status },
      )
    default:
      return new S3AccessError(
        `${label} refused these credentials (HTTP ${status}): check the access key, secret, session token and region.`,
        { bucketLabel: label, status, needsCredentials: true },
      )
  }
}

// A signed read is not followed to another address: the signature would go
// with it. S3 redirects a read sent to the wrong region or endpoint.
function checkRedirect(response: Response, label: string): void {
  if (
    response.type === 'opaqueredirect' ||
    (response.status >= 300 && response.status < 400 && response.status !== 304)
  ) {
    throw new S3AccessError(
      `${label} answered with a redirect, which signed reads do not follow: check the bucket's region and endpoint.`,
      {
        bucketLabel: label,
        ...(response.status === 0 ? {} : { status: response.status }),
      },
    )
  }
}
