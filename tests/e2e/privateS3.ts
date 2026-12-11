import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { Sha256 } from '@aws-crypto/sha256-js'
import { SignatureV4 } from '@smithy/signature-v4'

// A private bucket on an S3-compatible store (MinIO, locally or in CI) for
// privateBucket.spec.ts: seeded with the store's own root credentials, which
// the browser never sees, and read by temporary identities whose session
// policies give each only what its case needs.
//
// E2E_S3_ENDPOINT (default http://127.0.0.1:9200), E2E_S3_ROOT_USER and
// E2E_S3_ROOT_PASSWORD name the store. Without the credentials, or with the
// store unreachable, the tests are skipped and say why, unless
// E2E_S3_REQUIRED=1 (CI) makes that a failure.

export interface PrivateS3Store {
  readonly endpoint: string
  readonly region: string
  readonly rootUser: string
  readonly rootPassword: string
}

export interface TemporaryCredentials {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly sessionToken: string
  readonly expiration: Date
}

export const PRIVATE_BUCKET = 'explorer-private-e2e'

// The store, or why the tests cannot run.
export async function privateS3Store(): Promise<PrivateS3Store | string> {
  const endpoint = process.env.E2E_S3_ENDPOINT ?? 'http://127.0.0.1:9200'
  const rootUser = process.env.E2E_S3_ROOT_USER
  const rootPassword = process.env.E2E_S3_ROOT_PASSWORD

  if (rootUser === undefined || rootPassword === undefined) {
    return 'E2E_S3_ROOT_USER and E2E_S3_ROOT_PASSWORD are not set.'
  }

  try {
    const response = await fetch(`${endpoint}/minio/health/live`, {
      signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) return `${endpoint} answered HTTP ${response.status}.`
  } catch (error) {
    return `${endpoint} is unreachable (${error instanceof Error ? error.message : String(error)}).`
  }

  return { endpoint, region: 'us-east-1', rootUser, rootPassword }
}

function signer(store: PrivateS3Store, service: 's3' | 'sts'): SignatureV4 {
  return new SignatureV4({
    service,
    region: store.region,
    sha256: Sha256,
    // Paths are encoded once, as S3 signs them (keyPath).
    uriEscapePath: false,
    credentials: { accessKeyId: store.rootUser, secretAccessKey: store.rootPassword },
  })
}

// A key's path as S3 signs it: each segment encoded once, RFC 3986 style.
function keyPath(key: string): string {
  return key
    .split('/')
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/')
}

// Sends a request signed with the root credentials.
async function rootRequest(
  store: PrivateS3Store,
  service: 's3' | 'sts',
  method: string,
  path: string,
  body?: Uint8Array | string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const url = new URL(path, store.endpoint)
  const signed = await signer(store, service).sign({
    method,
    protocol: url.protocol,
    hostname: url.hostname,
    ...(url.port === '' ? {} : { port: Number(url.port) }),
    path: url.pathname === '/' ? '/' : (path.split('?')[0] ?? path),
    query: Object.fromEntries(url.searchParams),
    headers: {
      host: url.host,
      // S3 takes an unsigned upload; STS signs its form body.
      ...(service === 's3' ? { 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body }),
  })

  return fetch(url, {
    method,
    headers: signed.headers,
    ...(body === undefined ? {} : { body }),
  })
}

// Creates the bucket, if need be, and uploads `files` to it by key.
export async function seedPrivateBucket(
  store: PrivateS3Store,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<void> {
  const created = await rootRequest(store, 's3', 'PUT', `/${PRIVATE_BUCKET}`)
  if (!created.ok && created.status !== 409) {
    throw new Error(`Creating ${PRIVATE_BUCKET}: HTTP ${created.status}`)
  }

  for (const [key, bytes] of files) {
    const path = `/${PRIVATE_BUCKET}/${keyPath(key)}`
    const response = await rootRequest(store, 's3', 'PUT', path, bytes, {
      'content-length': String(bytes.byteLength),
    })
    if (!response.ok) throw new Error(`Uploading ${key}: HTTP ${response.status}`)
  }
}

// Every file under `folder`, keyed by `prefix` and its path there.
export async function folderFiles(
  folder: string,
  prefix: string,
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>()

  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith('.py')) continue
    const path = join(entry.parentPath, entry.name)
    files.set(
      `${prefix}${relative(folder, path).split('\\').join('/')}`,
      await readFile(path),
    )
  }

  return files
}

export type BucketAccess = 'read-and-list' | 'read-only' | 'none'

// Temporary credentials (STS AssumeRole, as MinIO serves it to its own users)
// limited by a session policy: reading and listing the bucket, reading only,
// or reading another bucket.
export async function temporaryCredentials(
  store: PrivateS3Store,
  access: BucketAccess,
  durationSeconds = 900,
): Promise<TemporaryCredentials> {
  const bucket = access === 'none' ? `${PRIVATE_BUCKET}-other` : PRIVATE_BUCKET
  const statements: unknown[] = [
    {
      Effect: 'Allow',
      Action: ['s3:GetObject'],
      Resource: [`arn:aws:s3:::${bucket}/*`],
    },
    ...(access === 'read-and-list'
      ? [
          {
            Effect: 'Allow',
            Action: ['s3:ListBucket'],
            Resource: [`arn:aws:s3:::${bucket}`],
          },
        ]
      : []),
  ]
  const body = new URLSearchParams({
    Action: 'AssumeRole',
    Version: '2011-06-15',
    DurationSeconds: String(durationSeconds),
    Policy: JSON.stringify({ Version: '2012-10-17', Statement: statements }),
  }).toString()
  const response = await rootRequest(store, 'sts', 'POST', '/', body, {
    'content-type': 'application/x-www-form-urlencoded',
  })
  const text = await response.text()
  const field = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1]
  const accessKeyId = field('AccessKeyId')
  const secretAccessKey = field('SecretAccessKey')
  const sessionToken = field('SessionToken')
  const expiration = field('Expiration')

  if (
    !response.ok ||
    accessKeyId === undefined ||
    secretAccessKey === undefined ||
    sessionToken === undefined ||
    expiration === undefined
  ) {
    throw new Error(`AssumeRole: HTTP ${response.status}`)
  }

  return { accessKeyId, secretAccessKey, sessionToken, expiration: new Date(expiration) }
}
