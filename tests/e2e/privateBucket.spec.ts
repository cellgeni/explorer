import { readFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { expectLogEntry, openControls } from './controls'
import { routeLocalExamplesIndex } from './examples'
import {
  PRIVATE_BUCKET,
  folderFiles,
  privateS3Store,
  seedPrivateBucket,
  temporaryCredentials,
  type BucketAccess,
  type PrivateS3Store,
  type TemporaryCredentials,
} from './privateS3'

// Private S3 buckets (plan 37, M2) against a real S3-compatible store on
// another origin (privateS3.ts): reads are presigned in the tab, the
// credentials go nowhere else, and a new tab has none. Skipped, saying why,
// without a store. Nothing of credential entry is kept: no trace, screenshot
// or video.
test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const LOAD_TIMEOUT_MS = 60_000
const XENIUM = `s3://${PRIVATE_BUCKET}/study/xenium`
const H5AD = `s3://${PRIVATE_BUCKET}/study/cells.h5ad`
const COLLECTION = `s3://${PRIVATE_BUCKET}/study/collection.json`

let store: PrivateS3Store

test.beforeAll(async () => {
  const found = await privateS3Store()

  // CI starts a store for these tests, so there a missing one is a failure.
  if (typeof found === 'string' && process.env.E2E_S3_REQUIRED === '1') {
    throw new Error(`No private S3 store: ${found}`)
  }

  test.skip(typeof found === 'string', `No private S3 store: ${String(found)}`)
  store = found as PrivateS3Store

  const files = new Map([
    ...(await folderFiles('tests/e2e/fixtures/private-s3/xenium', 'study/xenium/')),
    ...(await folderFiles(
      'src/test/fixtures/anndata-zarr/tiny.zarr',
      'study/zarr/tiny.zarr/',
    )),
  ])
  files.set(
    'study/cells.h5ad',
    await readFile('tests/e2e/fixtures/private-s3/cells.h5ad'),
  )
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
  files.set(
    'study/zarr/explorer.json',
    json({
      version: 1,
      platform: 'h5ad',
      name: 'Private AnnData',
      files: { h5ad: 'tiny.zarr' },
    }),
  )
  files.set(
    'study/collection.json',
    json({
      version: 1,
      name: 'Private study',
      datasets: [
        { dataset: 'xenium', name: 'Xenium run' },
        { dataset: 'zarr', name: 'AnnData Zarr' },
      ],
    }),
  )
  await seedPrivateBucket(store, files)
})

test.beforeEach(async ({ page }) => {
  await routeLocalExamplesIndex(page)
})

interface StoreRequest {
  readonly method: string
  readonly url: string
  readonly range: string | undefined
  readonly authorization: boolean
}

// Every request to the store from the context's pages and workers.
function recordStoreRequests(context: BrowserContext): StoreRequest[] {
  const requests: StoreRequest[] = []
  const origin = new URL(store.endpoint).origin

  context.on('request', (request) => {
    if (new URL(request.url()).origin !== origin) return
    const headers = request.headers()
    requests.push({
      method: request.method(),
      url: request.url(),
      range: headers.range,
      authorization: headers.authorization !== undefined,
    })
  })

  return requests
}

function linkTo(address: string): string {
  return `/#${new URLSearchParams({ dataset: address, s3Endpoint: store.endpoint }).toString()}`
}

const bucketLabel = () =>
  `s3://${PRIVATE_BUCKET} on ${new URL(store.endpoint).host} (us-east-1)`

async function giveCredentials(page: Page, credentials: TemporaryCredentials) {
  const form = await openControls(page, 'open-dataset')
  const s3 = form.getByRole('group', { name: 'S3 endpoint' })
  if (!(await s3.getByLabel('Access key ID').isVisible())) {
    await s3.getByText('Credentials for a private bucket').click()
  }
  await s3.getByLabel('Access key ID').fill(credentials.accessKeyId)
  await s3.getByLabel('Secret access key').fill(credentials.secretAccessKey)
  await s3.getByLabel('Session token (optional)').fill(credentials.sessionToken)
  await s3.getByRole('button', { name: `Use for ${bucketLabel()}` }).click()
  await expect(s3.getByRole('list', { name: 'Buckets with credentials' })).toContainText(
    bucketLabel(),
  )
  // Applied, the secret fields are emptied.
  await expect(s3.getByLabel('Secret access key')).toHaveValue('')
  return form
}

async function loadFromForm(page: Page, address: string) {
  const form = await openControls(page, 'open-dataset')
  await form.getByLabel('Dataset or image URL').fill(address)
  await form.getByRole('button', { name: 'Load Dataset' }).click()
}

// What the tab keeps where a credential could leak: its address, storage,
// IndexedDB keys and the page's text.
async function tabState(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const keys: string[] = []
    for (const info of await indexedDB.databases()) {
      if (info.name === undefined) continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(info.name as string)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('open'))
      })
      for (const name of db.objectStoreNames) {
        const all = await new Promise<IDBValidKey[]>((resolve, reject) => {
          const request = db.transaction(name).objectStore(name).getAllKeys()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error ?? new Error('keys'))
        })
        keys.push(...all.map((key) => `${info.name ?? ''}/${name}/${String(key)}`))
      }
      db.close()
    }
    return JSON.stringify({
      url: location.href,
      local: { ...localStorage },
      session: { ...sessionStorage },
      keys,
      text: document.body.innerText,
    })
  })
}

function expectNoCredentials(text: string, credentials: TemporaryCredentials) {
  expect(text).not.toContain(credentials.secretAccessKey)
  expect(text).not.toContain(credentials.sessionToken)
  expect(text).not.toContain(credentials.accessKeyId)
  expect(text).not.toMatch(/X-Amz-(Signature|Credential|Security-Token)/i)
}

test('reads a private bucket with credentials kept in the tab @private-s3', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(240_000)
  const credentials = await temporaryCredentials(store, 'read-and-list')
  const requests = recordStoreRequests(context)
  const consoleText: string[] = []
  page.on('console', (message) => consoleText.push(message.text()))

  // Without credentials the bucket refuses the read.
  await page.goto(linkTo(XENIUM))
  await expect(page.getByRole('alert').first()).toContainText(/403|denied|refused/i, {
    timeout: LOAD_TIMEOUT_MS,
  })
  expect(requests.length).toBeGreaterThan(0)
  expect(requests.every((request) => !request.url.includes('X-Amz-'))).toBe(true)

  // With them: a Xenium run's cells through DuckDB and its image's tiles.
  requests.length = 0
  await giveCredentials(page, credentials)
  await loadFromForm(page, XENIUM)
  await expectLogEntry(page, /Dataset ready: 12 cells/, { timeout: LOAD_TIMEOUT_MS })
  await expectLogEntry(page, /Morphology image ready/, { timeout: LOAD_TIMEOUT_MS })
  const path = (request: StoreRequest) => new URL(request.url).pathname
  // DuckDB's HEAD went as a GET of the first byte.
  expect(
    requests.some(
      (request) =>
        path(request).endsWith('/cells.parquet') &&
        request.method === 'GET' &&
        request.range === 'bytes=0-0',
    ),
  ).toBe(true)
  expect(requests.some((request) => path(request).endsWith('/morphology.ome.tif'))).toBe(
    true,
  )

  // An H5AD's genes, read by range past its first 1 MiB in h5wasm's worker.
  await loadFromForm(page, H5AD)
  await expectLogEntry(page, /H5AD ready: 12 cells, 3 genes/, {
    timeout: LOAD_TIMEOUT_MS,
  })
  const genes = await openControls(page, 'genes')
  await genes.getByRole('button', { name: 'ALPHA', exact: true }).click()
  await expect(genes.locator('.analysis-status')).toContainText(
    '9 of 12 cells have ALPHA',
    { timeout: LOAD_TIMEOUT_MS },
  )
  expect(
    requests.filter((request) => path(request).endsWith('/cells.h5ad')).length,
  ).toBeGreaterThan(1)

  // Each read signed in its query, with no Authorization header, and only
  // GET and HEAD.
  expect(requests.every((request) => !request.authorization)).toBe(true)
  expect(requests.every((request) => request.url.includes('X-Amz-Signature='))).toBe(true)
  expect(
    requests.every((request) => request.method === 'GET' || request.method === 'HEAD'),
  ).toBe(true)

  // A collection, its dataset's manifest and the Zarr store it names.
  await loadFromForm(page, COLLECTION)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(
    bar.getByRole('button', { name: 'AnnData Zarr', exact: true }),
  ).toBeVisible({
    timeout: LOAD_TIMEOUT_MS,
  })
  await bar.getByRole('button', { name: 'AnnData Zarr', exact: true }).click()
  await expectLogEntry(page, /H5AD ready: 6 cells/, { timeout: LOAD_TIMEOUT_MS })
  expect(
    requests.some((request) => path(request).includes('/study/zarr/tiny.zarr/')),
  ).toBe(true)
  expect(requests.every((request) => request.url.includes('X-Amz-Signature='))).toBe(true)

  // Nothing of the credentials or a signed address in the link, storage,
  // IndexedDB, the page or the console; no private range cached.
  const state = await tabState(page)
  expectNoCredentials(state, credentials)
  expect(JSON.parse(state).keys.join('\n')).not.toContain(PRIVATE_BUCKET)
  expectNoCredentials(consoleText.join('\n'), credentials)

  // The copied link opens in a new context without them.
  const link = page.url()
  const fresh = await browser.newContext()
  try {
    const freshRequests = recordStoreRequests(fresh)
    const other = await fresh.newPage()
    await routeLocalExamplesIndex(other)
    await other.goto(link)
    await expect(other.getByRole('alert').first()).toContainText(/403|denied|refused/i, {
      timeout: LOAD_TIMEOUT_MS,
    })
    expect(freshRequests.every((request) => !request.url.includes('X-Amz-'))).toBe(true)
  } finally {
    await fresh.close()
  }

  // Disconnected, the dataset closes and nothing more is read.
  const form = await openControls(page, 'open-dataset')
  requests.length = 0
  await form
    .getByRole('list', { name: 'Buckets with credentials' })
    .getByRole('button', { name: 'Disconnect' })
    .click()
  await expect(page.getByText('Private bucket needs credentials').first()).toBeVisible({
    timeout: LOAD_TIMEOUT_MS,
  })
  expect(requests).toEqual([])
})

const accessCases: readonly { readonly access: BucketAccess; readonly ready: boolean }[] =
  [
    { access: 'read-only', ready: true },
    { access: 'none', ready: false },
  ]

for (const { access, ready } of accessCases) {
  test(`opens the run with ${access} credentials${ready ? '' : ', or says it cannot'} @private-s3`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000)
    const credentials = await temporaryCredentials(store, access)
    const requests = recordStoreRequests(context)

    await page.goto('/')
    await openControls(page, 'open-dataset')
    await page.getByLabel('Dataset or image URL').fill(XENIUM)
    await page
      .getByRole('group', { name: 'S3 endpoint' })
      .getByLabel('Endpoint')
      .fill(store.endpoint)
    await giveCredentials(page, credentials)
    await loadFromForm(page, XENIUM)

    if (ready) {
      // Without ListBucket a missing file is a 403, taken for missing.
      await expectLogEntry(page, /Dataset ready: 12 cells/, { timeout: LOAD_TIMEOUT_MS })
    } else {
      await expect(page.getByRole('alert').first()).toContainText(/403|denied|refused/i, {
        timeout: LOAD_TIMEOUT_MS,
      })
    }

    expect(requests.length).toBeGreaterThan(0)
    expect(requests.every((request) => request.url.includes('X-Amz-Signature='))).toBe(
      true,
    )
    expectNoCredentials(await tabState(page), credentials)
  })
}

test('says a wrong secret was refused, and closes nothing when the credentials are replaced after a failed load @private-s3', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const credentials = await temporaryCredentials(store, 'read-and-list')

  await page.goto('/')
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(XENIUM)
  await page
    .getByRole('group', { name: 'S3 endpoint' })
    .getByLabel('Endpoint')
    .fill(store.endpoint)

  // Without credentials, the error points to the credentials form (ISS-041).
  await loadFromForm(page, XENIUM)
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await expect(start.getByRole('alert')).toContainText(
    'If the bucket is private, give its credentials under Credentials for a private bucket',
    { timeout: LOAD_TIMEOUT_MS },
  )

  // A wrong secret: the bucket refused these credentials, not a CORS block.
  await giveCredentials(page, {
    ...credentials,
    secretAccessKey: `${credentials.secretAccessKey}-wrong`,
  })
  await loadFromForm(page, XENIUM)
  await expect(start.getByRole('alert')).toContainText('refused these credentials', {
    timeout: LOAD_TIMEOUT_MS,
  })
  await expect(start.getByRole('alert')).not.toContainText('CORS')

  // The right ones replace them: no dataset was open, so nothing says one
  // was closed (ISS-052), and the load then opens it.
  await giveCredentials(page, credentials)
  await expect(page.getByText('so its dataset was closed')).toHaveCount(0)
  await loadFromForm(page, XENIUM)
  await expectLogEntry(page, /Dataset ready: 12 cells/, { timeout: LOAD_TIMEOUT_MS })
  await expect(page.getByText('so its dataset was closed')).toHaveCount(0)
})
