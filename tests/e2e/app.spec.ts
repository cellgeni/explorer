import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import {
  collectAxeFindings,
  expectAxeFindingsMatchBaseline,
  type AxeFindings,
} from './axe'
import { expectLogEntry, openControls, panelMenuButton } from './controls'
import { failExamplesIndex, routeLocalExamplesIndex } from './examples'
import { LEGACY_RUN, cosmxRunFiles } from '../../src/test/cosmxFixtures'
import { zipArchive } from '../../src/test/zipFixtures'

const XENIUM_DEMO_URL =
  'https://mp33.cog.sanger.ac.uk/public/xenium/output-XETG00155__0033412__Sob23-BRA-0-FFPE-2-s30__20240829__110328'
const VISIUM_HD_REFERENCE_URL =
  'https://mp33.cog.sanger.ac.uk/public/visiumhd/spaceranger401_count_50314_48d90238006ebffe73177a68c2b4f48f'
const H5AD_PBMC3K_REFERENCE_URL = 'https://mp33.cog.sanger.ac.uk/public/h5ad/pbmc3k.h5ad'
// CELLxGENE Census copy of GEO GSM6592057 (Visium v1, scanpy layout with
// uns/spatial). Census releases are pinned by date.
const VISIUM_CENSUS_H5AD_URL =
  'https://cellxgene-census-public-us-west-2.s3.us-west-2.amazonaws.com/cell-census/2025-11-08/h5ads/60d5175f-f477-48b2-8396-ad76be2c3310.h5ad'
// STHELAR bone marrow (BioImage Archive S-BIAD2146): a zipped Zarr v2
// SpatialData store whose `he` image is placed with x and y swapped and
// flipped, and whose `nucleus_boundaries` shapes sit beside `cell_boundaries`.
const STHELAR_BONE_MARROW_URL =
  'https://ftp.ebi.ac.uk/biostudies/fire/S-BIAD/146/S-BIAD2146/Files/STHELAR/sdata_slides/sdata_bone_marrow_s0.zarr.zip'
// About 30 s locally: the table, the 19 MB compressed cell shapes, then the
// 19 MB nucleus shapes when nuclei are first shown.
const STHELAR_LOAD_TIMEOUT_MS = 300_000
// Bone marrow at four screen pixels per micrometre: about 1,900 cells and
// nuclei in view at 1280 × 720.
const STHELAR_TISSUE_VIEW = '5218,-1861,0,2'
// 1 x 1 white PNG.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC'
const ATERA_REFERENCE_URL =
  'https://mp33.cog.sanger.ac.uk/public/test/50170325_WSI_KID_04_region1/50170325_WSI_KID_04_region1'
const ATERA_LOAD_TIMEOUT_MS = 120_000
const XENIUM_LOAD_TIMEOUT_MS = 120_000
const XENIUM_TRANSCRIPT_TIMEOUT_MS = 120_000
const XENIUM_ROI_TIMEOUT_MS = 120_000
// A cold nucleus query reads about 15 MB of nucleus_boundaries.parquet.
const XENIUM_BOUNDARY_TIMEOUT_MS = 120_000
// Brain tissue in the Xenium demo at zoom 2.5: about 600 cells in view at
// 1280 × 720, and about 4,300 nuclei in the padded boundary request.
const XENIUM_TISSUE_VIEW = '1303,-1920,0,2.5'
const VISIUM_HD_LOAD_TIMEOUT_MS = 90_000
const VISIUM_HD_BIN_PROFILE_TIMEOUT_MS = 120_000
// The cell assignment reads the footer of barcode_mappings.parquet (704 KB)
// and the few row groups that can hold the bin, about 300 KB for 16 µm.
const VISIUM_HD_BIN_ASSIGNMENT_TIMEOUT_MS = 60_000
// The first boundary request reads the whole cell (68 MB) and nucleus (44 MB)
// segmentation GeoJSON into an index; later viewports select from it.
const VISIUM_HD_BOUNDARY_TIMEOUT_MS = 180_000
// 3.4 million 2 µm bins from the 2 µm matrix barcodes: about 15 s and 2 GB
// of JS heap locally.
const VISIUM_HD_TWO_MICROMETER_TIMEOUT_MS = 300_000
// The right-hand tissue section of the Visium HD reference at one screen
// pixel per micrometre: about 2,400 16 µm bins in view, under the 100,000-bin
// boundary limit, with a bin at the centre.
const VISIUM_HD_TISSUE_VIEW = '5647,-4817.5,0,0'
const H5AD_LOAD_TIMEOUT_MS = 60_000
const H5AD_HOSTED_LOAD_TIMEOUT_MS = 120_000
const HOSTED_FIXTURE_PREFLIGHT_TIMEOUT_MS = 10_000

// The start screen's example gallery is served from this checkout.
test.beforeEach(async ({ page }) => {
  await routeLocalExamplesIndex(page)
})

async function loadDefaultXeniumDataset(page: Page) {
  await page.goto('/')

  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(XENIUM_DEMO_URL)
  await openControls(page, 'open-dataset')
  await expect(page.getByRole('checkbox', { name: 'Morphology image' })).toBeChecked()

  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /Dataset ready: [1-9][0-9,]* cells/, {
    timeout: XENIUM_LOAD_TIMEOUT_MS,
  })
  await expect(
    page.getByRole('img', { name: 'Spatial viewer canvas area' }),
  ).toBeVisible()
}

async function loadVisiumHdReferenceDataset(page: Page) {
  await page.goto('/')

  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(VISIUM_HD_REFERENCE_URL)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  const visiumPanel = page.getByRole('region', { name: 'Visium HD dataset' })
  await expect(visiumPanel).toBeVisible({ timeout: VISIUM_HD_LOAD_TIMEOUT_MS })
  await expect(visiumPanel).toContainText('Visium HD')
  await expect(visiumPanel).toContainText('54,504 at 16 µm')
  await expect(
    page.getByRole('img', { name: 'Spatial viewer canvas area' }),
  ).toBeVisible()

  return visiumPanel
}

async function expectVisiumHdBoundaryLayersOffByDefault(page: Page) {
  const layersPanel = await openControls(page, 'cell-appearance')
  await expect(layersPanel.getByLabel('Cell boundaries')).toBeEnabled()
  await expect(layersPanel.getByLabel('Cell boundaries')).not.toBeChecked()
  await expect(layersPanel.getByLabel('Nucleus boundaries')).toBeEnabled()
  await expect(layersPanel.getByLabel('Nucleus boundaries')).not.toBeChecked()
}

// Opens the Visium HD reference run from a link at VISIUM_HD_TISSUE_VIEW, with
// 16 µm bins (the link does not keep the bin size).
async function openVisiumHdReferenceTissueLink(page: Page) {
  await page.goto(
    `/#xv=2&dataset=${encodeURIComponent(VISIUM_HD_REFERENCE_URL)}&view=${encodeURIComponent(VISIUM_HD_TISSUE_VIEW)}`,
  )

  const visiumPanel = page.getByRole('region', { name: 'Visium HD dataset' })
  await expect(visiumPanel).toContainText('54,504 at 16 µm', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })
  await expect(
    page.getByRole('img', { name: 'Spatial viewer canvas area' }),
  ).toBeVisible()

  return visiumPanel
}

// Enter opens the bin under the viewer's crosshair (15.5-D).
async function selectVisiumHdBinAtCentre(page: Page) {
  await page.getByRole('img', { name: 'Spatial viewer canvas area' }).focus()
  await page.keyboard.press('Enter')

  const binCard = page.getByRole('region', { name: 'Bin', exact: true })
  await expect(binCard).toContainText('Selected bin', { timeout: 30_000 })

  return binCard
}

// The barcode, size, tissue flag, array position and image position the Bin
// card lists for a Space Ranger bin barcode such as s_016um_00209_00095-1.
async function expectVisiumHdBinDetails(binCard: Locator, barcode: string) {
  const match = /^s_0*(\d+)um_(\d{5})_(\d{5})-1$/.exec(barcode)
  expect(match).not.toBeNull()

  const [, binSize = '', row = '', col = ''] = match ?? []
  await expect(binCard).toContainText(`Barcode${barcode}`)
  await expect(binCard).toContainText(`Bin Size${binSize} µm`)
  await expect(binCard).toContainText('TissueIn tissue')
  await expect(binCard).toContainText(
    `Arrayrow ${Number(row).toLocaleString('en-US')}, col ${Number(col).toLocaleString('en-US')}`,
  )
  await expect(binCard).toContainText(/Image Pxrow [0-9][0-9,.]*, col [0-9][0-9,.]*/)
}

// The Bin card loads the bin's whole expression profile on its own.
async function expectVisiumHdBinProfile(binCard: Locator) {
  await expect(binCard).toContainText(/Bin GEX profile[1-9][0-9,]* counts/, {
    timeout: VISIUM_HD_BIN_PROFILE_TIMEOUT_MS,
  })

  const topGenes = binCard.getByRole('list', { name: 'Top selected bin genes' })
  await expect(topGenes.getByRole('listitem').first()).toContainText(
    /^[A-Za-z0-9.-]+[1-9][0-9,]*[0-9.]+% total$/,
  )
}

async function routeTinyH5adFixture(
  page: Page,
  path = '/h5ad-smoke.h5ad',
  options: TinyH5adOptions = {},
) {
  await routeH5adBytes(page, path, await createTinyH5adFixture(options))
}

async function routeH5adBytes(page: Page, path: string, bytes: Uint8Array) {
  await page.route(`**${path}`, async (route) => {
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(bytes.byteLength),
      'Content-Type': 'application/octet-stream',
    }

    if (route.request().method() === 'HEAD') {
      await route.fulfill({ status: 200, headers })
      return
    }

    await route.fulfill({
      status: 200,
      headers,
      body: Buffer.from(bytes),
    })
  })
}

// Space Ranger `outs/` with 36 spots on the Visium lattice at 0.5 µm per
// pixel, and any `extraFiles` (a manifest). Other paths answer 404, so
// detection falls through to Visium.
async function routeVisiumSpaceRangerFixture(
  page: Page,
  folder = '/visium-smoke',
  extraFiles: Readonly<Record<string, { body: Buffer; type: string }>> = {},
) {
  const spots = Array.from({ length: 6 }, (_row, row) =>
    Array.from({ length: 6 }, (_col, index) => {
      const col = (row % 2) + index * 2
      return {
        barcode: `SPOT${row}${index}-1`,
        row,
        col,
        x: 400 + col * 100,
        y: 300 + row * 100 * Math.sqrt(3),
      }
    }),
  ).flat()
  const files: Record<string, { body: Buffer; type: string }> = {
    'spatial/tissue_positions.csv': {
      type: 'text/csv',
      body: Buffer.from(
        [
          'barcode,in_tissue,array_row,array_col,pxl_row_in_fullres,pxl_col_in_fullres',
          ...spots.map(
            (spot) => `${spot.barcode},1,${spot.row},${spot.col},${spot.y},${spot.x}`,
          ),
        ].join('\n'),
      ),
    },
    'spatial/scalefactors_json.json': {
      type: 'application/json',
      body: Buffer.from(
        JSON.stringify({
          spot_diameter_fullres: 130,
          tissue_hires_scalef: 0.001,
          tissue_lowres_scalef: 0.0005,
        }),
      ),
    },
    'spatial/tissue_hires_image.png': {
      type: 'image/png',
      body: Buffer.from(TINY_PNG_BASE64, 'base64'),
    },
    'filtered_feature_bc_matrix.h5': {
      type: 'application/octet-stream',
      body: Buffer.from(
        await createTinySpaceRangerMatrix(spots.map((spot) => spot.barcode)),
      ),
    },
    ...extraFiles,
  }

  await page.route(`**${folder}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(folder.length + 1)
    const file = files[path]

    if (file === undefined) {
      await route.fulfill({ status: 404 })
      return
    }

    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Content-Length': String(file.body.byteLength),
      'Content-Type': file.type,
    }
    await route.fulfill(
      route.request().method() === 'HEAD'
        ? { status: 200, headers }
        : { status: 200, headers, body: file.body },
    )
  })
}

// Gad1 is expressed in every other spot.
async function createTinySpaceRangerMatrix(
  barcodes: readonly string[],
): Promise<Uint8Array> {
  const h5wasm = (await import('h5wasm')).default
  const { FS } = await h5wasm.ready
  const fileName = `/playwright-${randomUUID()}.h5`
  const indices: bigint[] = []
  const data: number[] = []
  const indptr: bigint[] = [0n]

  barcodes.forEach((_barcode, index) => {
    indices.push(0n)
    data.push(index + 1)

    if (index % 2 === 0) {
      indices.push(1n)
      data.push(3)
    }

    indptr.push(BigInt(indices.length))
  })

  const file = new h5wasm.File(fileName, 'w')
  file.create_attribute('library_ids', ['smoke-library'])
  const matrix = file.create_group('matrix')
  const features = matrix.create_group('features')
  matrix.create_dataset({ name: 'barcodes', data: [...barcodes] })
  features.create_dataset({ name: 'name', data: ['Actb', 'Gad1', 'Gapdh'] })
  features.create_dataset({ name: 'id', data: ['G1', 'G2', 'G3'] })
  features.create_dataset({
    name: 'feature_type',
    data: ['Gene Expression', 'Gene Expression', 'Gene Expression'],
  })
  matrix.create_dataset({ name: 'data', data: new Int32Array(data) })
  matrix.create_dataset({ name: 'indices', data: new BigInt64Array(indices) })
  matrix.create_dataset({ name: 'indptr', data: new BigInt64Array(indptr) })
  file.close()

  const bytes = FS.readFile(fileName)
  FS.unlink(fileName)
  return bytes
}

async function hostedFixtureAvailable(page: Page, url: string): Promise<boolean> {
  return page.evaluate(
    async ({ targetUrl, timeoutMs }) => {
      const controller = new AbortController()
      const timeout = window.setTimeout(() => {
        controller.abort()
      }, timeoutMs)

      try {
        const response = await fetch(targetUrl, {
          method: 'HEAD',
          signal: controller.signal,
        })

        return response.ok
      } catch {
        return false
      } finally {
        window.clearTimeout(timeout)
      }
    },
    { targetUrl: url, timeoutMs: HOSTED_FIXTURE_PREFLIGHT_TIMEOUT_MS },
  )
}

interface TinyH5adOptions {
  // Places the cells in space (`obsm/spatial`, in µm) rather than by their
  // UMAP, for neighbourhoods (plan 33).
  readonly spatial?: readonly (readonly [number, number])[]
}

async function createTinyH5adFixture({
  spatial,
}: TinyH5adOptions = {}): Promise<Uint8Array> {
  const h5wasm = (await import('h5wasm')).default
  const { FS } = await h5wasm.ready
  const fileName = `/playwright-${randomUUID()}.h5ad`

  const file = new h5wasm.File(fileName, 'w')
  const obs = file.create_group('obs')
  obs.create_attribute('_index', 'cell_id')
  obs.create_attribute('column-order', ['cluster', 'n_genes', 'score'])
  obs.create_dataset({
    name: 'cell_id',
    data: ['cell-a', 'cell-b', 'cell-c', 'cell-d'],
  })
  obs.create_dataset({ name: 'n_genes', data: new Int32Array([120, 340, 560, 780]) })
  obs.create_dataset({
    name: 'score',
    data: new Float32Array([0.1, 0.5, 0.9, 0.2]),
  })
  obs.create_dataset({ name: 'cluster', data: new Int8Array([0, 1, 0, 1]) })
  const categories = obs.create_group('__categories')
  categories.create_dataset({ name: 'cluster', data: ['A', 'B'] })

  const varGroup = file.create_group('var')
  varGroup.create_attribute('_index', 'gene_ids')
  varGroup.create_dataset({ name: 'gene_ids', data: ['Actb', 'Gad1', 'Gapdh'] })

  const obsm = file.create_group('obsm')
  obsm.create_dataset({
    name: 'X_umap',
    data: new Float32Array([0, 0, 10, 0, 0, 10, 10, 10]),
    shape: [4, 2],
  })
  obsm.create_dataset({
    name: 'X_pca',
    data: new Float32Array([1, 0, 9, 0, 1, 8, -1, 0, 7, 0, -1, 6]),
    shape: [4, 3],
  })
  if (spatial !== undefined) {
    obsm.create_dataset({
      name: 'spatial',
      data: new Float64Array(spatial.flat()),
      shape: [spatial.length, 2],
    })
  }

  file.create_dataset({
    name: 'X',
    data: new Float32Array([1, 0, 5, 2, 3, 0, 0, 4, 6, 7, 0, 8]),
    shape: [4, 3],
  })
  file.close()

  const bytes = FS.readFile(fileName)
  FS.unlink(fileName)

  return bytes
}

test('shows the scaffolded viewer shell @smoke @cross-browser', async ({ page }) => {
  await page.goto('/')

  await expect(page.getByRole('toolbar', { name: 'Tools' })).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Layers' })).toBeVisible()
  const start = await openControls(page, 'open-dataset')
  await expect(start).toHaveAccessibleName('Open a dataset')
  await expect(start.getByLabel('Dataset or image URL')).toHaveValue('')
  await expect(start.getByRole('button', { name: 'Load Dataset' })).toBeVisible()
})

test('lists the examples on the start screen, and opens one in place @smoke', async ({
  page,
}) => {
  const { examples } = JSON.parse(
    await readFile(new URL('../../examples/index.json', import.meta.url), 'utf8'),
  ) as {
    readonly examples: readonly { readonly name: string; readonly manifestUrl: string }[]
  }
  const first = examples[0]
  if (first === undefined) throw new Error('examples/index.json lists no examples')
  await routeTinyH5adFixture(page)
  await page.goto('/')
  // The first example's manifest is answered here and opens the tiny H5AD
  // fixture, so nothing leaves the machine.
  const fixtureUrl = new URL('/h5ad-smoke.h5ad', page.url()).href
  await page.route(first.manifestUrl, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({
        version: 1,
        platform: 'h5ad',
        name: first.name,
        files: { h5ad: fixtureUrl },
      }),
    }),
  )

  const gallery = page
    .getByRole('region', { name: 'Open a dataset' })
    .getByRole('list', { name: 'Examples' })
  await expect(gallery.getByRole('listitem')).toHaveCount(examples.length)
  const link = gallery.getByRole('link', { name: first.name })
  await expect(link).toHaveAttribute(
    'href',
    `/?dataset=${encodeURIComponent(first.manifestUrl)}`,
  )

  // A plain click opens it in place, without reloading the page.
  await page.evaluate(() => {
    document.documentElement.dataset.startScreenTest = 'same page'
  })
  await link.click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page.locator('html')).toHaveAttribute(
    'data-start-screen-test',
    'same page',
  )
  await expect(page.getByRole('region', { name: 'Open a dataset' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Close Dataset info' }).click()
  const menu = await openControls(page, 'open-dataset')
  await expect(
    menu.getByRole('list', { name: 'Recent datasets' }).getByRole('link', {
      name: first.name,
    }),
  ).toBeVisible()
})

test('offers the demo when the examples cannot be loaded @smoke @cross-browser', async ({
  page,
}) => {
  await failExamplesIndex(page)
  await page.goto('/')

  const start = page.getByRole('region', { name: 'Open a dataset' })
  await expect(start).toContainText("Examples couldn't be loaded from GitHub.")
  await expect(start.getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(
    start
      .getByRole('list', { name: 'Demo dataset' })
      .getByRole('link', { name: 'Human brain (Xenium 5K demo)' }),
  ).toHaveAttribute('href', `/?dataset=${encodeURIComponent(XENIUM_DEMO_URL)}`)
})

// HDF5 plugin filters (plan 21): the H5 file worker fetches h5wasm-plugins'
// plugins from the build's assets, and they decode values h5wasm alone reads
// as zeros. Each dataset holds 0 to 99 (make_plugin_filters.py).
test('shows the values of HDF5 datasets compressed with plugin filters @smoke', async ({
  page,
}) => {
  await routeRangeFiles(page, '/h5-plugins', {
    'plugin-filters.h5': await readFile('src/test/fixtures/h5/plugin-filters.h5'),
  })
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await start
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5-plugins/plugin-filters.h5', page.url()).href)
  await start.getByRole('button', { name: 'Browse File' }).click()
  const drawer = page.getByRole('dialog', { name: 'HDF5 file' })

  for (const name of ['lzf', 'blosc_lz4', 'bitshuffle_lz4', 'zstd']) {
    await drawer.getByTitle(`Show details of ${name}`).click()
    const details = drawer.getByRole('region', { name })
    await expect(details.getByText('All 100 values.')).toBeVisible()
    await expect(
      details.getByRole('table', { name: 'Values' }).getByRole('cell', { name: '99' }),
    ).toBeVisible()
  }
})

// Beside the address form where the canvas has room for both, else under it.
test('keeps the start screen address form clear of the Store structure drawer @smoke @cross-browser', async ({
  page,
}) => {
  await page.route('**/store-structure-smoke/**', (route) =>
    route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }),
  )
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await start
    .getByLabel('Dataset or image URL')
    .fill(new URL('/store-structure-smoke/sample.zarr', page.url()).href)
  await start.getByRole('button', { name: 'Browse Store' }).click()
  const drawer = page.getByRole('dialog', { name: 'Store structure' })
  await expect(drawer).toBeVisible()

  for (const [width, beside] of [
    [1280, true],
    [900, false],
    [700, true],
    [390, false],
  ] as const) {
    await page.setViewportSize({ width, height: 800 })
    // Retried while the shell switches to or from its narrow layout.
    await expect(async () => {
      // The form's field and buttons take the presses at their centres; a
      // file picker's label takes them for its visually hidden input.
      const covered = await start.evaluate((screen) =>
        [
          ...screen.querySelectorAll<HTMLElement>(
            '.dataset-form input:not([type="file"]), .dataset-form button, .dataset-form .secondary-file-action',
          ),
        ]
          .filter((control) => control.offsetParent !== null)
          .filter((control) => {
            const box = control.getBoundingClientRect()
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            )
            return hit === null || !control.contains(hit)
          })
          .map((control) => control.getAttribute('aria-label') ?? control.textContent),
      )
      expect(covered, `${width} px`).toEqual([])
      const screenBox = await start.boundingBox()
      const drawerBox = await drawer.boundingBox()
      if (screenBox === null || drawerBox === null) throw new Error('No layout')
      if (beside) {
        expect(screenBox.x + screenBox.width, `${width} px`).toBeLessThanOrEqual(
          drawerBox.x,
        )
      } else {
        expect(screenBox.y + screenBox.height, `${width} px`).toBeLessThanOrEqual(
          drawerBox.y,
        )
      }
    }).toPass({ timeout: 10_000 })
  }
})

// With a dataset open, the info drawer's address form is beside the Store
// structure drawer where the canvas has room for both, else above it (plan 21).
test('keeps the info drawer address form clear of the Store structure drawer @smoke', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.route('**/store-structure-smoke/**', (route) =>
    route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }),
  )
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('region', { name: 'Open a dataset' })).toHaveCount(0)
  const info = await openControls(page, 'dataset-info')
  const form = info.getByRole('region', { name: 'Open another dataset' })
  await form
    .getByLabel('Dataset or image URL')
    .fill(new URL('/store-structure-smoke/sample.zarr', page.url()).href)
  await form.getByRole('button', { name: 'Browse Store' }).click()
  const drawer = page.getByRole('dialog', { name: 'Store structure' })
  await expect(drawer).toBeVisible()

  for (const [width, beside] of [
    [1280, true],
    [900, false],
    [700, true],
    [390, false],
  ] as const) {
    await page.setViewportSize({ width, height: 800 })
    await expect(async () => {
      // The address and the buttons under it, each scrolled into the
      // drawer's view, as the drawer scrolls where it is short.
      const covered = await form.evaluate((region) =>
        [
          ...region.querySelectorAll<HTMLElement>(
            '.dataset-url-field input, .dataset-form-actions button',
          ),
        ]
          .filter((control) => control.offsetParent !== null)
          .filter((control) => {
            control.scrollIntoView({ block: 'nearest' })
            const box = control.getBoundingClientRect()
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            )
            return hit === null || !control.contains(hit)
          })
          .map((control) => control.getAttribute('aria-label') ?? control.textContent),
      )
      expect(covered, `${width} px`).toEqual([])
      const infoBox = await info.boundingBox()
      const drawerBox = await drawer.boundingBox()
      if (infoBox === null || drawerBox === null) throw new Error('No layout')
      if (beside) {
        expect(infoBox.x + infoBox.width, `${width} px`).toBeLessThanOrEqual(
          drawerBox.x + 1,
        )
      } else {
        expect(infoBox.y + infoBox.height, `${width} px`).toBeLessThanOrEqual(
          drawerBox.y + 1,
        )
      }
    }).toPass({ timeout: 10_000 })
  }
})

test('skips the start screen for a link that names a dataset @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')

  await expect(page.getByRole('region', { name: 'Open a dataset' })).toHaveCount(0)
})

test('opens a manifest at its view with its annotation set', async ({ page }) => {
  await routeTinyH5adFixture(page)
  await page.route('**/defaults-manifest.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        platform: 'h5ad',
        files: { h5ad: 'h5ad-smoke.h5ad' },
        defaults: { annotationSet: 'cluster', view: { center: [2, 8], zoom: 3 } },
      }),
    }),
  )
  await page.goto('/')
  const manifestUrl = new URL('/defaults-manifest.json', page.url()).href
  await page.goto(`/?dataset=${encodeURIComponent(manifestUrl)}`)
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const annotationsPanel = await openControls(page, 'clusters')
  const loaded = annotationsPanel.getByRole('region', { name: 'cluster labels' })
  await expect(loaded).toContainText('A', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(loaded).toContainText('B')
  const genesPanel = await openControls(page, 'color-by')
  await expect(genesPanel.getByLabel('Cell color')).toHaveValue('annotations')

  // The link carries both, so a reload keeps them; the view is deck
  // coordinates, y negated.
  await expect.poll(() => linkValue(page, 'view')).toBe('2,-8,0,3')
  await expect.poll(() => linkValue(page, 'groups')).toMatch(/cluster/)
})

test("notes a manifest's annotation set that matches none", async ({ page }) => {
  await routeTinyH5adFixture(page)
  await page.route('**/defaults-manifest.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        platform: 'h5ad',
        files: { h5ad: 'h5ad-smoke.h5ad' },
        defaults: { annotationSet: 'leiden' },
      }),
    }),
  )
  await page.goto('/')
  const manifestUrl = new URL('/defaults-manifest.json', page.url()).href
  await page.goto(`/?dataset=${encodeURIComponent(manifestUrl)}`)
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const info = await openControls(page, 'dataset-info')
  await expect(info).toContainText(
    'defaults.annotationSet "leiden" matches no annotation set',
  )
  const annotationsPanel = await openControls(page, 'clusters')
  await expect(annotationsPanel.getByLabel('Annotation set')).toHaveValue('none')
})

test('loads a dataset under the Content Security Policy of the build @smoke @cross-browser', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const reports: string[] = []
    Object.defineProperty(window, '__cspViolations', { value: reports })
    document.addEventListener('securitypolicyviolation', (event) => {
      reports.push(`${event.effectiveDirective} ${event.blockedURI}`)
    })
  })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')

  await expect(
    page.locator('meta[http-equiv="Content-Security-Policy"]'),
  ).toHaveAttribute('content', /default-src 'none'; script-src 'self'/)
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  // Gene against gene draws its bins from a blob: URL. As a data: URL, which
  // img-src refuses, the plot showed its axes and no bins.
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await genesPanel.getByRole('button', { name: 'Gad1', exact: true }).click()
  const plots = await openControls(page, 'plots')
  await plots
    .getByRole('combobox', { name: 'Plot' })
    .selectOption({ label: 'Gene vs gene' })
  const bins = plots.locator('.plots-scatter svg image')
  await expect(bins).toHaveAttribute('href', /^blob:/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  expect(
    await bins.evaluate(async (node) => {
      const image = new Image()
      image.src = node.getAttribute('href') ?? ''
      await image.decode()
      return image.naturalWidth
    }),
  ).toBeGreaterThan(0)
  // The PNG export draws the SVG with its bins as a data: URL inside it: an
  // SVG drawn as an image loads no blob: URL. Count saturated pixels left of
  // the legend, so the bins and not its swatches.
  const pngDownload = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export PNG' }).click()
  const png = (await readFile(await (await pngDownload).path())).toString('base64')
  expect(
    await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      const image = new Image()
      image.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (context === null) return 0
      context.drawImage(image, 0, 0)
      const { data } = context.getImageData(
        0,
        0,
        Math.round(canvas.width * 0.7),
        canvas.height,
      )
      let saturated = 0
      for (let index = 0; index < data.length; index += 4) {
        const channels = [data[index] ?? 0, data[index + 1] ?? 0, data[index + 2] ?? 0]
        if (Math.max(...channels) - Math.min(...channels) > 80) saturated += 1
      }
      return saturated
    }, png),
  ).toBeGreaterThan(0)

  expect(
    await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    ),
  ).toEqual([])
})

// As Firefox on a machine without a GPU, or with hardware acceleration off.
async function refuseWebgl2(page: Page) {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value(this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return type === 'webgl2' ? null : Reflect.apply(getContext, this, [type, ...rest])
      },
    })
  })
}

test('says why the cells are not drawn in a browser without WebGL 2 @smoke @cross-browser', async ({
  page,
}) => {
  await refuseWebgl2(page)
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')

  await expect(
    page.getByRole('status').filter({ hasText: 'The cells cannot be drawn' }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
})

// a11y-ui review ISS-060: the embedding plot is a Tab stop; the arrow keys
// move its crosshair and Enter selects the cell nearest it.
test('selects a cell in the embedding with the keyboard @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  // The window's first open loads the UMAP (a11y-ui review ISS-160).
  const embedding = await openControls(page, 'embedding')
  const plot = embedding.getByRole('img', { name: 'UMAP embedding, 4 cells' })
  await expect(plot).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await plot.focus()
  await expect(plot).toBeFocused()

  // To the left edge, one step in, then down it: the leftmost cell is there.
  for (let step = 0; step < 5; step += 1) {
    await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('Shift+ArrowUp')
  }
  await page.keyboard.press('ArrowRight')
  const announcer = page.locator('#app-announcer')
  const summary = embedding.getByLabel('Embedding link summary')
  for (let step = 0; step <= 40; step += 1) {
    await page.keyboard.press('Enter')
    if ((await summary.getByText('Selected').locator('+ dd').textContent()) === '1') break
    await page.keyboard.press('ArrowDown')
  }
  await expect(summary.getByText('Selected').locator('+ dd')).toHaveText('1')
  await expect(announcer).toHaveText(/^Selected cell \S+\.$/)
  await expect(page.getByRole('region', { name: 'Cell', exact: true })).toBeVisible()
})

// a11y-ui review ISS-120: the embedding names its axes and saves its
// numbers as CSV and itself as a PNG.
test('names the embedding axes and exports it as CSV and PNG @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  // The window's first open loads the UMAP (a11y-ui review ISS-160).
  const embedding = await openControls(page, 'embedding')
  await expect(
    embedding.getByRole('img', { name: 'UMAP embedding, 4 cells' }),
  ).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(embedding.getByText('UMAP 1', { exact: true })).toBeVisible()
  await expect(embedding.getByText('UMAP 2', { exact: true })).toBeVisible()

  const csvDownload = page.waitForEvent('download')
  await embedding.getByRole('button', { name: 'Export CSV' }).click()
  const csv = await readFile(await (await csvDownload).path(), 'utf8')
  expect((await csvDownload).suggestedFilename()).toBe('h5ad-smoke-umap.csv')
  // Every row ends with a newline (a11y-ui review ISS-096).
  expect(csv.endsWith('\n')).toBe(true)
  const lines = csv.trimEnd().split('\n')
  expect(lines[0]).toBe('cell,UMAP_1,UMAP_2')
  expect(lines).toHaveLength(5)

  const pngDownload = page.waitForEvent('download')
  await embedding.getByRole('button', { name: 'Export PNG' }).click()
  expect((await pngDownload).suggestedFilename()).toBe('h5ad-smoke-umap.png')
  const png = await readFile(await (await pngDownload).path())
  expect(png.subarray(1, 4).toString()).toBe('PNG')
  await expect(page.locator('#app-announcer')).toHaveText('Saved h5ad-smoke-umap.png.')
})

test('docks the embedding beside the view, which narrows to make room @smoke', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 860 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  // The window's first open loads the UMAP (a11y-ui review ISS-160).
  const embedding = await openControls(page, 'embedding')
  const plot = embedding.getByRole('img', { name: 'UMAP embedding, 4 cells' })
  await expect(plot).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const viewer = page.locator('.viewer-region')
  const floatingWidth = (await viewer.boundingBox())?.width ?? 0

  const dock = page.getByRole('button', { name: 'Dock the embedding beside the view' })
  await dock.click()
  await expect(dock).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/panel=[^&]*embedding-docked/)
  await expect(plot).toBeVisible()
  // Beside the view, not over it: the view ends where the embedding starts,
  // narrower by the embedding's width.
  await expect
    .poll(async () => {
      const [view, docked] = await Promise.all([
        viewer.boundingBox(),
        page.locator('.shell-embedding').boundingBox(),
      ])
      return view === null || docked === null
        ? null
        : {
            touching: Math.round(view.x + view.width) <= Math.round(docked.x),
            narrower: Math.round(floatingWidth - view.width - docked.width),
          }
    })
    .toEqual({ touching: true, narrower: 0 })

  await dock.click()
  await expect(dock).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(async () => Math.round((await viewer.boundingBox())?.width ?? 0))
    .toBe(Math.round(floatingWidth))
})

test('has no accessibility violations beyond the axe baseline @smoke', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const findings: AxeFindings = new Map()

  // Every layer section, the info drawer, the dataset menu, Help, Settings
  // and the Embedding, Plots and Cell Query windows, empty and with data.
  async function checkEachPlace(state: string) {
    const layers = page.getByRole('complementary', { name: 'Layers' })
    const sections = layers.getByRole('heading', { level: 3 }).getByRole('button')

    // Before a dataset opens the panel is inert (a11y-ui review ISS-049).
    const inert = (await layers.getAttribute('inert')) !== null
    for (let index = 0; !inert && index < (await sections.count()); index += 1) {
      const section = sections.nth(index)
      if ((await section.getAttribute('aria-expanded')) !== 'true') await section.click()
    }
    await collectAxeFindings(page, `${state}, layer sections`, findings)

    await openControls(page, 'diagnostics')
    await collectAxeFindings(page, `${state}, info drawer`, findings)
    await page.getByRole('button', { name: 'Close Dataset info' }).click()

    // The dataset name opens its menu, which keeps its "Open dataset" tip;
    // Help and Settings show only icons, named by their aria-label.
    for (const [title, trigger] of [
      ['Open dataset', page.getByTitle('Open dataset', { exact: true })],
      ['Help', page.getByRole('button', { name: 'Help', exact: true })],
      ['Settings', page.getByRole('button', { name: 'Settings', exact: true })],
    ] as const) {
      await trigger.click()
      await collectAxeFindings(page, `${state}, ${title}`, findings)
      await page.keyboard.press('Escape')
    }

    await openControls(page, 'embedding')
    await collectAxeFindings(page, `${state}, embedding`, findings)
    await page.getByRole('button', { name: 'Close embedding' }).click()

    await openControls(page, 'plots')
    await collectAxeFindings(page, `${state}, plots`, findings)
    await page.getByRole('button', { name: 'Close plots' }).click()

    await openControls(page, 'query')
    await collectAxeFindings(page, `${state}, cell query`, findings)
    await page.getByRole('button', { name: 'Close cell query' }).click()
  }

  await routeTinyH5adFixture(page)
  await page.goto('/')
  await checkEachPlace('empty viewer')

  await openControls(page, 'open-dataset')
  const fixtureUrl = new URL('/h5ad-smoke.h5ad', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(fixtureUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText('cells have Actb', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await checkEachPlace('H5AD fixture with a gene selected')

  // A saved gene set, whose Apply button is named by what it shows, mode
  // tag included (WCAG 2.5.3, a11y-ui review ISS-062).
  await genesPanel.getByRole('button', { name: 'Save Set' }).click()
  await expect(genesPanel.getByRole('button', { name: /^Apply Actb / })).toBeVisible()
  await collectAxeFindings(page, 'H5AD fixture, saved gene set', findings)

  // The Screenshot popover (plan 27).
  await page.getByRole('button', { name: 'Screenshot' }).click()
  await collectAxeFindings(page, 'H5AD fixture, screenshot', findings)
  await page.keyboard.press('Escape')

  // The dot plot and its table (plan 22-I).
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  const plots = await openControls(page, 'plots')
  await expect(plots.getByRole('img', { name: /^Dot plot of Actb/ })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await collectAxeFindings(page, 'H5AD fixture, dot plot', findings)
  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  await collectAxeFindings(page, 'H5AD fixture, dot plot numbers', findings)
  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  // Gene order › Diagonal, which the plot's description names (plan 22-D-O1).
  await plots
    .getByRole('combobox', { name: 'Gene order' })
    .selectOption({ label: 'Diagonal' })
  await expect(
    plots.getByRole('img', {
      name: /Genes are ordered by the group where their mean is highest\.$/,
    }),
  ).toBeVisible()

  // The violin and the heatmap (plan 22-F, 22-G).
  for (const [option, name] of [
    ['Violin', /^Violin plot of Actb/],
    ['Heatmap', /^Heatmap of Actb/],
  ] as const) {
    await plots.getByRole('combobox', { name: 'Plot' }).selectOption({ label: option })
    await expect(plots.getByRole('img', { name })).toBeVisible()
    await collectAxeFindings(page, `H5AD fixture, ${option.toLowerCase()}`, findings)
  }

  // A condition, its classes and the table of matches (plan 23-J).
  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'cluster (2)' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await query.getByRole('checkbox', { name: /^B/ }).check()
  await expect(query.getByText('2 of 4 cells match')).toBeVisible()
  await collectAxeFindings(page, 'H5AD fixture, cell query', findings)

  expectAxeFindingsMatchBaseline(findings)
})

// Plan 23: find cells by a cluster, sort and select them, export the table
// and save them as a class.
test('finds cells by cluster, exports them and saves them as a class @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/')

  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const query = await openControls(page, 'query')
  await expect(query.getByText('4 cells, no conditions')).toBeVisible()
  // Typing a name into the closed list picks a column, and adds nothing
  // until Add (WCAG 3.2.2, a11y-ui review ISS-068).
  const addCondition = query.getByRole('combobox', { name: 'Add condition' })
  await addCondition.focus()
  await page.keyboard.type('clu')
  await expect(query.getByRole('button', { name: /^Remove the condition/ })).toHaveCount(
    0,
  )
  await addCondition.selectOption({ label: 'cluster (2)' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(addCondition).toBeFocused()
  await query.getByRole('checkbox', { name: /^B/ }).check()
  await expect(query.getByText('2 of 4 cells match')).toBeVisible()
  await expect(page).toHaveURL(/panel=[^&]*query/)
  await expect(page).toHaveURL(/[#&]query=[^&]*%7Cin%7C/)

  const table = query.getByRole('table', { name: 'Matching cells' })
  const rows = table.getByRole('row')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(1).getByRole('cell').nth(1)).toHaveText('B')
  const firstId = (await rows.nth(1).getByRole('button').textContent()) ?? ''
  await rows.nth(1).getByRole('button').click()
  await expect(page).toHaveURL(
    new RegExp(`[#&]card=cell%3A${encodeURIComponent(firstId)}`),
  )

  const download = page.waitForEvent('download')
  await query.getByRole('button', { name: 'Export CSV' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect((await download).suggestedFilename()).toBe('h5ad-smoke-cell-query.csv')
  expect(csv.trimEnd().split('\n')).toHaveLength(3)
  expect(csv.split('\n')[0]).toBe('cell_id,cluster')

  await query.getByRole('button', { name: 'Save As Class' }).click()
  await expect(page).toHaveURL(/[#&]cellColor=annotations(&|$)/)
  await expect(page.getByText('Query 1').first()).toBeVisible()
})

// a11y-ui review ISS-003, ISS-024, ISS-070, ISS-145: a number field's step
// applies at once, typed text says how to apply it, Radius steps in whole
// micrometres, and Boundary limit is the same field. Actb is 1, 2, 0, 7.
test('applies number field steps at once and asks for Enter after typing @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page, '/h5ad-spatial.h5ad', {
    spatial: [
      [0, 0],
      [3, 0],
      [0, 40],
      [50, 50],
    ],
  })
  await page.goto('/?dataset=%2Fh5ad-spatial.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'Actb' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  const from = query.getByRole('spinbutton', { name: 'From' })
  await from.fill('1')
  await from.press('Enter')
  await expect(query.getByText('3 of 4 cells match')).toBeVisible()
  await from.press('ArrowUp')
  await expect(from).toHaveValue('2')
  await expect(query.getByText('2 of 4 cells match')).toBeVisible()
  await expect(query.getByText('Press Enter to apply')).toHaveCount(0)
  await from.fill('5')
  await expect(query.getByText('Press Enter to apply')).toBeVisible()
  await expect(query.getByText('2 of 4 cells match')).toBeVisible()
  await from.press('Enter')
  await expect(query.getByText('1 of 4 cells match')).toBeVisible()
  await expect(query.getByText('Press Enter to apply')).toHaveCount(0)
  await page.getByRole('button', { name: 'Close cell query' }).click()

  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  const plots = await openControls(page, 'plots')
  await plots
    .getByRole('combobox', { name: 'Plot' })
    .selectOption({ label: 'Neighbourhoods' })
  const radius = plots.getByRole('spinbutton', { name: 'Radius' })
  await expect(radius).toHaveValue('20', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await radius.press('ArrowUp')
  await expect(radius).toHaveValue('21')
  await expect(
    plots.getByRole('img', {
      name: /^Neighbourhood enrichment of .*cells with centres within 21 µm/,
    }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await page.getByRole('button', { name: 'Close plots' }).click()

  const settings = await openControls(page, 'settings')
  const limit = settings.getByRole('spinbutton', { name: 'Boundary limit' })
  await limit.fill('750')
  await expect(settings.getByText('Press Enter to apply')).toBeVisible()
  await limit.press('Enter')
  await expect(settings.getByText('Press Enter to apply')).toHaveCount(0)
  await expect(page).toHaveURL(/[#&]boundaryLimit=750(&|$)/)
})

// a11y-ui review ISS-033, ISS-034, ISS-036: Tab out of a popover closes it,
// a drawer focused by Escape from a field shows a ring, and a window opened
// and closed with the mouse returns focus to its toggle, in Safari too.
test('closes a popover focus leaves, rings a drawer Escape focuses and returns focus to a window toggle @smoke @cross-browser', async ({
  page,
  browserName,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const helpButton = page.getByRole('button', { name: 'Help', exact: true })
  await helpButton.click()
  const help = page.getByRole('dialog', { name: 'Help' })
  await expect(help).toBeVisible()
  await help.evaluate((panel) => {
    const controls = panel.querySelectorAll<HTMLElement>('a[href], button')
    controls[controls.length - 1]?.focus()
  })
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(help).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(helpButton).not.toBeFocused()

  const drawer = await openControls(page, 'diagnostics')
  const address = drawer.getByLabel('Dataset or image URL')
  await address.click()
  await address.pressSequentially('abc')
  await address.press('Escape')
  await expect(drawer).toBeFocused()
  expect(await drawer.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe(
    'solid',
  )
  await page.getByRole('button', { name: 'Close Dataset info' }).click()

  const plotsToggle = page
    .getByRole('group', { name: 'Panels' })
    .getByRole('button', { name: 'Plots', exact: true })
  await plotsToggle.click()
  await page.getByRole('button', { name: 'Close plots' }).click()
  await expect(plotsToggle).toBeFocused()
})

// a11y-ui review ISS-029, ISS-030, ISS-035: an icon button's name shows as the
// styled tooltip on keyboard focus, which a native title never does, but not
// as a window opened with the mouse focuses its Close button; a tool is not
// described by its own name; the Screenshot popover is named as its button.
test('shows icon button names as tooltips on keyboard focus and names the Screenshot popover @smoke @cross-browser', async ({
  page,
  browserName,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const tooltip = page.getByRole('tooltip')

  const plotsToggle = page
    .getByRole('group', { name: 'Panels' })
    .getByRole('button', { name: 'Plots', exact: true })
  await plotsToggle.click()
  await expect(page.getByRole('button', { name: 'Close plots' })).toBeVisible()
  await expect(tooltip).toHaveCount(0)
  await plotsToggle.click()

  // Focus that follows the keyboard's shows the name.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  await expect(settings).not.toHaveAttribute('title')
  await settings.focus()
  await expect(tooltip).toHaveText('Settings')
  await page.keyboard.press('Escape')
  await expect(tooltip).toHaveCount(0)

  const info = page.getByRole('button', { name: /^Dataset info/ })
  await expect(info).not.toHaveAttribute('title')
  await info.focus()
  await expect(tooltip).toHaveText(/^Dataset info/)

  const pan = page
    .getByRole('toolbar', { name: 'Tools' })
    .getByRole('button', { name: 'Pan', exact: true })
  await expect(pan).not.toHaveAttribute('aria-describedby')

  await page.getByRole('button', { name: 'Screenshot' }).click()
  await expect(
    page.getByRole('dialog', { name: 'Screenshot', exact: true }),
  ).toBeVisible()
})

// Plan 33: find cells within a distance of a class, colour the cells by the
// distance, and plot which classes sit next to which. Cluster A is cell-a
// and cell-c, B is cell-b and cell-d.
test('finds cells near a class and plots neighbourhoods @smoke', async ({ page }) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page, '/h5ad-spatial.h5ad', {
    spatial: [
      [0, 0],
      [3, 0],
      [0, 40],
      [50, 50],
    ],
  })
  await page.goto('/')
  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-spatial.h5ad', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const findings: AxeFindings = new Map()

  // Within 20 µm of an A cell: only cell-b, 3 µm from cell-a.
  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'Distance to a cluster class (2)' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await query.getByRole('checkbox', { name: /^A/ }).check()
  await expect(query.getByText('1 of 4 cells match')).toBeVisible()
  await expect(page).toHaveURL(/[#&]query=near%3A/)
  const rows = query.getByRole('table', { name: 'Matching cells' }).getByRole('row')
  await expect(rows.nth(1).getByRole('button')).toHaveText('cell-b')
  await collectAxeFindings(page, 'H5AD spatial fixture, distance condition', findings)

  await query.getByRole('button', { name: 'Colour Cells' }).click()
  await expect(page).toHaveURL(/[#&]cellColor=metadata(&|$)/)
  await expect(page).toHaveURL(/[#&]cellTrack=neighbourhood%3Adistance-to-a-cluster/)
  await page.getByRole('button', { name: 'Close cell query' }).click()

  // The matrix: one pair within 20 µm, cell-a and cell-b, A next to B.
  const plots = await openControls(page, 'plots')
  await plots
    .getByRole('combobox', { name: 'Plot' })
    .selectOption({ label: 'Neighbourhoods' })
  await expect(
    plots.getByRole('img', {
      name: /^Neighbourhood enrichment of 2 classes of cluster: cells with centres within 20 µm, 100 shuffles/,
    }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(page).toHaveURL(/[#&]plot=neighbourhood(&|$)/)
  await collectAxeFindings(page, 'H5AD spatial fixture, neighbourhoods', findings)
  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  await expect(plots.getByRole('table')).toContainText('B')
  await collectAxeFindings(page, 'H5AD spatial fixture, neighbourhood numbers', findings)

  const download = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export CSV' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect((await download).suggestedFilename()).toBe(
    'h5ad-spatial-neighbourhoods-cluster.csv',
  )
  const lines = csv.trim().split('\n')
  expect(lines).toHaveLength(5)
  expect(lines[2]).toMatch(/^cluster,A,B,20,µm,centres,100,2,2,1,/)

  // Plan 33-D12: the exact values alone, kept in the link; Group by, once
  // chosen, is kept too.
  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  await plots
    .getByRole('combobox', { name: 'Shuffles' })
    .selectOption({ label: 'None (exact)' })
  await expect(
    plots.getByRole('img', {
      name: /^Neighbourhood enrichment of 2 classes of cluster: cells with centres within 20 µm, exact values/,
    }),
  ).toBeVisible()
  await expect(page).toHaveURL(/[#&]nbhd=shuffles%3A0(&|$)/)
  await plots
    .getByRole('combobox', { name: 'Group by' })
    .selectOption({ label: 'cluster (2)' })
  await expect(page).toHaveURL(/[#&]groupBy=[^&]*cluster/)

  expectAxeFindingsMatchBaseline(findings)
})

// Plan 35: a gene condition in Cell Query, then gene against gene in Plots
// with a gate saved as a class and added to Cell Query. Actb is 1, 2, 0, 7
// and Gad1 0, 3, 4, 0 in cells a to d.
// a11y-ui review ISS-059, ISS-154: the Plots window opens as tall as its
// plot needs, until it is resized, and the Colour select shows its label.
test('opens the Plots window to fit its plot and its Colour label @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 900 })
  await routeTinyH5adFixture(page)
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await start
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).href)
  await start.getByLabel('Dataset or image URL').press('Enter')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await genesPanel.getByRole('button', { name: 'Gad1', exact: true }).click()

  const plots = await openControls(page, 'plots')
  const colour = plots.getByRole('combobox', { name: 'Colour' })
  await expect(colour).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const room = await colour.evaluate((element) => {
    const select = element as HTMLSelectElement
    const style = getComputedStyle(select)
    const context = document.createElement('canvas').getContext('2d')
    if (context === null) return null
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const text = select.selectedOptions[0]?.textContent ?? ''
    return {
      text,
      needed: context.measureText(text).width,
      // Its right padding holds the arrow.
      room:
        select.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight),
    }
  })
  expect(room?.text).toBe('Shared across genes')
  expect(room?.needed ?? Infinity).toBeLessThanOrEqual(room?.room ?? 0)

  await plots
    .getByRole('combobox', { name: 'Plot' })
    .selectOption({ label: 'Gene vs gene' })
  await expect(
    plots.getByRole('img', { name: /^Scatter of Gad1 against Actb/ }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const view = plots.getByRole('group', { name: 'Plot' })
  await expect
    .poll(() => view.evaluate((element) => element.scrollHeight - element.clientHeight))
    .toBeLessThanOrEqual(1)
})

// a11y-ui review ISS-119, ISS-128: Escape hides a heatmap tile's tip and
// leaves the window open; the heatmap says what its colours mean.
test('hides a heatmap tip on Escape and describes its colours @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await genesPanel.getByRole('button', { name: 'Gad1', exact: true }).click()
  const plots = await openControls(page, 'plots')
  await plots.getByRole('combobox', { name: 'Plot' }).selectOption({ label: 'Heatmap' })
  const image = plots.getByRole('img', { name: /^Heatmap of / })
  await expect(image).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(image).toHaveAccessibleDescription(/^Colour: mean /)

  const box = await image.locator('canvas').boundingBox()
  if (box === null) throw new Error('No heatmap canvas')
  await page.mouse.move(box.x + 4, box.y + 4)
  const tip = plots.locator('.plots-heatmap-tip')
  await expect(tip).toBeVisible()
  // The pointer can rest on the tip, which touches its tile (WCAG 1.4.13,
  // a11y-ui review ISS-119); leaving both hides it.
  const text = await tip.textContent()
  const tipBox = await tip.boundingBox()
  if (tipBox === null) throw new Error('No heatmap tip')
  await page.mouse.move(tipBox.x + tipBox.width / 2, tipBox.y + tipBox.height / 2, {
    steps: 8,
  })
  await expect(tip).toBeVisible()
  await expect(tip).toHaveText(text ?? '')
  await page.mouse.move(box.x + 4, box.y + 4, { steps: 8 })
  await expect(tip).toHaveText(text ?? '')
  await page.keyboard.press('Escape')
  await expect(tip).toHaveCount(0)
  await expect(plots).toBeVisible()
})

// a11y-ui review ISS-144: while Cell Query is open, its matches are ringed
// on the map and the legend says so; Show on map turns the rings off.
test('rings the cells Cell Query matches on the map @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'Actb' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await query.getByRole('spinbutton', { name: 'From' }).fill('2')
  await query.getByRole('spinbutton', { name: 'From' }).press('Enter')
  await expect(query.getByText('2 of 4 cells match')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const legend = page.getByRole('region', { name: 'Legend' })
  const note = legend.getByText('Ringed: the 2 cells Cell Query matches.')
  await expect(note).toBeVisible()
  const showOnMap = query.getByRole('switch', { name: 'Show on map' })
  await showOnMap.click()
  await expect(note).toHaveCount(0)
  await showOnMap.click()
  await expect(note).toBeVisible()
  await page.getByRole('button', { name: 'Close cell query' }).click()
  await expect(note).toHaveCount(0)
})

// a11y-ui review ISS-149: the terms of Plots, Cell Query and the embedding
// are defined in InfoTips beside their labels, and the neighbourhood scale
// says what blue and red mean.
test('defines the plot, distance and embedding terms beside their labels @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page, '/h5ad-spatial.h5ad', {
    spatial: [
      [0, 0],
      [3, 0],
      [0, 40],
      [50, 50],
    ],
  })
  await page.goto('/?dataset=%2Fh5ad-spatial.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()

  const plots = await openControls(page, 'plots')
  await expect(plots.getByRole('img', { name: /^Dot plot of / })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const aboutScale = plots.getByRole('button', { name: 'About Scale' })
  await expect(aboutScale).toHaveAccessibleDescription(/^log1p shows log\(1 \+ value\)/)
  await aboutScale.focus()
  await expect(
    page.getByRole('tooltip').filter({ hasText: /^log1p shows/ }),
  ).toBeVisible()
  await expect(
    plots.getByRole('button', { name: 'About Colour' }),
  ).toHaveAccessibleDescription(/^Shared across genes: /)
  await expect(
    plots.getByRole('button', { name: 'About Gene order' }),
  ).toHaveAccessibleDescription(/^As listed: /)

  await plots
    .getByRole('combobox', { name: 'Plot' })
    .selectOption({ label: 'Neighbourhoods' })
  await expect(
    plots.getByRole('img', { name: /^Neighbourhood enrichment of / }),
  ).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(
    plots.getByRole('button', { name: 'About Shuffles' }),
  ).toHaveAccessibleDescription(/expected by chance/)
  await expect(
    plots.getByRole('button', { name: 'About Value' }),
  ).toHaveAccessibleDescription(/^Z-score: /)
  await expect(
    plots.getByText('Blue: fewer pairs than by chance. Red: more.'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Close plots' }).click()

  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'Distance to a cluster class (2)' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(
    query.getByRole('button', { name: 'About Distance to a class' }),
  ).toHaveAccessibleDescription(
    /^Each cell's distance from its centre to the centre of the nearest other cell/,
  )
  await page.getByRole('button', { name: 'Close cell query' }).click()

  const embedding = await openControls(page, 'embedding')
  await expect(
    embedding.getByRole('button', { name: 'About Embedding view' }),
  ).toHaveAccessibleDescription(/UMAP or t-SNE/)
})

test('gates cells on gene expression in Cell Query and Plots @smoke', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/')
  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await genesPanel.getByRole('button', { name: 'Gad1', exact: true }).click()
  const findings: AxeFindings = new Map()

  // At least 1 count by default (a, b, d), then at least 2 (b, d).
  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'Actb' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(query.getByText('3 of 4 cells match')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await query.getByRole('spinbutton', { name: 'From' }).fill('2')
  await query.getByRole('spinbutton', { name: 'From' }).press('Enter')
  await expect(query.getByText('2 of 4 cells match')).toBeVisible()
  await expect(page).toHaveURL(/[#&]query=gene%3AActb%7Cat-least%7C2(&|$)/)
  // What the bounds are in (ISS-146).
  await expect(
    query.getByRole('group', { name: 'Actb bounds' }),
  ).toHaveAccessibleDescription(
    /Values as stored in the matrix X; the legend and Plots may show another scale\.$/,
  )
  await collectAxeFindings(page, 'H5AD fixture, gene condition', findings)
  await page.getByRole('button', { name: 'Close cell query' }).click()

  const plots = await openControls(page, 'plots')
  await plots
    .getByRole('combobox', { name: 'Plot' })
    .selectOption({ label: 'Gene vs gene' })
  await expect(
    plots.getByRole('img', { name: /^Scatter of Gad1 against Actb/ }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(page).toHaveURL(/[#&]plot=scatter(&|$)/)
  await plots.getByRole('spinbutton', { name: 'Actb from' }).fill('2')
  await plots.getByRole('spinbutton', { name: 'Actb from' }).press('Enter')
  await plots.getByRole('spinbutton', { name: 'Gad1 from' }).fill('1')
  await plots.getByRole('spinbutton', { name: 'Gad1 from' }).press('Enter')
  await expect(
    plots.getByText('1 of 4 cells in the gate (25%).', { exact: true }),
  ).toBeVisible()
  // The unit stays in view with a gate set, beside axes on another scale
  // (ISS-122).
  await expect(
    plots.getByText(/^Bounds in (\S+); the axes show log1p\(\1\)\.$/),
  ).toBeVisible()
  await collectAxeFindings(page, 'H5AD fixture, gene against gene with a gate', findings)

  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  await expect(plots.getByRole('table').getByRole('row').last()).toHaveText('All cells41')
  await collectAxeFindings(page, 'H5AD fixture, gene against gene numbers', findings)
  const download = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export CSV' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect((await download).suggestedFilename()).toBe('h5ad-smoke-gene-vs-gene-cluster.csv')
  expect(csv.split('\n')[0]).toBe(
    'set,group,values,cells,mean_Actb,mean_Gad1,cells_in_gate,gate_Actb_min,gate_Actb_max,gate_Gad1_min,gate_Gad1_max',
  )

  await plots.getByRole('button', { name: 'Save As Class' }).click()
  await expect(page).toHaveURL(/[#&]cellColor=annotations(&|$)/)
  await plots.getByRole('button', { name: 'Add To Query' }).click()
  const gated = page.getByRole('region', { name: 'Cell Query' })
  await expect(gated.getByText('1 of 4 cells match')).toBeVisible()
  await expect(page).toHaveURL(
    /[#&]query=gene%3AActb%7Cat-least%7C2%3Bgene%3AGad1%7Cat-least%7C1(&|$)/,
  )
  const rows = gated.getByRole('table', { name: 'Matching cells' }).getByRole('row')
  await expect(rows.nth(1).getByRole('button')).toHaveText('cell-b')

  expectAxeFindingsMatchBaseline(findings)
})

// a11y-ui review ISS-094, ISS-095, ISS-096, ISS-129: a white plot at 4x and
// 300 dpi; the class and selection files named after the dataset, with the
// cells' classes, no empty columns, and a line break at the end.
test('exports a white plot at 4x and names the class and selection files after the dataset @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  const annotationsDownload = page.waitForEvent('download')
  await clusters.getByRole('button', { name: 'Export Annotations' }).click()
  const annotations = await annotationsDownload
  expect(annotations.suggestedFilename()).toBe('h5ad-smoke-annotations.csv')
  expect(await readFile(await annotations.path(), 'utf8')).toMatch(/\n$/)

  const plots = await openControls(page, 'plots')
  await expect(plots.getByRole('img', { name: /^Dot plot of Actb/ })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await plots.getByRole('combobox', { name: 'Background' }).selectOption('white')
  await plots.getByRole('combobox', { name: 'PNG size' }).selectOption('4')
  const svgDownload = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export SVG' }).click()
  const svg = await readFile(await (await svgDownload).path(), 'utf8')
  expect(svg).toMatch(/<rect x="0" y="0" width="\d+" height="\d+" fill="#ffffff"\/>/)
  const svgWidth = Number(/<svg [^>]*width="(\d+)"/.exec(svg)?.[1])
  const pngDownload = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export PNG' }).click()
  const png = await readFile(await (await pngDownload).path())
  // IHDR's width, then pHYs: 300 dpi is 11,811 pixels per metre.
  expect(png.readUInt32BE(16)).toBe(svgWidth * 4)
  const phys = png.indexOf('pHYs')
  expect(phys).toBeGreaterThan(0)
  expect(png.readUInt32BE(phys + 4)).toBe(11_811)
  await page.getByRole('button', { name: 'Close plots' }).click()

  await page.getByRole('button', { name: 'Box selection' }).click()
  const canvasBox = await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  if (canvasBox === null) throw new Error('No canvas')
  // Round the top right cell, clear of the Dataset info drawer the log opened.
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.47, canvasBox.y + 200)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.66, canvasBox.y + 320, {
    steps: 10,
  })
  await page.mouse.up()
  const roiCard = page.getByRole('region', { name: 'ROI 1' })
  const cellsDownload = page.waitForEvent('download')
  await roiCard.getByRole('button', { name: 'Export Cells' }).click()
  const cells = await cellsDownload
  expect(cells.suggestedFilename()).toBe('h5ad-smoke-roi-1-cells.csv')
  const csv = await readFile(await cells.path(), 'utf8')
  expect(csv).toMatch(/\n$/)
  expect(csv.split('\n')[0]).toMatch(/,cluster$/)
  expect(csv).not.toMatch(/,,|,$/m)

  // The selection as a GeoJSON polygon: its outline, its name and the cells
  // it holds, which Import GeoJSON and QuPath read.
  const geoJsonDownload = page.waitForEvent('download')
  await roiCard.getByRole('button', { name: 'Export GeoJSON' }).click()
  const geoJsonFile = await geoJsonDownload
  expect(geoJsonFile.suggestedFilename()).toBe('h5ad-smoke-roi-1-roi.geojson')
  const geoJson = JSON.parse(await readFile(await geoJsonFile.path(), 'utf8')) as {
    readonly type: string
    readonly bbox: readonly number[]
    readonly features: readonly {
      readonly properties: Readonly<Record<string, unknown>>
      readonly geometry: { readonly type: string; readonly coordinates: number[][][] }
    }[]
  }
  expect(geoJson.type).toBe('FeatureCollection')
  expect(geoJson.features).toHaveLength(1)
  const [feature] = geoJson.features
  expect(feature?.properties).toMatchObject({
    roi_kind: 'box',
    name: 'ROI 1',
    roi_name: 'ROI 1',
    objectType: 'annotation',
    selected_cell_count: csv.trim().split('\n').length - 1,
  })
  // The unit is named as the cells CSV names it: only when it is known.
  expect(feature?.properties.coordinate_unit).toBe(
    csv.startsWith('cell_id,x_centroid_um,') ? 'micrometer' : undefined,
  )
  expect(feature?.geometry.type).toBe('Polygon')
  const ring = feature?.geometry.coordinates[0] ?? []
  // A box: four corners and the first again, inside the collection's bbox.
  expect(ring).toHaveLength(5)
  expect(ring.at(-1)).toEqual(ring[0])
  const [minX = 0, minY = 0, maxX = 0, maxY = 0] = geoJson.bbox
  expect(minX).toBeLessThan(maxX)
  expect(minY).toBeLessThan(maxY)
  for (const [x = Number.NaN, y = Number.NaN] of ring) {
    expect(x).toBeGreaterThanOrEqual(minX)
    expect(x).toBeLessThanOrEqual(maxX)
    expect(y).toBeGreaterThanOrEqual(minY)
    expect(y).toBeLessThanOrEqual(maxY)
  }
})

// Plan 22: select genes, load a set, open Plots, read the numbers and
// export them, then switch to the violin and the heatmap and export a PNG.
test('plots the selected genes by cluster and exports the numbers @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/')

  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await genesPanel.getByRole('button', { name: 'Gad1', exact: true }).click()
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()

  const plots = await openControls(page, 'plots')
  await expect(
    plots.getByRole('img', { name: /^Dot plot of Actb and Gad1 across 2 groups/ }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(page).toHaveURL(/panel=[^&]*plots/)

  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  await expect(plots.getByRole('table').getByRole('row')).toHaveText([
    'GroupGeneCells% expressingMean log1p(counts)',
    'AActb250%0.347',
    'BActb2100%1.59',
    'AGad1250%0.805',
    'BGad1250%0.693',
  ])

  const download = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export CSV' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect((await download).suggestedFilename()).toBe('h5ad-smoke-dot-plot-cluster.csv')
  expect(csv.split('\n').slice(0, 2)).toEqual([
    'set,group,group_kind,gene,values,cells,cells_expressing,percent_expressing,mean,median,q1,q3,min,max,median_expressing,q1_expressing,q3_expressing',
    'cluster,A,class,Actb,log1p(counts),2,1,50,0.346574,0.346574,0.173287,0.51986,0,0.693147,0.693147,0.693147,0.693147',
  ])
  await plots.getByRole('switch', { name: 'Show numbers' }).click()

  // Each gene's violins on its own axis; the link keeps the plot.
  await plots.getByRole('combobox', { name: 'Plot' }).selectOption({ label: 'Violin' })
  const violin = plots.getByRole('img', {
    name: /^Violin plot of Actb and Gad1 across 2 groups/,
  })
  await expect(violin).toBeVisible()
  await expect(violin.locator('path')).toHaveCount(4)
  await expect(page).toHaveURL(/[#&]plot=violin(&|$)/)

  // The heatmap is a canvas; hovering a tile gives its numbers.
  await plots.getByRole('combobox', { name: 'Plot' }).selectOption({ label: 'Heatmap' })
  const heatmap = plots.getByRole('img', { name: /^Heatmap of Actb and Gad1/ })
  await expect(heatmap).toBeVisible()
  await heatmap.locator('canvas').hover({ position: { x: 5, y: 5 } })
  await expect(plots.getByText('A, Actb: 2 cells, 50% expressing')).toBeVisible()
  await expect(page).toHaveURL(/[#&]plot=heatmap(&|$)/)

  const pngDownload = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export PNG' }).click()
  const png = await readFile(await (await pngDownload).path())
  expect((await pngDownload).suggestedFilename()).toBe('h5ad-smoke-heatmap-cluster.png')
  expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
})

// Chromium only: Firefox and WebKit emulate the media query, not the colours.
test('keeps Load Dataset, open popovers and plot text visible in forced colours @smoke', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.emulateMedia({ forcedColors: 'active' })
  await routeTinyH5adFixture(page)
  await page.goto('/')
  const systemColour = (keyword: string) =>
    page.evaluate((colour) => {
      const probe = document.createElement('span')
      probe.style.color = colour
      document.body.append(probe)
      const value = getComputedStyle(probe).color
      probe.remove()
      return value
    }, keyword)

  // The filled Load Dataset button keeps a border (ISS-044).
  const load = page.getByRole('button', { name: 'Load Dataset' })
  expect(
    await load.evaluate((button) => {
      const style = getComputedStyle(button)
      return [style.borderTopStyle, style.borderTopWidth]
    }),
  ).toEqual(['solid', '1px'])

  // An open popover's trigger is marked in Highlight (ISS-028).
  const settings = page.getByRole('button', { name: 'Settings' })
  const background = () =>
    settings.evaluate((button) => getComputedStyle(button).backgroundColor)
  const closed = await background()
  await settings.click()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  expect(await background()).toBe(await systemColour('Highlight'))
  expect(closed).not.toBe(await systemColour('Highlight'))
  await page.keyboard.press('Escape')

  // A Plots figure's labels in CanvasText, on Canvas (ISS-066).
  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).toString())
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  const plots = await openControls(page, 'plots')
  const figure = plots.getByRole('img', { name: /^Dot plot of Actb across 2 groups/ })
  await expect(figure).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const canvasText = await systemColour('CanvasText')
  const fills = await figure
    .locator('.plot-text, .plot-muted')
    .evaluateAll((labels) => [
      ...new Set(labels.map((label) => getComputedStyle(label).fill)),
    ])
  expect(fills).toEqual([canvasText])
})

// Presses Tab until the target has focus, as a keyboard user would, and
// fails if it is not in the tab order.
async function tabTo(page: Page, target: Locator, limit = 150): Promise<void> {
  for (let presses = 0; presses < limit; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  throw new Error(`Tab never reached ${target.toString()}`)
}

// At 1024 px with the Layers panel open the canvas is 664 px wide, so a
// toast cannot sit between the legend and the minimap: it rises above both,
// where it would cover an open card. The card stack stops above it instead,
// and scrolls (15.5-E).
test('keeps an open card clear of a raised toast at 1024 px @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1024, height: 640 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad#genes=Gad1&card=cell%3Acell-b')
  const cellCard = page.getByRole('region', { name: 'Cell', exact: true })
  await expect(cellCard).toContainText('n_genes', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(page.getByRole('region', { name: 'Legend' })).toContainText('Gad1')

  // A box selected and deleted: "Deleted ROI 1", with an undo.
  await page.getByRole('button', { name: 'Box selection' }).click()
  const canvasBox = await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  if (canvasBox === null) throw new Error('No canvas')
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.6, canvasBox.y + 60)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.7, canvasBox.y + 140, {
    steps: 10,
  })
  await page.mouse.up()
  const roiCard = page.getByRole('region', { name: 'ROI 1' })
  await roiCard.getByRole('button', { name: 'Delete', exact: true }).click()
  const toast = page.locator('.undo-toast')
  await expect(toast).toContainText('Deleted ROI 1')
  await expect(cellCard).toBeVisible()

  await expect(page.locator('.shell-canvas')).toHaveAttribute('data-toast-raised')
  const stack = page.locator('.shell-card-stack')
  await expect
    .poll(async () => {
      const [stackBox, toastBox] = await Promise.all([
        stack.boundingBox(),
        toast.boundingBox(),
      ])
      return stackBox === null || toastBox === null
        ? null
        : toastBox.y - (stackBox.y + stackBox.height)
    })
    .toBeGreaterThanOrEqual(0)
  // The card is taller than the room left above the toast, so the stack
  // scrolls.
  expect(
    await stack.evaluate((element) => element.scrollHeight > element.clientHeight),
  ).toBe(true)
})

// The card's selection has handles while Pan is on: the grip moves it and a
// corner resizes it, and Redraw gives it the next box. Through all three it
// stays ROI 1, one selection, and the map does not pan.
test('moves, resizes and redraws a selection in place @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  const boxTool = page.getByRole('button', { name: 'Box selection' })
  await expect(boxTool).toHaveAttribute('aria-disabled', 'false', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page).toHaveURL(/[#&]view=/)
  const canvas = await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  if (canvas === null) throw new Error('No canvas')
  const at = (x: number, y: number): [number, number] => [
    canvas.x + canvas.width * x,
    canvas.y + canvas.height * y,
  ]
  async function drag(from: [number, number], to: [number, number]) {
    await page.mouse.move(...from)
    await page.mouse.down()
    await page.mouse.move(...to, { steps: 8 })
    await page.mouse.up()
  }
  async function handle(id: string): Promise<[number, number]> {
    const box = await page.locator(`[data-roi-handle="${id}"]`).boundingBox()
    if (box === null) throw new Error(`No ${id} handle`)
    return [box.x + box.width / 2, box.y + box.height / 2]
  }
  // The box's minX, minY, maxX and maxY in the link.
  const bounds = () =>
    (linkValue(page, 'roi') ?? '').replace(/^box:/, '').split(',').map(Number)

  await boxTool.click()
  await drag(at(0.55, 0.3), at(0.7, 0.5))
  const card = page.getByRole('region', { name: 'ROI 1' })
  await expect(card).toBeVisible()
  await expect.poll(() => linkValue(page, 'roi')).toMatch(/^box:/)
  const drawn = bounds()
  const view = linkValue(page, 'view')

  const toast = page.locator('.undo-toast')
  const grip = await handle('move')
  await drag(grip, [grip[0] + 40, grip[1] + 30])
  await expect(toast).toContainText('Moved ROI 1')
  await expect.poll(() => bounds()[0]).toBeGreaterThan(drawn[0] ?? 0)
  const moved = bounds()
  expect((moved[2] ?? 0) - (moved[0] ?? 0)).toBeCloseTo((drawn[2] ?? 0) - (drawn[0] ?? 0))
  expect((moved[3] ?? 0) - (moved[1] ?? 0)).toBeCloseTo((drawn[3] ?? 0) - (drawn[1] ?? 0))

  const corner = await handle('max-max')
  await drag(corner, [corner[0] + 30, corner[1] + 20])
  await expect(toast).toContainText('Resized ROI 1')
  await expect.poll(() => bounds()[2]).toBeGreaterThan(moved[2] ?? 0)
  const resized = bounds()
  expect(resized.slice(0, 2)).toEqual(moved.slice(0, 2))
  expect(resized[3]).toBeGreaterThan(moved[3] ?? 0)
  expect(linkValue(page, 'view')).toBe(view)

  const redraw = card.getByRole('button', { name: 'Redraw' })
  const background = () =>
    redraw.evaluate((button) => getComputedStyle(button).backgroundColor)
  const unpressed = await background()
  await redraw.click()
  await expect(redraw).toHaveAttribute('aria-pressed', 'true')
  // Pressed looks pressed, not only to a screen reader (a11y-ui review F11).
  expect(await background()).not.toBe(unpressed)
  await expect(boxTool).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Drag a box to redraw ROI 1. Esc cancels.')).toBeVisible()
  await drag(at(0.45, 0.6), at(0.55, 0.75))
  await expect(toast).toContainText('Redrew ROI 1')
  await expect(boxTool).toHaveAttribute('aria-pressed', 'false')
  await expect(redraw).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => bounds()[1]).toBeGreaterThan(resized[3] ?? 0)

  const selections = await openControls(page, 'selections')
  await expect(
    selections.getByRole('list', { name: 'Selections' }).getByRole('listitem'),
  ).toHaveCount(1)
})

// a11y-ui review ISS-061: the move grip and two corners are buttons whose
// arrow keys move and resize the selection.
test('moves and resizes a selection with the arrow keys @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  const boxTool = page.getByRole('button', { name: 'Box selection' })
  await expect(boxTool).toHaveAttribute('aria-disabled', 'false', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const canvas = await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  if (canvas === null) throw new Error('No canvas')
  await boxTool.click()
  await page.mouse.move(canvas.x + canvas.width * 0.4, canvas.y + canvas.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(canvas.x + canvas.width * 0.6, canvas.y + canvas.height * 0.6, {
    steps: 8,
  })
  await page.mouse.up()
  await expect(page.getByRole('region', { name: 'ROI 1' })).toBeVisible()
  await expect.poll(() => linkValue(page, 'roi')).toMatch(/^box:/)
  const bounds = () =>
    (linkValue(page, 'roi') ?? '').replace(/^box:/, '').split(',').map(Number)
  const drawn = bounds()
  const toast = page.locator('.undo-toast')

  // Each handle button is a 24 px target (a11y-ui review ISS-179).
  for (const name of [
    'Move the selection',
    'Resize the selection from its top left corner',
    'Resize the selection from its bottom right corner',
  ]) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox()
    expect(box?.width, name).toBeGreaterThanOrEqual(24)
    expect(box?.height, name).toBeGreaterThanOrEqual(24)
  }

  const grip = page.getByRole('button', { name: 'Move the selection', exact: true })
  await grip.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(toast).toContainText('Moved ROI 1')
  await expect.poll(() => bounds()[0]).toBeGreaterThan(drawn[0] ?? 0)
  await expect(grip).toBeFocused()
  const moved = bounds()
  expect((moved[2] ?? 0) - (moved[0] ?? 0)).toBeCloseTo((drawn[2] ?? 0) - (drawn[0] ?? 0))

  const corner = page.getByRole('button', {
    name: 'Resize the selection from its bottom right corner',
  })
  await corner.focus()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(toast).toContainText('Resized ROI 1')
  await expect.poll(() => bounds()[3]).toBeGreaterThan(moved[3] ?? 0)
  expect(bounds().slice(0, 3)).toEqual(moved.slice(0, 3))
  await expect(corner).toBeFocused()
})

// The Cell card moves like a window: dragged by its title bar it leaves the
// stack for where it is dropped and stays inside the canvas; it folds to its
// header, and a double-click on the title bar puts it back.
test('moves, folds and docks the Cell card @cross-browser', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad#card=cell%3Acell-b')
  const cellCard = page.getByRole('region', { name: 'Cell', exact: true })
  await expect(cellCard).toContainText('n_genes', { timeout: H5AD_LOAD_TIMEOUT_MS })
  const canvas = await page.locator('.shell-canvas').boundingBox()
  const title = cellCard.getByRole('heading', { name: 'Cell', exact: true })
  if (canvas === null) throw new Error('No canvas')

  async function dragTitle(dx: number, dy: number) {
    const box = await title.boundingBox()
    if (box === null) throw new Error('No title')
    await page.mouse.move(box.x + 4, box.y + 4)
    await page.mouse.down()
    await page.mouse.move(box.x + 4 + dx, box.y + 4 + dy, { steps: 5 })
    await page.mouse.up()
  }
  const cardPlace = async () => {
    const box = await cellCard.boundingBox()
    if (box === null) throw new Error('No card')
    return { left: box.x - canvas.x, top: box.y - canvas.y, right: box.x + box.width }
  }

  // The fitted view, which the app writes to the link after it loads.
  await expect(page).toHaveURL(/[#&]view=/)
  const view = () => /[#&]view=([^&]*)/.exec(page.url())?.[1]
  const fitted = view()

  expect(await cardPlace()).toMatchObject({ left: 12, top: 12 })
  await dragTitle(300, 100)
  await expect.poll(cardPlace).toMatchObject({ left: 312, top: 112 })

  // Past the canvas's right edge (over the layer panel, as the pointer
  // must stay in the page) it stops 12 px inside it.
  await dragTitle(500, 0)
  await expect
    .poll(async () => (await cardPlace()).right)
    .toBe(canvas.x + canvas.width - 12)
  // Dragging the card did not pan the view.
  expect(view()).toBe(fitted)

  // One name whether the card is folded or not; aria-expanded gives the
  // state, and the expanded button is not filled as an open popover's is
  // (a11y-ui review ISS-026, ISS-027).
  const fold = cellCard.getByRole('button', { name: 'Cell details' })
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await page.mouse.move(0, 0)
  await expect(fold).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await fold.click()
  await expect(cellCard.getByText('n_genes')).toBeHidden()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await fold.click()
  await expect(cellCard.getByText('n_genes')).toBeVisible()

  await title.dblclick()
  await expect.poll(cardPlace).toMatchObject({ left: 12, top: 12 })
})

// Review tasks 1-5 (plan 15.5-D) with the keyboard alone: open a
// dataset, colour cells by a gene, show clusters and hide one, open a cell,
// and select a region and read its genes.
test('runs the first five review tasks with the keyboard alone @smoke', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/')

  // 1. Open a dataset from the start screen.
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await tabTo(page, start.getByLabel('Dataset or image URL'))
  await page.keyboard.type(new URL('/h5ad-smoke.h5ad', page.url()).href)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  // 2. Colour cells by a gene, which the legend then names.
  const cells = page
    .getByRole('complementary', { name: 'Layers' })
    .getByRole('region', { name: /^Cells/ })
  await tabTo(page, cells.getByLabel('Gene selection'))
  await page.keyboard.type('Gad')
  await tabTo(page, cells.getByRole('button', { name: 'Gad1', exact: true }))
  await page.keyboard.press('Enter')
  const legend = page.getByRole('region', { name: 'Legend' })
  await expect(legend).toContainText('Gad1', { timeout: H5AD_LOAD_TIMEOUT_MS })

  // 3. Show the clusters, then hide one from the legend.
  await tabTo(page, cells.getByLabel('Annotation set'))
  await page.keyboard.type('cluster')
  await tabTo(page, cells.getByRole('button', { name: 'Load Annotations' }))
  await page.keyboard.press('Enter')
  const clusterA = legend.getByRole('checkbox', { name: /^A, / })
  await expect(clusterA).toBeChecked({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await tabTo(page, clusterA)
  await page.keyboard.press('Space')
  await expect(clusterA).not.toBeChecked()

  // 4. Open a cell: the skip link moves to the view without changing the
  // address, which would reload the page; Enter then opens the cell at the
  // centre of the view. Zoom out until one is there.
  const canvas = page.getByRole('img', { name: 'Spatial viewer canvas area' })
  await page.getByRole('link', { name: 'Skip To Spatial View' }).focus()
  await page.keyboard.press('Enter')
  await expect(canvas).toBeFocused()
  expect(page.url()).not.toContain('viewer-heading')
  const cellCard = page.getByRole('region', { name: 'Cell', exact: true })
  for (let step = 0; step < 8 && !(await cellCard.isVisible()); step += 1) {
    await page.keyboard.press('Enter')
    if (!(await cellCard.isVisible())) await page.keyboard.press('-')
  }
  await expect(cellCard).toContainText('n_genes')

  // 5. Select the view with the Box tool and read its genes.
  await expect(canvas).toBeFocused()
  await page.keyboard.press('r')
  await expect(page.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.keyboard.press('Enter')
  const selection = page.getByRole('region', { name: 'ROI 1' })
  await expect(selection.getByLabel('ROI gene distribution')).toContainText('Gad1', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page.getByRole('button', { name: 'Pan', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  // The cards, too, have nothing for axe to find.
  const findings: AxeFindings = new Map()
  await collectAxeFindings(page, 'keyboard tasks, Cell and Selection cards', findings)
  expect([...findings.keys()]).toEqual([])
})

// a11y-ui review ISS-104: Measure takes a click at each end, and Enter at
// each end on the focused view, as well as a drag; the length is said.
test('measures a distance by two clicks and by Enter at each end @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await start
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).href)
  await start.getByLabel('Dataset or image URL').press('Enter')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  await page.getByRole('button', { name: 'Measure' }).click()
  const canvas = page.getByRole('img', { name: 'Spatial viewer canvas area' })
  const box = await canvas.boundingBox()
  if (box === null) throw new Error('The view has no box')
  const centreX = box.x + box.width / 2
  const centreY = box.y + box.height / 2
  const label = page.locator('.measurement-label')
  const announcer = page.locator('#app-announcer')

  // The first click places one end, and the line follows the pointer.
  await page.mouse.click(centreX - 80, centreY)
  await page.mouse.move(centreX, centreY + 20)
  await expect(label).toHaveClass(/is-draft/)
  await page.mouse.click(centreX + 80, centreY)
  await expect(label).not.toHaveClass(/is-draft/)
  await expect(label).toHaveText(/^\d/)
  await expect(announcer).toHaveText(`Measured ${await label.textContent()}.`)

  // Enter at the crosshair places each end; the arrow keys move the view.
  await page.getByRole('link', { name: 'Skip To Spatial View' }).focus()
  await page.keyboard.press('Enter')
  await expect(canvas).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(announcer).toHaveText(
    'First end placed. Move the view to the other end and press Enter.',
  )
  await expect(label).toHaveClass(/is-draft/)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(label).not.toHaveClass(/is-draft/)
  await expect(announcer).toHaveText(`Measured ${await label.textContent()}.`)
})

// a11y-ui review ISS-079, ISS-115, ISS-116, ISS-117: the gene scale's low
// end reaches 3:1 against the legend, and the key draws the map opaque.
test('starts the legend gene scale 3:1 against the legend @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await start
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).href)
  await start.getByLabel('Dataset or image URL').press('Enter')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const cells = page
    .getByRole('complementary', { name: 'Layers' })
    .getByRole('region', { name: /^Cells/ })
  await cells.getByLabel('Gene selection').fill('Gad')
  await cells.getByRole('button', { name: 'Gad1', exact: true }).click()
  const legend = page.getByRole('region', { name: 'Legend' })
  const gradient = legend.locator('.viewer-legend-gradient').first()
  await expect(gradient).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })

  const { image, background } = await gradient.evaluate((element) => {
    let surface: Element | null = element
    let colour = 'rgba(0, 0, 0, 0)'
    while (surface !== null && /rgba\(.*, 0\)$|transparent/.test(colour)) {
      colour = getComputedStyle(surface).backgroundColor
      surface = surface.parentElement
    }
    return { image: getComputedStyle(element).backgroundImage, background: colour }
  })
  expect(image).not.toContain('rgba(')
  const channels = (css: string) =>
    (/rgba?\(([^)]*)\)/.exec(css)?.[1] ?? '').split(',').map((part) => Number(part))
  const luminance = ([red = 0, green = 0, blue = 0]: number[]) => {
    const linear = (value: number) => {
      const channel = value / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
  }
  const low = luminance(channels(image))
  const surface = luminance(channels(background))
  const ratio = (Math.max(low, surface) + 0.05) / (Math.min(low, surface) + 0.05)
  expect(ratio).toBeGreaterThanOrEqual(3)
})

// a11y-ui review ISS-099: at 1024 px a section shown beside keeps its whole
// name in its header, which wraps where the name and buttons do not fit.
test('keeps the whole name of a section beside the open one in its header @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1024, height: 768 })
  await routeTinyH5adFixture(page, '/control-section.h5ad')
  await routeTinyH5adFixture(page, '/treated-section.h5ad')
  await page.route('**/long-names.json', (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        version: 1,
        name: 'Long names',
        datasets: [
          {
            dataset: new URL('/control-section.h5ad', baseURL).toString(),
            name: 'Control section 1',
          },
          {
            dataset: new URL('/treated-section.h5ad', baseURL).toString(),
            name: 'Treated section 2, registered',
          },
        ],
      }),
    }),
  )
  const link = new URLSearchParams({
    collection: new URL('/long-names.json', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(
    bar.getByRole('button', { name: 'Control section 1', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await bar
    .getByRole('button', { name: 'Show Treated section 2, registered beside' })
    .click()

  const panel = page.getByRole('region', { name: 'Treated section 2, registered' })
  const name = panel.locator('.viewer-tile-name')
  await expect(name).toHaveText('Treated section 2, registered')
  await expect(panel.getByRole('button', { name: /^Close / })).toBeVisible()
  const sizes = await name.evaluate((element) => ({
    client: element.clientWidth,
    scroll: element.scrollWidth,
  }))
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client)
  // The main view's pill names it as the collection does.
  await expect(page.locator('.viewer-main-tile > .viewer-tile-header')).toHaveText(
    'Control section 1',
  )
})

// a11y-ui review ISS-080, ISS-085: Enter with nothing at the centre says so,
// and Shift+Enter says when no transcript is there.
test('says when Enter or Shift+Enter finds nothing at the centre of the view @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  const canvas = page.getByRole('img', { name: 'Spatial viewer canvas area' })
  await expect(page.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
    'aria-disabled',
    'false',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await page.getByRole('link', { name: 'Skip To Spatial View' }).focus()
  await page.keyboard.press('Enter')
  await expect(canvas).toBeFocused()
  // Well to the left of the cells.
  for (let step = 0; step < 8; step += 1) await page.keyboard.press('ArrowLeft')
  const announcer = page.locator('#app-announcer')
  await page.keyboard.press('Enter')
  await expect(announcer).toHaveText(
    'Nothing at the centre of the view. Pan with the arrow keys, or zoom out with minus.',
  )
  await page.keyboard.press('Shift+Enter')
  await expect(announcer).toHaveText('No transcript at the centre of the view.')
})

// Behind the start screen the Layers panel is inert (a11y-ui review
// ISS-049), so the transcript controls' defaults are checked in App.test.tsx.
test('lists the transcript overlay in the Layers panel behind the start screen @smoke', async ({
  page,
}) => {
  await page.goto('/')

  const layers = page.getByRole('complementary', { name: 'Layers' })
  await expect(layers.getByRole('button', { name: /^Transcripts/ })).toBeVisible()
  await expect(layers).toHaveAttribute('inert', '')
})

test('loads a local H5AD fixture with obs tracks and gene expression @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)

  await routeTinyH5adFixture(page)
  await page.goto('/')

  const fixtureUrl = new URL('/h5ad-smoke.h5ad', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(fixtureUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(
    page.getByRole('img', { name: 'Spatial viewer canvas area' }),
  ).toBeVisible()

  await expect(
    page
      .getByRole('complementary', { name: 'Layers' })
      .getByRole('button', { name: /^Transcripts/ }),
  ).toHaveCount(0)

  // H5AD loads with the annotation set on None; categorical obs columns are
  // listed as annotation sets and only load on request.
  const genesPanel = await openControls(page, 'genes')
  await expect(
    genesPanel.getByRole('button', { name: 'Actb', exact: true }),
  ).toBeVisible()
  await expect(genesPanel.getByLabel('Cell color')).toHaveValue('transcript-count')

  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    '3 of 4 cells have Actb',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  const annotationsPanel = await openControls(page, 'clusters')
  await expect(annotationsPanel.getByLabel('Annotation set')).toHaveValue('none')
  await annotationsPanel.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await annotationsPanel.getByRole('button', { name: 'Load Annotations' }).click()
  // One list per set: the set is a heading and labels drop its prefix.
  const loadedAnnotations = annotationsPanel.getByRole('region', {
    name: 'cluster labels',
  })
  await expect(loadedAnnotations).toContainText('A', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(loadedAnnotations).toContainText('B')

  await openControls(page, 'color-by')
  await expect(genesPanel.getByLabel('Cell color')).toHaveValue('annotations')

  // Numeric obs columns are listed as Metadata tracks; values load on selection.
  await genesPanel.getByLabel('Cell color').selectOption('metadata')
  await expect(genesPanel.getByLabel('Metadata track', { exact: true })).toHaveValue(
    'h5ad:n-genes',
  )
  await expect(genesPanel.getByLabel('Metadata track', { exact: true })).toContainText(
    'score',
  )

  // The window's first open loads the UMAP (a11y-ui review ISS-160).
  const cellPanel = await openControls(page, 'embedding')
  await expect(cellPanel.getByRole('combobox', { name: 'Embedding view' })).toContainText(
    'UMAP',
    {
      timeout: H5AD_LOAD_TIMEOUT_MS,
    },
  )
  await expect(cellPanel.getByRole('combobox', { name: 'Embedding view' })).toContainText(
    'PCA',
  )
  await expect(
    cellPanel.getByRole('img', { name: 'UMAP embedding, 4 cells' }),
  ).toBeVisible()

  // A second load, held at its first request, is cancelled from the loading
  // list. Its log entry's title holds "open dataset", which the dataset
  // menu's button must not be confused with.
  let releasePending = () => {}
  const pendingReleased = new Promise<void>((resolve) => {
    releasePending = resolve
  })
  await page.route('**/h5ad-pending.h5ad', async (route) => {
    await pendingReleased
    await route.abort().catch(() => {})
  })
  const openForm = await openControls(page, 'open-dataset')
  await openForm
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-pending.h5ad', page.url()).toString())
  await openForm.getByRole('button', { name: 'Load Dataset' }).click()
  const loading = page.getByRole('status', { name: 'Active loading tasks' })
  await expect(loading).toContainText('h5ad-pending.h5ad')
  await loading.getByRole('button', { name: 'Cancel loading dataset' }).click()
  releasePending()

  await expectLogEntry(
    page,
    /^Cancelled loading h5ad-pending\.h5ad; the open dataset stays$/,
  )
  const info = await openControls(page, 'dataset-info')
  await expect(info).toContainText('h5ad-smoke.h5ad')
})

// No focus ring in the layer sections or the Cell Query window is cut off by
// the box that scrolls it (a11y-ui review ISS-001).
// a11y-ui review ISS-158, ISS-168, ISS-169: the ROI card's actions are
// secondary buttons, the Cell card's search field has the shared look, and
// share bars are one accent fill, not danger to warning.
test('draws the card buttons, the gene search and the share bars in the shared styles @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad#card=cell%3Acell-b')
  const cellCard = page.getByRole('region', { name: 'Cell', exact: true })
  await expect(cellCard).toContainText('n_genes', { timeout: H5AD_LOAD_TIMEOUT_MS })
  const accent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  )
  const fill = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((bar) => {
        const style = getComputedStyle(bar, '::before')
        return { image: style.backgroundImage, colour: style.backgroundColor }
      })
  const accentRgb = await page.evaluate((hex) => {
    const probe = document.createElement('i')
    probe.style.color = hex
    document.body.append(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  }, accent)

  const search = cellCard.getByRole('searchbox', { name: 'Gene filter' })
  await expect(search).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const field = await search.evaluate((input) => {
    const style = getComputedStyle(input)
    return {
      height: input.getBoundingClientRect().height,
      radius: style.borderTopLeftRadius,
      border: style.borderTopStyle,
    }
  })
  expect(field.height).toBeGreaterThanOrEqual(28)
  expect(field).toMatchObject({ radius: '6px', border: 'solid' })
  expect(await fill('.cell-expression-bar')).toEqual({ image: 'none', colour: accentRgb })

  await cellCard.getByRole('button', { name: /^Clear selected cell/ }).click()
  await expect(cellCard).toHaveCount(0)
  await page.getByRole('button', { name: 'Box selection' }).click()
  const canvasBox = await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  if (canvasBox === null) throw new Error('No canvas')
  // Round the top two cells.
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.35, canvasBox.y + 200)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.62, canvasBox.y + 320, {
    steps: 10,
  })
  await page.mouse.up()
  const roiCard = page.getByRole('region', { name: 'ROI 1' })
  const save = roiCard.getByRole('button', { name: 'Save Selection' })
  const exportGeoJson = roiCard.getByRole('button', { name: 'Export GeoJSON' })
  await expect(exportGeoJson).toBeVisible()
  const look = (button: Locator) =>
    button.evaluate((element) => {
      const style = getComputedStyle(element)
      return { background: style.backgroundColor, border: style.borderTopColor }
    })
  expect(await look(exportGeoJson)).toEqual(await look(save))
  await expect(roiCard.locator('.roi-gene-bar').first()).toBeAttached({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  expect(await fill('.roi-gene-bar')).toEqual({ image: 'none', colour: accentRgb })
})

// a11y-ui review ISS-140, ISS-141: a drawn region is a selection, and the
// floating views are windows.
// a11y-ui review ISS-047, ISS-086, ISS-156, ISS-159, ISS-174: a window a link
// opens leaves focus at the top, the gene list is one Tab stop moved through
// by key, the gene line says how many cells have the gene, the name's tip is
// the whole name, and Share says what the link holds until the next key.
test('leaves a linked window unfocused, moves through genes by key and says what a shared link holds @smoke @cross-browser', async ({
  page,
  browserName,
}) => {
  // Chromium's clipboard takes a copy only with the permission.
  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  }
  await routeTinyH5adFixture(page)
  await page.goto('/#xv=2&dataset=%2Fh5ad-smoke.h5ad&panel=cells,plots')
  // Before the Log opens, which takes focus.
  const closePlots = page.getByRole('button', { name: 'Close plots' })
  await expect(closePlots).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(closePlots).not.toBeFocused()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page.locator('.shell-dataset-name > span')).toHaveAttribute(
    'title',
    /h5ad-smoke/,
  )
  await closePlots.click()

  const genesPanel = await openControls(page, 'genes')
  const options = genesPanel.getByRole('list', { name: 'Gene options' })
  const buttons = options.getByRole('button')
  await expect(buttons).toHaveCount(3)
  await expect(options.locator('button[tabindex="0"]')).toHaveCount(1)
  await buttons.first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(buttons.nth(1)).toBeFocused()
  await page.keyboard.press('End')
  await expect(buttons.nth(2)).toBeFocused()
  await page.keyboard.press('Home')
  await expect(buttons.nth(0)).toBeFocused()

  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    '3 of 4 cells have Actb',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  await page.getByRole('button', { name: 'Share' }).click()
  const status = page.locator('.shell-share-status')
  await expect(status).toContainText(/Link copied: .*genes/)
  await page.waitForTimeout(3_000)
  await expect(status).toContainText(/Link copied: .*genes/)
  await page.keyboard.press('Shift')
  await expect(status).toBeEmpty()
})

test('names a drawn region a selection and the floating views windows @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await openControls(page, 'plots')
  await expect(
    page.getByRole('group', { name: 'Panels' }).getByRole('button', { name: 'Plots' }),
  ).toHaveAttribute('title', /Hide the plots window/)
  await expect(page.getByRole('button', { name: 'Move the plots window' })).toBeVisible()
  await page.getByRole('button', { name: 'Close plots' }).click()

  await page.getByRole('button', { name: 'Box selection' }).click()
  const canvasBox = await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  if (canvasBox === null) throw new Error('No canvas')
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.47, canvasBox.y + 200)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.66, canvasBox.y + 320, {
    steps: 10,
  })
  await page.mouse.up()
  const card = page.getByRole('region', { name: 'ROI 1' })
  await expect(card.getByRole('button', { name: 'Save Selection' })).toBeVisible()
  await expect(card.getByRole('textbox', { name: 'Selection name' })).toHaveValue('ROI 1')
  await expect(card).toContainText('Top genes in selection')
})

// a11y-ui review ISS-072, ISS-161: a gene set's name comes before Save Set,
// and Clear conditions removes every Cell Query condition, with Undo.
test('names a gene set before saving it, and clears the query conditions with Undo @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  const setName = genesPanel.getByRole('textbox', { name: 'Set name' })
  const saveSet = genesPanel.getByRole('button', { name: 'Save Set' })
  expect(
    await setName.evaluate(
      (field, button) =>
        (field.compareDocumentPosition(button as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
      await saveSet.elementHandle(),
    ),
  ).toBe(true)

  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'Actb' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(query.getByText(/of 4 cells match/)).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await query.getByRole('button', { name: 'Clear conditions' }).click()
  await expect(query.getByText(/of 4 cells match/)).toHaveCount(0)
  await expect(page.getByText('Cleared 1 condition')).toBeVisible()
  await page.getByRole('button', { name: /^Undo/ }).click()
  await expect(query.getByText(/of 4 cells match/)).toBeVisible()
})

// a11y-ui review ISS-160, ISS-170: the Embedding window loads the plot the
// first time it opens, and draws its counts in the text colour, keeping the
// accent for what acts.
test('loads the embedding on first open and draws its counts as text @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const embedding = await openControls(page, 'embedding')
  await expect(
    embedding.getByRole('img', { name: 'UMAP embedding, 4 cells' }),
  ).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const counts = embedding.getByRole('definition')
  await expect(counts.first()).toHaveText('4')
  const textColour = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--text-1)'
    document.body.append(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  })
  for (const count of await counts.all()) {
    await expect(count).toHaveCSS('color', textColour)
  }
})

// a11y-ui review ISS-157: the loading list sits above the legend, which
// keeps its place, rather than over its lower half.
test('keeps the loading list above the legend @smoke @cross-browser', async ({
  page,
}) => {
  await routeTinyH5adFixture(page)
  // A host that never answers, so the second load stays in the list.
  await page.route('**/never-answers.h5ad', () => undefined)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
  const legend = page.getByRole('region', { name: 'Legend' })
  await expect(legend.getByText('Actb')).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const before = await legend.boundingBox()
  const form = await openControls(page, 'open-dataset')
  await form
    .getByLabel('Dataset or image URL')
    .fill(new URL('/never-answers.h5ad', page.url()).toString())
  await form.getByRole('button', { name: 'Load Dataset' }).click()
  await page.keyboard.press('Escape')
  const loading = page.getByRole('status', { name: 'Active loading tasks' })
  await expect(loading).toBeVisible()

  const list = await loading.boundingBox()
  const after = await legend.boundingBox()
  if (before === null || list === null || after === null) throw new Error('Not drawn')
  expect(after).toEqual(before)
  expect(list.y + list.height).toBeLessThanOrEqual(after.y)
})

// a11y-ui review ISS-163: on a phone a toast rises above the legend and the
// zoom buttons over the scale bar rather than cover them.
test('raises a toast above the legend and the zoom buttons on a phone @smoke @cross-browser', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await routeTinyH5adFixture(page)
  await page.route('**/missing-dataset.h5ad', (route) =>
    route.fulfill({
      status: 404,
      body: '',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  )
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const form = await openControls(page, 'open-dataset')
  await form
    .getByLabel('Dataset or image URL')
    .fill(new URL('/missing-dataset.h5ad', page.url()).toString())
  await form.getByRole('button', { name: 'Load Dataset' }).click()
  const toast = page.locator('.dataset-load-toast')
  await expect(toast).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await page.keyboard.press('Escape')

  const box = async (locator: Locator) => {
    const found = await locator.boundingBox()
    if (found === null) throw new Error('Not drawn')
    return found
  }
  await expect
    .poll(async () => {
      const toastBox = await box(toast)
      const covered: string[] = []
      for (const [name, locator] of [
        ['legend', page.getByRole('region', { name: 'Legend' })],
        ['zoom in', page.getByRole('button', { name: /^Zoom in/ })],
        ['scale bar', page.getByRole('img', { name: /^Scale bar/ })],
      ] as const) {
        const other = await box(locator)
        if (
          toastBox.y < other.y + other.height &&
          other.y < toastBox.y + toastBox.height &&
          toastBox.x < other.x + other.width &&
          other.x < toastBox.x + toastBox.width
        ) {
          covered.push(name)
        }
      }
      return covered
    })
    .toEqual([])
})

// a11y-ui review ISS-048, ISS-054, ISS-113, ISS-114: the top bar is the
// banner and the body the main landmark, the scale bar and minimap are
// named pictures, and the focused view's ring is drawn over its canvases.
test('names the landmarks, the scale bar and the minimap, and rings the focused view @smoke @cross-browser', async ({
  browserName,
  page,
}) => {
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page.getByRole('banner')).toHaveCount(1)
  await expect(
    page.getByRole('banner').getByRole('button', { name: /^Dataset info/ }),
  ).toBeVisible()
  await expect(page.getByRole('main')).toHaveCount(1)
  await expect(
    page.getByRole('main').getByRole('complementary', { name: 'Layers' }),
  ).toBeVisible()
  await expect(page.getByRole('img', { name: /^Scale bar \d/ })).toBeVisible()
  await expect(
    page.getByRole('img', {
      name: 'Overview of the whole dataset; the box is the view. The arrow keys on the view move it.',
    }),
  ).toBeVisible()

  // Programmatic focus shows the ring in Chromium only (Firefox and WebKit
  // keep :focus-visible for keyboard focus).
  if (browserName === 'chromium') {
    const frame = page.getByRole('img', { name: 'Spatial viewer canvas area' })
    await frame.focus()
    await page.keyboard.press('ArrowLeft')
    const ring = await frame.evaluate((element) => {
      const style = getComputedStyle(element, '::after')
      return { width: style.borderTopWidth, zIndex: style.zIndex }
    })
    expect(ring).toEqual({ width: '3px', zIndex: '6' })
  }
})

// a11y-ui review ISS-053, ISS-065, ISS-098: with the text at 200 % the
// Layers labels and summaries are not cut, a class's count and share do not
// overlap, and the Screenshot Background segments hold their labels.
test('lays the Layers panel and Screenshot out at 200 percent text @smoke @cross-browser', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  // Verdana: about as wide as Linux CI's DejaVu Sans, which macOS's fonts
  // hide overflows from.
  await page.addStyleTag({
    content:
      "html { font-size: 200% !important; } body, body * { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }",
  })
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  const rows = clusters.locator('.annotation-set-row')
  await expect(rows.first()).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })

  // Text wider than its box is cut; a count over a share is unreadable.
  const cut = (locator: Locator) =>
    locator.evaluateAll((elements) =>
      elements
        .filter((element) => {
          const range = document.createRange()
          range.selectNodeContents(element)
          return (
            range.getBoundingClientRect().width >
              element.getBoundingClientRect().width + 0.5 ||
            element.scrollHeight > element.clientHeight + 1
          )
        })
        .map((element) => element.textContent),
    )
  // Measured from here: Firefox's page crashed measuring these rows (which
  // skip layout out of view) in the page.
  for (const row of await rows.all()) {
    const count = await row.locator('strong').boundingBox()
    const share = await row.locator('small').boundingBox()
    if (count === null || share === null) throw new Error('No count or share')
    expect(count.x + count.width).toBeLessThanOrEqual(share.x)
  }
  const layers = page.getByRole('complementary', { name: 'Layers' })
  expect(await cut(layers.locator('.boundary-layer-toggles span'))).toEqual([])
  expect(await cut(layers.locator('.shell-layer-section-summary'))).toEqual([])

  await page.getByRole('button', { name: 'Screenshot' }).click()
  const background = page.getByRole('group', { name: 'Background' })
  await expect(background).toBeVisible()
  expect(
    await background
      .getByRole('button')
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => button.scrollWidth > button.clientWidth + 1)
          .map((button) => button.textContent),
      ),
  ).toEqual([])
})

// a11y-ui review ISS-049, ISS-088, ISS-155: on the start screen the Layers
// panel is inert, a skip link reaches the examples, and Load Dataset keeps
// its place while an address is typed.
test('keeps the start screen tab order short and Load Dataset in place @smoke @cross-browser', async ({
  page,
}) => {
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await expect(start.getByLabel('Dataset or image URL')).toBeVisible()
  await expect(page.locator('aside[aria-label="Layers"]')).toHaveAttribute('inert', '')

  const skip = start.getByRole('link', { name: 'Skip To Examples' })
  // While focused the link shows whole, over the start screen and not under
  // the top bar, on a wide screen and a phone (a11y-ui review ISS-177).
  const seen = () =>
    skip.evaluate((link) => {
      const box = link.getBoundingClientRect()
      return [
        [box.left + box.width / 2, box.top + box.height / 2],
        [box.left + 2, box.top + 2],
        [box.right - 2, box.bottom - 2],
      ].every(([x = 0, y = 0]) => link.contains(document.elementFromPoint(x, y)))
    })
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await skip.focus()
    await expect.poll(seen, { message: `at ${String(width)} px` }).toBe(true)
  }
  await page.keyboard.press('Enter')
  await expect(start.getByRole('heading', { name: 'Examples' })).toBeFocused()

  const load = start.getByRole('button', { name: 'Load Dataset' })
  const browseFile = start.getByRole('button', { name: 'Browse File' })
  await expect(browseFile).toBeDisabled()
  const before = await load.boundingBox()
  await start
    .getByLabel('Dataset or image URL')
    .fill('https://example.org/run/cells.h5ad')
  await expect(browseFile).toBeEnabled()
  expect((await load.boundingBox())?.width).toBe(before?.width)
})

// a11y-ui review ISS-166: on a phone the loading card keeps its task's
// label whole, and the file name gives way first.
test('keeps the loading task label whole on a phone @smoke @cross-browser', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // A host that never answers, so the load stays in the list.
  await page.route(
    '**/a-dataset-with-a-long-file-name-for-the-card.h5ad',
    () => undefined,
  )
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await start
    .getByLabel('Dataset or image URL')
    .fill(
      new URL(
        '/a-dataset-with-a-long-file-name-for-the-card.h5ad',
        page.url(),
      ).toString(),
    )
  await start.getByRole('button', { name: 'Load Dataset' }).click()
  const card = page.getByRole('status', { name: 'Active loading tasks' })
  const label = card.locator('.loading-indicator-primary .loading-task-label')
  await expect(card.locator('.loading-indicator-primary small')).toBeVisible({
    timeout: 20_000,
  })
  // The text's own width, as scrollWidth rounds away a cut of a fraction
  // of a pixel, which still draws an ellipsis.
  await expect
    .poll(() =>
      label.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return range.getBoundingClientRect().width - element.getBoundingClientRect().width
      }),
    )
    .toBeLessThanOrEqual(0)
})

test('says what to correct when a start-screen load fails, tied to the address @smoke @cross-browser', async ({
  page,
}) => {
  await page.route('**/not-a-dataset.h5ad', (route) =>
    route.fulfill({
      status: 200,
      body: 'This is a text file, not an H5AD.',
      headers: { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' },
    }),
  )
  await page.route('**/missing-dataset.h5ad', (route) =>
    route.fulfill({
      status: 404,
      body: '',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  )
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  const address = start.getByLabel('Dataset or image URL')

  // A file that is not HDF5: no "Retry", and the field is tied to the error
  // (ISS-040, ISS-042).
  await address.fill(new URL('/not-a-dataset.h5ad', page.url()).toString())
  await page.keyboard.press('Enter')
  const alert = start.getByRole('alert')
  await expect(alert).toContainText('Not an HDF5 file', { timeout: 30_000 })
  await expect(alert).toContainText('.h5ad or .h5 file itself')
  await expect(alert).not.toContainText(/retry/i)
  await expect(address).toHaveAttribute('aria-invalid', 'true')
  await expect(address).toHaveAccessibleDescription(/^Not an HDF5 file/)

  // A missing file is named as typed (ISS-039).
  await address.fill(new URL('/missing-dataset.h5ad', page.url()).toString())
  await expect(address).not.toHaveAttribute('aria-invalid')
  await page.keyboard.press('Enter')
  await expect(alert).toContainText(
    'missing-dataset.h5ad was not found at this address.',
    { timeout: 30_000 },
  )
  await expect(address).toHaveAttribute('aria-invalid', 'true')

  // A host that answers every address with its own page names the address
  // typed, not a file looked for under it (ISS-136).
  await page.route('**/typo-dataset.h5ab**', (route) =>
    route.fulfill({
      status: 200,
      body: '<!doctype html><title>Home</title>',
      headers: { 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': '*' },
    }),
  )
  const typo = new URL('/typo-dataset.h5ab', page.url()).toString()
  await address.fill(typo)
  await page.keyboard.press('Enter')
  await expect(alert).toContainText('Web page, not a dataset file', { timeout: 30_000 })
  await expect(alert).toContainText(`The host answered ${typo} with a web page`)
  await expect(alert).not.toContainText('cells.parquet')
})

test('keeps window grips, class checkboxes and the legend 24 px targets at 320 px @smoke @cross-browser', async ({
  page,
  browserName,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 320, height: 640 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  // axe's target-size rule stops the page in Firefox (a11y-ui review JT-019).
  const targetSize = async () =>
    browserName === 'firefox'
      ? []
      : (await new AxeBuilder({ page }).withRules(['target-size']).analyze()).violations
          .flatMap((violation) => violation.nodes)
          .map((node) => `${node.target.join(' ')}: ${node.failureSummary ?? ''}`)

  // The Plots window and its grip, over the clusters' legend (ISS-045).
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  await expect(page.locator('.viewer-legend-categories input')).toHaveCount(2, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genes = await openControls(page, 'genes')
  await genes.getByRole('button', { name: 'Actb', exact: true }).click()
  const plots = await openControls(page, 'plots')
  await expect(
    plots.getByRole('button', { name: 'Resize the plots window' }),
  ).toBeVisible()
  const grip = await plots
    .getByRole('button', { name: 'Resize the plots window' })
    .boundingBox()
  expect([grip?.width, grip?.height]).toEqual([24, 24])
  expect(await targetSize()).toEqual([])

  // The Cell Query window's class checkboxes (ISS-071).
  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'cluster (2)' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(query.locator('.cell-query-class-list input').first()).toBeVisible()
  for (const row of await query.locator('.cell-query-class-list .ui-checkbox').all()) {
    expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(24)
  }
  expect(await targetSize()).toEqual([])
})

test('draws a focused map control over the window that covers it @smoke @cross-browser', async ({
  page,
  browserName,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 320, height: 568 })
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  await expect(page.locator('.viewer-legend-categories input')).toHaveCount(2, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await openControls(page, 'plots')
  const atCentre = (control: Locator) =>
    control.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const top = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      )
      return top === null
        ? 'nothing'
        : top === element || element.contains(top)
          ? 'control'
          : top.closest('.shell-floating') === null
            ? 'other'
            : 'window'
    })

  // The window covers the map controls at this size.
  const controls = [
    page.getByRole('button', { name: 'Zoom out (−)' }),
    page.getByRole('button', { name: 'Zoom in (+)' }),
    page.getByRole('button', { name: /^Fit to view/ }),
    page.locator('.viewer-legend-toggle'),
    page.locator('.viewer-legend-categories input').first(),
  ]
  const before = await Promise.all(controls.map(atCentre))
  expect(before.filter((where) => where === 'window').length).toBeGreaterThan(2)

  // Reached by the keyboard, from the window (Safari moves to buttons with
  // Option-Tab), each is drawn over it (ISS-067).
  await page.getByRole('button', { name: /^Close plots/ }).focus()
  const key = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
  for (const control of controls) {
    for (let presses = 0; presses < 80; presses += 1) {
      if (await control.evaluate((element) => element === document.activeElement)) break
      await page.keyboard.press(key)
    }
    await expect(control).toBeFocused()
    expect(await atCentre(control), String(control)).toBe('control')
  }
})

test('announces what a gene search found, and says why it found nothing @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const genes = await openControls(page, 'genes')
  const search = genes.getByLabel('Gene selection')

  // A polite status says the result once typing pauses (ISS-075).
  await search.fill('gad')
  await expect(genes.getByRole('status').filter({ hasText: /^1 gene$/ })).toBeAttached()
  await search.fill('zzz9')
  await expect(genes.getByText('No gene named zzz9.', { exact: true })).toBeVisible()
  await expect(
    genes.getByRole('status').filter({ hasText: /^No gene named zzz9\.$/ }),
  ).toBeAttached()
})

test('keeps focus as Save PNG, Preview size and Close Collection leave or turn off @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  const focusOnPage = () => page.evaluate(() => document.activeElement === document.body)

  // The Screenshot form arrives focused on its first control, and Save PNG
  // hands focus to Cancel and gets it back (ISS-097, ISS-091).
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const screenshotButton = page.getByRole('button', { name: 'Screenshot' })
  await screenshotButton.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', {
    name: 'Screenshot',
  })
  const save = dialog.getByRole('button', { name: 'Save PNG' })
  await expect(save).toBeVisible()
  await expect
    .poll(() =>
      dialog.evaluate(
        (panel) =>
          panel !== document.activeElement && panel.contains(document.activeElement),
      ),
    )
    .toBe(true)
  await save.focus()
  const download = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  await download
  await expect(dialog.locator('.shell-screenshot-saved')).toHaveText(/^Saved /)
  await expect(save).toBeFocused()
  await page.keyboard.press('Escape')

  // Escape from Preview size, which goes with the grid, focuses Expand; Close
  // Collection, which takes the bar away, leaves focus on the page's next
  // control (ISS-090).
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  await page.goto(
    `/#${new URLSearchParams({ collection: new URL('/sections-3d.h5ad', baseURL).toString() }).toString()}`,
  )
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  if (
    (await bar.getByRole('button', { name: 'Previews' }).getAttribute('aria-pressed')) !==
    'true'
  ) {
    await bar.getByRole('button', { name: 'Previews' }).click()
  }
  await bar.getByRole('button', { name: 'Expand collection' }).click()
  const size = bar.getByRole('slider', { name: 'Preview size' })
  await size.focus()
  await page.keyboard.press('Escape')
  await expect(size).toHaveCount(0)
  await expect(bar.getByRole('button', { name: 'Expand collection' })).toBeFocused()

  await bar.getByRole('button', { name: 'Close Collection' }).focus()
  await page.keyboard.press('Enter')
  await expect(bar).toHaveCount(0)
  await expect.poll(focusOnPage).toBe(false)
})

test('says each status change in one live line: examples, Screenshot and exports @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  // Examples that cannot be loaded are said by a status line that was there
  // first, its text changed (ISS-050).
  await failExamplesIndex(page)
  await routeTinyH5adFixture(page)
  await page.goto('/')
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await expect(start.getByRole('status')).toContainText("Examples couldn't be loaded")

  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  // Screenshot: one status line from the start, saying the save; reopened,
  // the popover forgets it (ISS-092, ISS-139).
  const screenshotButton = page.getByRole('button', { name: 'Screenshot' })
  await screenshotButton.click()
  const dialog = page.getByRole('dialog', {
    name: 'Screenshot',
  })
  const status = dialog.getByRole('status')
  await expect(status).toHaveText('')
  await status.evaluate((element) => {
    ;(window as unknown as { screenshotStatus?: Element }).screenshotStatus = element
  })
  const shot = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save PNG' }).click()
  await shot
  await expect(status).toHaveText(/^Saved .+\.png\.$/)
  expect(
    await status.evaluate(
      (element) =>
        element ===
        (window as unknown as { screenshotStatus?: Element }).screenshotStatus,
    ),
  ).toBe(true)
  await page.keyboard.press('Escape')
  await screenshotButton.click()
  await expect(dialog.getByRole('status')).toHaveText('')
  await expect(dialog.getByText(/^Saved /)).toHaveCount(0)
  await page.keyboard.press('Escape')

  // An export is said in the page's status line (ISS-093).
  const genes = await openControls(page, 'genes')
  await genes.getByRole('button', { name: 'Actb', exact: true }).click()
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'cluster' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  const plots = await openControls(page, 'plots')
  await expect(plots.getByRole('img', { name: /^Dot plot of Actb/ })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const csv = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export CSV' }).click()
  const name = (await csv).suggestedFilename()
  await expect(page.locator('#app-announcer')).toHaveText(`Saved ${name}.`)
})

test('closes the collection grid on Escape from the page and on Show beside @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  await page.goto(
    `/#${new URLSearchParams({ collection: new URL('/sections-3d.h5ad', baseURL).toString() }).toString()}`,
  )
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  if (
    (await bar.getByRole('button', { name: 'Previews' }).getAttribute('aria-pressed')) !==
    'true'
  ) {
    await bar.getByRole('button', { name: 'Previews' }).click()
  }

  // Focus on the page, as Safari leaves it after a click (ISS-101).
  await bar.getByRole('button', { name: 'Expand collection' }).click()
  await expect(bar).toHaveClass(/\bis-expanded\b/)
  await page.evaluate(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
  })
  await page.keyboard.press('Escape')
  await expect(bar).not.toHaveClass(/\bis-expanded\b/)

  // With the pointer left resting on the button, Safari's focus on the page,
  // and its tooltip's delay passed, the first Escape still closes the grid
  // (ISS-101).
  await bar.getByRole('button', { name: 'Expand collection' }).click()
  await expect(bar).toHaveClass(/\bis-expanded\b/)
  await page.waitForTimeout(1_200)
  await page.keyboard.press('Escape')
  await expect(bar).not.toHaveClass(/\bis-expanded\b/)

  // A section shown beside, from the grid, is seen: the grid closes
  // (ISS-153).
  await bar.getByRole('button', { name: 'Expand collection' }).click()
  await bar.getByRole('button', { name: 'Show s2 beside' }).click()
  await expect(bar).not.toHaveClass(/\bis-expanded\b/)
  await expect(page.getByRole('region', { name: 's2' })).toBeVisible()
})

test('says what to choose when an H5AD has no transcript counts to colour by @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  // The default colour mode has nothing to show: the legend says what to
  // choose, and chooses nothing itself (ISS-147).
  const note = page
    .getByRole('region', { name: 'Legend' })
    .getByText(
      'This file has no transcript counts. Choose a gene or an annotation set in Cells.',
    )
  await expect(note).toBeVisible()
  const genes = await openControls(page, 'genes')
  await genes.getByRole('button', { name: 'Actb', exact: true }).click()
  await expect(note).toHaveCount(0)
})

test('keeps focus rings whole inside scroll boxes @smoke', async ({ page }) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const query = await openControls(page, 'query')
  await query
    .getByRole('combobox', { name: 'Add condition' })
    .selectOption({ label: 'cluster (2)' })
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(query.locator('.cell-query-class-list input').first()).toBeVisible()

  const targets = [
    ...(await page.locator('.shell-layer-section-header button').all()),
    ...(await query.locator('.cell-query-class-list input').all()),
    ...(await query.locator('.cell-query-sort').all()),
  ]
  expect(targets.length).toBeGreaterThan(4)
  for (const target of targets) {
    // A key press first, so focus from script shows the keyboard's ring.
    await page.keyboard.press('Shift')
    await target.focus()
    const ring = await target.evaluate((element) => {
      const style = getComputedStyle(element)
      const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
      const box = element.getBoundingClientRect()
      let cut = 0
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const parentStyle = getComputedStyle(parent)
        if (parentStyle.overflowX === 'visible' && parentStyle.overflowY === 'visible') {
          continue
        }
        const clip = parent.getBoundingClientRect()
        const clipsX = parentStyle.overflowX !== 'visible'
        const clipsY = parentStyle.overflowY !== 'visible'
        cut = Math.max(
          cut,
          clipsX ? clip.left - (box.left - reach) : 0,
          clipsX ? box.right + reach - clip.right : 0,
          clipsY ? clip.top - (box.top - reach) : 0,
          clipsY ? box.bottom + reach - clip.bottom : 0,
        )
      }
      return {
        name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
        style: style.outlineStyle,
        cut: Math.max(0, Math.round(cut)),
      }
    })
    expect(ring, ring.name).toMatchObject({ style: 'solid', cut: 0 })
  }
})

// Focus does not fall to the page as a load's controls come and go: the
// start screen as a load starts, Cancel, and a failed load's toast (a11y-ui
// review ISS-037, ISS-038, ISS-051).
test('keeps focus on a control as loads start, stop and fail @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  let releasePending = () => {}
  const pendingReleased = new Promise<void>((resolve) => {
    releasePending = resolve
  })
  await page.route('**/h5ad-pending.h5ad', async (route) => {
    await pendingReleased
    await route.abort().catch(() => {})
  })
  await page.route('**/h5ad-missing.h5ad', (route) =>
    route.fulfill({
      status: 404,
      body: '',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  )
  const focusOnPage = () => page.evaluate(() => document.activeElement === document.body)
  await page.goto('/')

  // A held load, started from the start screen: focus goes to its Cancel;
  // Cancel brings the address field back, focused, and says so.
  const start = page.getByRole('region', { name: 'Open a dataset' })
  await start
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-pending.h5ad', page.url()).toString())
  await page.keyboard.press('Enter')
  const cancel = page.getByRole('button', { name: 'Cancel loading dataset' })
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Enter')
  releasePending()
  await expect(start.getByLabel('Dataset or image URL')).toBeFocused()
  await expect(page.locator('.shell-summary')).toHaveText(
    'Stopped opening h5ad-pending.h5ad',
  )

  // A load that opens: focus is on a control, not the page.
  await start
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-smoke.h5ad', page.url()).toString())
  await page.keyboard.press('Enter')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  expect(await focusOnPage()).toBe(false)

  // A failed load's toast: Dismiss hands focus to the dataset name.
  const openForm = await openControls(page, 'open-dataset')
  await openForm
    .getByLabel('Dataset or image URL')
    .fill(new URL('/h5ad-missing.h5ad', page.url()).toString())
  await openForm.getByRole('button', { name: 'Load Dataset' }).click()
  const toast = page.locator('.dataset-load-toast')
  await expect(toast).toContainText('could not be opened', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await toast.getByRole('button', { name: 'Dismiss' }).focus()
  await page.keyboard.press('Enter')
  await expect(toast).toHaveCount(0)
  await expect(page.getByTitle('Open dataset', { exact: true })).toBeFocused()
})

test('colours neighbouring cells apart with Cell color › Distinct (plan 43)', async ({
  page,
}) => {
  test.setTimeout(120_000)

  await routeTinyH5adFixture(page)
  await page.goto('/')

  const fixtureUrl = new URL('/h5ad-smoke.h5ad', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(fixtureUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const colourPanel = await openControls(page, 'color-by')
  await colourPanel.getByLabel('Cell color').selectOption('distinct')
  // The worker colours the cells, and the line says how near differ (in
  // units: the fixture's coordinates have none).
  await expect(colourPanel.locator('.analysis-status').first()).toHaveText(
    /^Cells within [\d.]+ units of each other have different colours\.$/,
  )
  await expect(page).toHaveURL(/[#&]cellColor=distinct(&|$)/)
  await expectLogEntry(
    page,
    /^Distinct colours: 4 cells; neighbours within [\d.]+ units differ/,
  )
})

test.describe('at 390 × 844 px', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  // The layer panel is a bottom sheet and the window toggles a menu
  // (EXP-038); the other smoke tests run at the desktop size.
  test('picks a gene and opens a window from the Panels menu @smoke', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await routeTinyH5adFixture(page)
    await page.goto('/')

    await openControls(page, 'open-dataset')
    await page
      .getByLabel('Dataset or image URL')
      .fill(new URL('/h5ad-smoke.h5ad', page.url()).toString())
    await openControls(page, 'open-dataset')
    await page.getByRole('button', { name: 'Load Dataset' }).click()
    await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
      timeout: H5AD_LOAD_TIMEOUT_MS,
    })
    await page.getByRole('button', { name: 'Close Dataset info' }).click()

    const genesPanel = await openControls(page, 'genes')
    await genesPanel.getByRole('button', { name: 'Actb', exact: true }).click()
    await expect(genesPanel.locator('.analysis-status')).toContainText(
      '3 of 4 cells have Actb',
      { timeout: H5AD_LOAD_TIMEOUT_MS },
    )

    // The menu holds all three window toggles an H5AD with embeddings has.
    const menu = panelMenuButton(page)
    await menu.click()
    await expect(
      page.getByRole('dialog', { name: 'Panels' }).getByRole('button'),
    ).toHaveText(['Embedding', 'Plots', 'Query', 'Python'])
    await menu.click()

    // Focus moves into the window and, when it closes, back to the menu.
    const queryWindow = await openControls(page, 'query')
    const close = queryWindow.getByRole('button', { name: 'Close cell query' })
    await expect(close).toBeFocused()
    await close.click()
    await expect(queryWindow).toBeHidden()
    await expect(menu).toBeFocused()
  })
})

// The top bar's right side shows the windows' and Screenshot's names only
// where the bar has room, judged in rem so text size counts, and is never
// narrower than its buttons, so none runs under the tools: at the default
// font, in a wide font as on Linux, and at 200 % text. Window breakpoints at
// 1180 and 1340 px let them overlap up to 1230 and 1380 px, and at any width
// at 200 % text (a11y-ui review ISS-064).
test('keeps every top bar button clear at any width, font and text size @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  // Measure adds its options button to the tools, the widest they get.
  await page.getByRole('button', { name: 'Measure', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Measure options' })).toBeVisible()

  const bar = page.locator('.shell-top-bar')
  const covered = () =>
    bar.evaluate((header) => {
      const bounds = header.getBoundingClientRect()
      return [...header.querySelectorAll('button')].flatMap((button) => {
        const box = button.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) return []
        const name = button.getAttribute('aria-label') ?? button.textContent ?? ''
        if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) {
          return [`${name} is outside the bar`]
        }
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        )
        return hit !== null && button.contains(hit)
          ? []
          : [`${name} is covered by ${hit?.getAttribute('class') ?? 'nothing'}`]
      })
    })
  const checkWidths = async (state: string, widths: readonly number[]) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      await expect
        .poll(covered, { message: `${state} at ${String(width)} px` })
        .toEqual([])
    }
  }

  const widths = [1100, 1180, 1200, 1230, 1260, 1280, 1340, 1366, 1380, 1400, 1440]
  await checkWidths('default font', widths)
  // Narrow screens: the name gives way to its chevron, so Dataset info stays
  // clear of the tools menu (a11y-ui review ISS-176), and under 360 px the
  // gaps halve, so it does with Measure's options button too (ISS-181).
  await checkWidths('narrow', [320, 330, 340, 350, 360, 390, 600, 859])
  await expect(page.getByRole('button', { name: 'Measure options' })).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addStyleTag({
    content:
      "body, body * { font-family: Verdana, 'DejaVu Sans', sans-serif !important }",
  })
  await checkWidths('wide font', widths)
  // 200 % text: every size is in rem, so the root size doubles them all.
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await checkWidths('wide font at 200 % text', [1440, 1920])
  // There the panels show icons only; their names are still read.
  await expect(page.getByRole('button', { name: 'Plots', exact: true })).toBeVisible()
  expect(
    await page
      .locator('.shell-panel-toggle-label')
      .first()
      .evaluate((label) => label.getBoundingClientRect().width),
  ).toBeLessThanOrEqual(1)
})

// a11y-ui review ISS-159: where the bar is tight, a long dataset name is cut
// first, down to a few letters, so the summary keeps its counts whole. A
// shrink share took a pixel or two from the summary while the name still had
// room.
test('cuts a long dataset name before the summary counts @smoke @cross-browser', async ({
  page,
}) => {
  const name = 'Human liver NIH_F5, section 01 (registered to section 04).h5ad'
  await routeTinyH5adFixture(page, `/${encodeURIComponent(name)}`)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/?dataset=${encodeURIComponent(`/${encodeURIComponent(name)}`)}`)
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const widths = () =>
    page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector)
        if (!(element instanceof HTMLElement)) throw new Error(`no ${selector}`)
        return { shown: element.clientWidth, whole: element.scrollWidth }
      }
      return { name: box('.shell-dataset-name > span'), summary: box('.shell-summary') }
    })
  for (const width of [1000, 1100, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expect
      .poll(
        async () => {
          const { name: shownName, summary } = await widths()
          return {
            nameCut: shownName.shown < shownName.whole,
            summaryWhole: summary.shown >= summary.whole,
          }
        },
        { message: `at ${String(width)} px` },
      )
      .toEqual({ nameCut: true, summaryWhole: true })
  }
})

// The top bar's popovers hang from their buttons, so on a phone those near
// the middle or the edge ran off the screen, and in a short window Help ran
// off the bottom and scrolled the page (EXP-297, EXP-301).
test('keeps the top bar popovers on a phone screen and in a short window @smoke', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const onScreen = async (name: string) => {
    const box = await page.getByRole('dialog', { name }).boundingBox()
    expect(box, name).not.toBeNull()
    const { x, width } = box ?? { x: 0, width: 0 }
    expect(x, `${name} left edge`).toBeGreaterThanOrEqual(0)
    expect(x + width, `${name} right edge`).toBeLessThanOrEqual(320)
  }
  for (const name of ['Tools', 'Panels', 'Help']) {
    await page.getByRole('button', { name: new RegExp(`^${name}`) }).click()
    await onScreen(name)
    await page.keyboard.press('Escape')
  }

  // Help in a landscape phone's height: it scrolls inside itself from its
  // top, and the top bar stays on the screen.
  await page.setViewportSize({ width: 844, height: 390 })
  await page.getByRole('button', { name: 'Help', exact: true }).click()
  const help = page.getByRole('dialog', { name: 'Help' })
  await expect(help).toBeFocused()
  const state = await help.evaluate((panel) => ({
    bottom: panel.getBoundingClientRect().bottom,
    scrolls: panel.scrollHeight > panel.clientHeight,
    scrollTop: panel.scrollTop,
    barTop: document.querySelector('.shell-top-bar')?.getBoundingClientRect().top,
  }))
  expect(state).toEqual({
    bottom: expect.any(Number),
    scrolls: true,
    scrollTop: 0,
    barTop: 0,
  })
  expect(state.bottom).toBeLessThanOrEqual(390)
  await page.keyboard.press('Tab')
  await expect(help.getByRole('link', { name: 'User guide' })).toBeFocused()
})

// One Escape stack, newest first (a11y-ui review ISS-022, ISS-005, ISS-023,
// ISS-025): a tooltip shown in Settings hides before Settings closes, a
// field takes the next press and puts back what was typed, and ? over
// Settings leaves only Help open.
test('gives Escape to the newest of tooltip, field and popover @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const settingsButton = page.getByRole('button', { name: 'Settings' })
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settingsButton.click()
  await settings.getByRole('button', { name: 'About Boundary limit' }).focus()
  await expect(page.getByRole('tooltip')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await expect(settings).toBeVisible()

  const limit = settings.getByRole('spinbutton', { name: 'Boundary limit' })
  const before = await limit.inputValue()
  await limit.fill('5000')
  await page.keyboard.press('Escape')
  await expect(settings).toBeFocused()
  await expect(limit).toHaveValue(before)
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(settingsButton).toBeFocused()
  await settingsButton.click()
  await expect(limit).toHaveValue(before)

  await settings.getByRole('switch', { name: 'Show debug info' }).focus()
  await page.keyboard.press('?')
  const help = page.getByRole('dialog', { name: 'Help' })
  await expect(help).toBeVisible()
  await expect(settings).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(help).toBeHidden()
  await expect(page.getByRole('button', { name: 'Help', exact: true })).toBeFocused()
})

// Every point of a shown InfoTip's tooltip is the tooltip's own: no scrolling
// panel cuts it off and the top bar does not cover it, in the info drawer,
// Open dataset, Settings and the Layers panel, at desktop, laptop and phone
// sizes (a11y-ui review ISS-019, ISS-020).
test('shows each InfoTip whole, over the panel it is in @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)

  const checkTips = async (where: Locator, label: string) => {
    const tips = where.locator('.ui-info-tip')
    let checked = 0
    for (let index = 0; index < (await tips.count()); index += 1) {
      const tip = tips.nth(index)
      if (!(await tip.isVisible())) continue
      await tip.scrollIntoViewIfNeeded()
      await tip.focus()
      const tooltip = page.getByRole('tooltip')
      await expect(tooltip).toBeVisible()
      const cover = await tooltip.evaluate((element) => {
        const box = element.getBoundingClientRect()
        let hits = 0
        for (let ix = 0; ix < 8; ix += 1) {
          for (let iy = 0; iy < 4; iy += 1) {
            const at = document.elementFromPoint(
              box.left + ((ix + 0.5) / 8) * box.width,
              box.top + ((iy + 0.5) / 4) * box.height,
            )
            if (at !== null && element.contains(at)) hits += 1
          }
        }
        const inWindow =
          box.left >= 0 &&
          box.top >= 0 &&
          box.right <= document.documentElement.clientWidth &&
          box.bottom <= document.documentElement.clientHeight
        return { hits, inWindow }
      })
      expect(cover, `${label}: ${await tip.getAttribute('aria-label')}`).toEqual({
        hits: 32,
        inWindow: true,
      })
      await tip.blur()
      checked += 1
    }
    expect(checked, `${label}: InfoTips checked`).toBeGreaterThan(0)
  }
  const openAdvanced = async (where: Locator) => {
    const advanced = where.locator('summary', { hasText: 'Advanced' })
    for (let index = 0; index < (await advanced.count()); index += 1) {
      const summary = advanced.nth(index)
      if (!(await summary.evaluate((element) => element.closest('details')?.open))) {
        await summary.click()
      }
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?dataset=%2Fh5ad-smoke.h5ad#genes=Gad1,Actb')
  await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const drawer = await openControls(page, 'diagnostics')
  await openAdvanced(drawer)
  await checkTips(drawer, 'info drawer, 1440 x 900')
  await page.getByRole('button', { name: 'Close Dataset info' }).click()

  // With no tooltip shown, Escape closes each popover.
  const openDataset = await openControls(page, 'open-dataset')
  await openAdvanced(openDataset)
  await checkTips(openDataset, 'Open dataset, 1440 x 900')
  await page.keyboard.press('Escape')

  await checkTips(await openControls(page, 'settings'), 'Settings, 1440 x 900')
  await page.keyboard.press('Escape')

  for (const size of [
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size)
    const cells = await openControls(page, 'genes')
    await openAdvanced(cells)
    await checkTips(cells, `Layers › Cells, ${size.width} x ${size.height}`)
  }
})

// A tap shows an InfoTip's explanation until a second tap or a tap
// elsewhere, also where a tap does not focus the button, as in Safari
// (a11y-ui review ISS-021).
test.describe('on a touch screen', () => {
  test.use({ hasTouch: true })

  test('shows an InfoTip on a tap until a second tap or a tap elsewhere @smoke @cross-browser', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await routeTinyH5adFixture(page)
    await page.goto('/?dataset=%2Fh5ad-smoke.h5ad')
    await expect(page.getByRole('status').filter({ hasText: '4 cells' })).toBeVisible({
      timeout: H5AD_LOAD_TIMEOUT_MS,
    })

    const settings = await openControls(page, 'settings')
    const tip = settings.getByRole('button', { name: 'About Boundary limit' })
    const tooltip = page.getByRole('tooltip')
    await tip.tap()
    await expect(tooltip).toBeVisible()
    await tooltip.tap()
    await expect(tooltip).toBeVisible()
    await tip.tap()
    await expect(tooltip).toHaveCount(0)

    await tip.tap()
    await expect(tooltip).toBeVisible()
    await settings.getByText('Boundary limit', { exact: true }).tap()
    await expect(tooltip).toHaveCount(0)
    await expect(settings).toBeVisible()
  })
})

// Python needs WebAssembly JSPI (pythonSupported): where the browser has it,
// the console runs code on the open dataset; elsewhere it says why, rather
// than failing (review 2026-11-28).
test('runs Python on the open dataset, or says why the browser cannot @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await routeTinyH5adFixture(page)
  // One navigation: a hash-only goto straight after '/' can land before the
  // app listens for hashchange, and then nothing opens.
  const dataset = new URL('/h5ad-smoke.h5ad', baseURL).toString()
  await page.goto(`/#${new URLSearchParams({ dataset }).toString()}`)
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const python = await openControls(page, 'python')
  const supported = await page.evaluate(
    () => typeof (WebAssembly as { Suspending?: unknown }).Suspending === 'function',
  )

  if (!supported) {
    await expect(python.getByRole('alert')).toContainText('cannot pause Python')
    await expect(python.getByRole('button', { name: 'Run' })).toBeDisabled()
    return
  }

  const input = python.getByLabel('Python input')
  await input.click()
  await page.keyboard.type('len(cells) * 1001')
  await page.keyboard.press('Enter')
  // The answer is a line of its own; the log's text joins the lines.
  await expect(
    python.getByRole('log', { name: 'Python output' }).getByText('4004', { exact: true }),
  ).toBeVisible({ timeout: 90_000 })
})

test('opens a shared H5AD link coloured by a metadata track @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  await routeTinyH5adFixture(page)
  const sharedState = new URLSearchParams({
    dataset: new URL('/h5ad-smoke.h5ad', baseURL).toString(),
    cellColor: 'metadata',
    cellTrack: 'h5ad:score',
  })
  await page.goto(`/#${sharedState.toString()}`)

  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(page, /Metadata track ready: score/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page.getByText(/Loading metadata track n_genes/)).toHaveCount(0)

  const genesPanel = await openControls(page, 'color-by')
  await expect(genesPanel.getByLabel('Cell color')).toHaveValue('metadata')
  await expect(genesPanel.getByLabel('Metadata track', { exact: true })).toHaveValue(
    'h5ad:score',
  )
  await expect(page).toHaveURL(/cellTrack=h5ad%3Ascore/)
})

interface WebglContextCounts {
  // Contexts neither lost nor garbage collected.
  readonly live: number
  // Contexts the browser took while their canvas was still on the page.
  readonly lostOnPage: number
}

// Counts the page's WebGL contexts. Chromium keeps 16 live contexts per page
// and takes the oldest past that, which is the 2D view's, so every deck.gl
// canvas must give its context back when it closes.
async function trackWebglContexts(
  page: Page,
): Promise<() => Promise<WebglContextCounts>> {
  await page.addInitScript(() => {
    const prototype = HTMLCanvasElement.prototype as unknown as {
      getContext: (type: string, ...rest: unknown[]) => RenderingContext | null
    }
    const getContext = prototype.getContext
    const seen = new WeakSet<RenderingContext>()
    const contexts: WeakRef<WebGLRenderingContext>[] = []
    let lostOnPage = 0
    prototype.getContext = function (this: HTMLCanvasElement, type, ...rest) {
      const context = getContext.call(this, type, ...rest)
      if (
        context instanceof WebGLRenderingContext ||
        context instanceof WebGL2RenderingContext
      ) {
        if (!seen.has(context)) {
          seen.add(context)
          contexts.push(new WeakRef(context))
          this.addEventListener('webglcontextlost', () => {
            if (this.isConnected) lostOnPage += 1
          })
        }
      }
      return context
    }
    Object.assign(window, {
      webglContextCounts: (): WebglContextCounts => ({
        live: contexts.filter((ref) => ref.deref()?.isContextLost() === false).length,
        lostOnPage,
      }),
    })
  })
  return () =>
    page.evaluate(() =>
      (
        window as unknown as { webglContextCounts: () => WebglContextCounts }
      ).webglContextCounts(),
    )
}

// Sections of 20 cells in one AnnData file: obs `section` (s1, s2, …) and
// `z_um` (0, 10, …), and an obsm `spatial` whose third column is each cell's
// z, so a section has a 3D cell view and the collection a 3D stack.
async function createSections3dH5ad(sectionCount = 2): Promise<Uint8Array> {
  const h5wasm = (await import('h5wasm')).default
  const { FS } = await h5wasm.ready
  const fileName = `/playwright-${randomUUID()}.h5ad`
  const cells = Array.from({ length: sectionCount * 20 }, (_cell, index) => ({
    section: Math.floor(index / 20),
    x: (index % 5) * 20,
    y: Math.floor((index % 20) / 5) * 20,
    z: Math.floor(index / 20) * 10 + (index % 3),
  }))
  const file = new h5wasm.File(fileName, 'w')
  const obs = file.create_group('obs')
  obs.create_attribute('_index', '_index')
  obs.create_attribute('column-order', ['section', 'z_um'])
  obs.create_dataset({
    name: '_index',
    data: cells.map((_cell, index) => `cell-${index}`),
  })
  const section = obs.create_group('section')
  section.create_attribute('encoding-type', 'categorical')
  section.create_dataset({
    name: 'categories',
    data: Array.from({ length: sectionCount }, (_section, index) => `s${index + 1}`),
  })
  section.create_dataset({
    name: 'codes',
    data: new Int8Array(cells.map((cell) => cell.section)),
  })
  obs.create_dataset({
    name: 'z_um',
    data: new Float64Array(cells.map((cell) => cell.section * 10)),
  })
  const varGroup = file.create_group('var')
  varGroup.create_attribute('_index', '_index')
  varGroup.create_dataset({ name: '_index', data: ['GeneA', 'GeneB'] })
  file.create_dataset({
    name: 'X',
    data: new Float32Array(cells.flatMap((cell) => [1, cell.section])),
    shape: [cells.length, 2],
  })
  file.create_group('obsm').create_dataset({
    name: 'spatial',
    data: new Float64Array(cells.flatMap((cell) => [cell.x, cell.y, cell.z])),
    shape: [cells.length, 3],
  })
  file.close()
  const bytes = FS.readFile(fileName)
  FS.unlink(fileName)
  return bytes
}

test('gives back the WebGL context of each closed 3D view, side-by-side section and section @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  const webglContexts = await trackWebglContexts(page)
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await expect.poll(async () => (await webglContexts()).live).toBe(1)
  await expect(bar.getByRole('button', { name: 'Previews' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  // Twice each, so a context kept by the first closing shows.
  const cells = await openControls(page, 'cell-appearance')
  const cellView = cells.getByRole('group', { name: 'Cell view' })
  const cells3d = page.getByRole('region', { name: '3D cells' })
  const stackToggle = bar.getByRole('button', { name: 'Stack in 3D' })
  const stack = page.getByRole('region', { name: '3D section stack' })
  const beside = page.locator('.linked-section canvas')
  for (const other of ['s2', 's1']) {
    await cellView.getByRole('button', { name: '3D' }).click()
    await expect(cells3d.locator('canvas')).toHaveCount(1)
    await cellView.getByRole('button', { name: '2D' }).click()
    await expect(cells3d).toHaveCount(0)
    await expect
      .poll(async () => (await webglContexts()).live, { message: '3D cell view' })
      .toBe(1)

    await stackToggle.click()
    await expect(stack.locator('canvas')).toHaveCount(1)
    await stackToggle.click()
    await expect(stack).toHaveCount(0)
    await expect
      .poll(async () => (await webglContexts()).live, { message: '3D section stack' })
      .toBe(1)

    const besideToggle = bar.getByRole('button', { name: `Show ${other} beside` })
    await besideToggle.click()
    await expect(beside).toHaveCount(1)
    await besideToggle.click()
    await expect(beside).toHaveCount(0)
    await expect
      .poll(async () => (await webglContexts()).live, { message: 'side by side' })
      .toBe(1)

    // Opening the other section replaces the 2D view's canvas.
    await bar.getByRole('button', { name: other, exact: true }).click()
    await expect(bar.getByRole('button', { name: other, exact: true })).toHaveAttribute(
      'aria-current',
      'true',
      { timeout: H5AD_LOAD_TIMEOUT_MS },
    )
    await expect
      .poll(async () => (await webglContexts()).live, { message: 'section switch' })
      .toBe(1)
  }
  expect((await webglContexts()).lostOnPage).toBe(0)
})

// a11y-ui review ISS-100, ISS-173: on a phone the 3D stack's settings start
// folded, so the stack shows, and in a short window the card scrolls.
test('folds the 3D stack settings on a phone and scrolls them in a short window @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await bar.getByRole('button', { name: 'Stack in 3D' }).click()
  const stack = page.getByRole('region', { name: '3D section stack' })
  const settings = stack.getByRole('group', { name: '3D stack settings' })
  await expect(settings).toBeVisible()
  await expect(settings.getByRole('slider', { name: 'Depth' })).toBeHidden()
  const folded = await settings.boundingBox()
  expect(folded?.height ?? 0).toBeLessThan(160)
  await settings.getByText('Settings', { exact: true }).click()
  await expect(settings.getByRole('slider', { name: 'Depth' })).toBeVisible()

  // In a window 256 px high the open card stays inside the view and scrolls.
  await page.setViewportSize({ width: 320, height: 256 })
  const fits = await settings.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const view = (element.parentElement as HTMLElement).getBoundingClientRect()
    return box.bottom <= view.bottom + 1 && element.scrollHeight > element.clientHeight
  })
  expect(fits).toBe(true)
  await settings.getByRole('button', { name: '2D View' }).click()
  await expect(stack).toHaveCount(0)
})

// a11y-ui review ISS-172: the 3D views list the classes the cells are
// coloured by, each with its colour and count, as the 2D legend does.
test('lists the classes in the 3D cell view and the 3D stack @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  const clusters = await openControls(page, 'clusters')
  await clusters.getByLabel('Annotation set').selectOption({ label: 'section' })
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  await expect(clusters.getByRole('region', { name: 'section labels' })).toContainText(
    's1',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  const cells = await openControls(page, 'cell-appearance')
  const cellView = cells.getByRole('group', { name: 'Cell view' })
  await cellView.getByRole('button', { name: '3D' }).click()
  const cellKey = page
    .getByRole('region', { name: '3D cells' })
    .getByRole('list', { name: 'section classes' })
  await expect(cellKey.getByRole('listitem')).toHaveText([/^section: s1\s*20$/])
  await cellView.getByRole('button', { name: '2D' }).click()

  await bar.getByRole('button', { name: 'Stack in 3D' }).click()
  const stackKey = page
    .getByRole('region', { name: '3D section stack' })
    .getByRole('list', { name: 'section classes' })
  await expect(stackKey.getByRole('listitem')).toHaveText(
    [/^section: s1\s*20$/, /^section: s2\s*20$/],
    {
      timeout: H5AD_LOAD_TIMEOUT_MS,
    },
  )
})

test('has no accessibility violations with a 3D view open @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  const findings: AxeFindings = new Map()
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  // Each 3D view hides its canvas from assistive technology, so deck.gl's
  // focusable root inside it must leave the tab order.
  const cells = await openControls(page, 'cell-appearance')
  const cellView = cells.getByRole('group', { name: 'Cell view' })
  await cellView.getByRole('button', { name: '3D' }).click()
  await expect(
    page.getByRole('region', { name: '3D cells' }).locator('canvas'),
  ).toHaveCount(1)
  await page.waitForTimeout(500)
  await collectAxeFindings(page, '3D cell view', findings)
  await cellView.getByRole('button', { name: '2D' }).click()

  const stackToggle = bar.getByRole('button', { name: 'Stack in 3D' })
  await stackToggle.click()
  await expect(
    page.getByRole('region', { name: '3D section stack' }).locator('canvas'),
  ).toHaveCount(1)
  await page.waitForTimeout(500)
  await collectAxeFindings(page, '3D section stack', findings)
  await stackToggle.click()

  expectAxeFindingsMatchBaseline(findings)
})

// The collection bar's heading is as wide as its title, so no dataset covers
// its buttons, with previews, names only, expanded and narrow. A wide font,
// as on Linux, is forced, since macOS fonts hid a heading too narrow for the
// buttons; 30 sections fill the bar, so the heading would shrink if it could.
test('keeps the collection bar buttons clear of its datasets @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  const findings: AxeFindings = new Map()

  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad(30))
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  await page.addStyleTag({
    content:
      "body, body * { font-family: Verdana, 'DejaVu Sans', sans-serif !important }",
  })
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  const previews = bar.getByRole('button', { name: 'Previews' })
  await expect(previews).toHaveAttribute('aria-pressed', 'true')
  await expect(bar.getByRole('button', { name: 'Stack in 3D' })).toBeVisible()

  async function expectButtonsClear(state: string) {
    const problems = await bar.evaluate((nav) => {
      const heading = nav.querySelector('.collection-bar-heading')
      if (heading === null) return ['no heading']
      const bounds = heading.getBoundingClientRect()
      return [...heading.querySelectorAll('button')].flatMap((button) => {
        const box = button.getBoundingClientRect()
        const name = button.getAttribute('aria-label') ?? button.title
        if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) {
          return [`${name} is outside the heading`]
        }
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        )
        return hit !== null && button.contains(hit)
          ? []
          : [`${name} is covered by ${hit?.getAttribute('class') ?? 'nothing'}`]
      })
    })
    expect(problems, state).toEqual([])
    await expectPreviewsDrawn(state)
    await collectAxeFindings(page, `collection, ${state}`, findings)
  }

  // While a preview is read its button also shows "Loading…", which axe
  // counts as part of the button's label (label-content-name-mismatch), so
  // which buttons it flagged depended on the reads still running. Before a
  // scan, the previews in view have drawn their cells and no read runs,
  // wherever the rows fall. A preview in view that is never read fails here.
  async function expectPreviewsDrawn(state: string) {
    await expect
      .poll(
        () =>
          bar.evaluate((nav) => {
            if (nav.querySelector('.collection-bar-preview[data-loading]') !== null) {
              return ['a preview is being read']
            }
            const groups = nav.querySelector('.collection-bar-groups')
            if (groups === null) return ['no datasets']
            const view = groups.getBoundingClientRect()
            return [...nav.querySelectorAll('.collection-bar-dataset')].flatMap(
              (button) => {
                const canvas = button.querySelector('canvas')
                const box = button.getBoundingClientRect()
                const inView =
                  box.right > view.left &&
                  box.left < view.right &&
                  box.bottom > view.top &&
                  box.top < view.bottom
                if (canvas === null || !inView) return []
                const pixels = canvas
                  .getContext('2d')
                  ?.getImageData(0, 0, canvas.width, canvas.height).data
                const drawn = pixels?.some((value, index) => index % 4 === 3 && value > 0)
                return drawn === true
                  ? []
                  : [`${button.getAttribute('aria-label') ?? '?'} has no preview`]
              },
            )
          }),
        { message: `previews drawn (${state})`, timeout: H5AD_LOAD_TIMEOUT_MS },
      )
      .toEqual([])
  }

  await expectButtonsClear('previews')
  await previews.click()
  await expect(previews).toHaveAttribute('aria-pressed', 'false')
  await expectButtonsClear('names only')
  await previews.click()
  await bar.getByRole('button', { name: 'Expand collection' }).click()
  // The grid open, the button keeps its name (a11y-ui review ISS-103).
  await expect(bar.getByRole('button', { name: 'Expand collection' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expectButtonsClear('expanded')
  await bar.getByRole('button', { name: 'Expand collection' }).click()

  // With a gene shown, each button also shows its top or highest score, and
  // its name says it too (WCAG 2.5.3, a11y-ui review ISS-073).
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('GeneB')
  await genesPanel.getByRole('button', { name: 'GeneB', exact: true }).click()
  await expect(bar.locator('.collection-bar-dataset-max').first()).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectButtonsClear('a gene shown')
  await genesPanel.getByRole('button', { name: 'Remove GeneB' }).click()

  // Narrow, the heading keeps only the kicker and its buttons.
  await page.setViewportSize({ width: 800, height: 720 })
  await expect(bar.getByText('30 datasets')).toBeHidden()
  await expectButtonsClear('narrow, previews')
  await previews.click()
  await expect(previews).toHaveAttribute('aria-pressed', 'false')
  await expectButtonsClear('narrow, names only')

  // At 400% zoom of a 1280 × 720 window, the map keeps half the room the bar
  // shares with it, the bar stays clear of the layer sheet, and the previews
  // give way to the names (EXP-298).
  await previews.click()
  await expect(previews).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 320, height: 180 })
  const room = await page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect()
    const preview = document.querySelector('.collection-bar-preview')
    return {
      map: Math.round(box('.viewport-frame')?.height ?? 0),
      barUnderSheet: Math.max(
        0,
        Math.round(
          (box('.collection-bar')?.bottom ?? 0) - (box('.shell-layer-sheet')?.top ?? 0),
        ),
      ),
      previewShown: preview !== null && getComputedStyle(preview).display !== 'none',
    }
  })
  expect(room.map).toBeGreaterThan(30)
  expect(room).toMatchObject({ barUnderSheet: 0, previewShown: false })

  // At 200 % text the kicker and its four buttons are wider than the
  // heading's 220 px, so the first group started under Stack in 3D, which a
  // pointer then could not press; the buttons wrap under the kicker instead
  // (a11y-ui review ISS-089).
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await expectButtonsClear(`200 % text, ${String(width)} px, previews`)
  }
  await previews.click()
  await expect(previews).toHaveAttribute('aria-pressed', 'false')
  await expectButtonsClear('200 % text, 1024 px, names only')

  expectAxeFindingsMatchBaseline(findings)
})

// A one-channel OME-Zarr z-stack (Zarr v2) of 4 planes of 16 × 16 pixels,
// whose Image section offers the 3D view. Other paths answer 404.
async function routeZStackOmeZarr(page: Page, path = '/z-stack.ome.zarr') {
  const json = (value: unknown) => Buffer.from(JSON.stringify(value))
  const files = new Map([
    ['.zgroup', json({ zarr_format: 2 })],
    [
      '.zattrs',
      json({
        multiscales: [
          {
            version: '0.4',
            axes: [
              { name: 'c', type: 'channel' },
              { name: 'z', type: 'space', unit: 'micrometer' },
              { name: 'y', type: 'space', unit: 'micrometer' },
              { name: 'x', type: 'space', unit: 'micrometer' },
            ],
            datasets: [
              {
                path: '0',
                coordinateTransformations: [{ type: 'scale', scale: [1, 2, 0.5, 0.5] }],
              },
            ],
          },
        ],
      }),
    ],
    [
      '0/.zarray',
      json({
        zarr_format: 2,
        shape: [1, 4, 16, 16],
        chunks: [1, 4, 16, 16],
        dtype: '|u1',
        compressor: null,
        fill_value: 0,
        order: 'C',
        filters: null,
        dimension_separator: '/',
      }),
    ],
    [
      '0/0/0/0/0',
      Buffer.from(Uint8Array.from({ length: 4 * 16 * 16 }, (_v, i) => i % 251)),
    ],
  ])
  await page.route(
    (url) => url.pathname === path || url.pathname.startsWith(`${path}/`),
    async (route) => {
      const name = new URL(route.request().url()).pathname.slice(path.length + 1)
      const body = files.get(name)
      const headers = { 'Access-Control-Allow-Origin': '*' }
      await route.fulfill(
        body === undefined
          ? { status: 404, headers }
          : {
              status: 200,
              headers: { ...headers, 'Content-Length': String(body.byteLength) },
              ...(route.request().method() === 'HEAD' ? {} : { body }),
            },
      )
    },
  )
}

test('gives back the WebGL context of each closed 3D volume view @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  const webglContexts = await trackWebglContexts(page)
  await routeZStackOmeZarr(page)
  const link = new URLSearchParams({
    dataset: new URL('/z-stack.ome.zarr', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
  ).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const image = await openControls(page, 'image')
  const imageView = image.getByRole('group', { name: 'Image view' })
  const volume = page.getByRole('region', { name: '3D view' })
  for (let round = 1; round <= 2; round += 1) {
    await imageView.getByRole('button', { name: '3D' }).click()
    await expect(volume.locator('canvas')).toHaveCount(1)
    await imageView.getByRole('button', { name: '2D' }).click()
    await expect(volume).toHaveCount(0)
    await expect.poll(async () => (await webglContexts()).live).toBe(1)
  }
  expect((await webglContexts()).lostOnPage).toBe(0)
})

// Plan 30-D10: a panel coloured by an annotation set of its own, read from
// its section, with its legend and the set in the link.
test('colours a panel by an annotation set of its own @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  await bar.getByRole('button', { name: 'Show s2 beside' }).click()
  const panel = page.getByRole('region', { name: 's2' })
  await panel.getByRole('button', { name: 'Colour the cells of s2' }).click()
  await page
    .getByRole('dialog', { name: 'Cell colours of s2' })
    .getByLabel('Colour cells by')
    .selectOption({ label: 'section' })
  await page.keyboard.press('Escape')

  const legend = panel.getByRole('region', { name: 'Legend' })
  await expect(legend.getByRole('checkbox', { name: 's2, 20 cells' })).toBeChecked()
  await expect(panel.locator('.viewer-tile-stat')).toHaveText('section')
  await expect
    .poll(() =>
      new URLSearchParams(new URL(page.url()).hash.slice(1)).get('compareGroups'),
    )
    .toBe('analysis:section')

  // As the main view again, the legend goes.
  await panel.getByRole('button', { name: 'Colour the cells of s2' }).click()
  await page
    .getByRole('dialog', { name: 'Cell colours of s2' })
    .getByLabel('Colour cells by')
    .selectOption({ label: 'As the main view' })
  await expect(legend).toHaveCount(0)
})

// Plots › Group by › Datasets: the selected genes in each section of a
// collection, each section one group of all its cells. GeneA is 1 in every
// cell; GeneB is the section's index, 0 in s1.
test('plots the selected genes across the datasets of a collection @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'GeneA', exact: true }).click()
  await genesPanel.getByRole('button', { name: 'GeneB', exact: true }).click()
  const plots = await openControls(page, 'plots')
  await plots.getByRole('combobox', { name: 'Group by' }).selectOption({
    label: 'Datasets (2)',
  })
  await expect(
    plots.getByRole('img', { name: /^Dot plot of GeneA and GeneB across 2 datasets/ }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })

  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  await expect(plots.getByRole('table').getByRole('row')).toHaveText([
    'GroupGeneCells% expressingMean log1p(counts)',
    's1GeneA20100%0.693',
    's2GeneA20100%0.693',
    's1GeneB200%0',
    's2GeneB20100%0.693',
  ])

  const download = page.waitForEvent('download')
  await plots.getByRole('button', { name: 'Export CSV' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect((await download).suggestedFilename()).toBe(
    'sections-3d-h5ad-by-section-dot-plot-datasets.csv',
  )
  expect(csv.split('\n')[3]).toBe(
    'Datasets,s1,dataset,GeneB,log1p(counts),20,0,0,0,0,0,0,0,0,,,',
  )
})

test('selects cells in a panel beside the view, and shows their genes in its card @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  await bar.getByRole('button', { name: 'Show s2 beside' }).click()
  const panel = page.getByRole('region', { name: 's2' })
  const tools = panel.getByRole('button', { name: 'Tools of s2' })
  await tools.click()
  await page
    .getByRole('group', { name: 'Tool in s2' })
    .getByRole('button', { name: /^Box selection/ })
    .click()
  await expect(tools).toHaveClass(/is-active/)

  // A box over the panel's view, below its header: the cells of s2 it shows.
  const box = await panel.boundingBox()
  if (box === null) throw new Error('Expected the panel on screen.')
  await page.mouse.move(box.x + box.width * 0.04, box.y + box.height * 0.12)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.96, box.y + box.height * 0.96, {
    steps: 8,
  })
  await page.mouse.up()

  const card = panel.getByRole('region', { name: 'Selection in s2' })
  await expect(card).toContainText(/^Selection in s2\d+ cells · [\d,.]+ µm²/)
  await expect(card.locator('.roi-gene-list li').first()).toContainText(/Gene[AB]/)
  // Drawn, the panel is back at Pan, its selection outlined.
  await expect(tools).not.toHaveClass(/is-active/)
  await expect(panel.locator('.linked-section-selection')).toHaveCount(1)

  // Its cells export as the main card's do, a row per cell the card counts.
  const counted = Number(
    /^Selection in s2(\d+) cells/.exec((await card.textContent()) ?? '')?.[1] ??
      Number.NaN,
  )
  const cellsDownload = page.waitForEvent('download')
  await card.getByRole('button', { name: 'Export Cells' }).click()
  expect((await cellsDownload).suggestedFilename()).toBe(
    'sections-3d-selection-in-s2-cells.csv',
  )
  const cellsCsv = await readFile(await (await cellsDownload).path(), 'utf8')
  expect(cellsCsv.split('\n')[0]).toMatch(/^cell_id,x_centroid_um,y_centroid_um/)
  expect(cellsCsv.trimEnd().split('\n')).toHaveLength(counted + 1)

  // The main card's Cells and Expression tabs: the count, and the Magic
  // Lens's summary of every cell in it once asked.
  await card.getByRole('tab', { name: 'Cells' }).click()
  await expect(card.getByLabel('ROI summary')).toContainText(`Cells${counted.toString()}`)
  await card.getByRole('tab', { name: 'Expression' }).click()
  await card.getByRole('button', { name: 'Summarise Expression' }).click()
  await expect(card.getByRole('region', { name: 'Magic lens results' })).toContainText(
    'ScopeROI',
  )

  await card.getByRole('button', { name: 'Clear the selection in s2' }).click()
  await expect(card).toHaveCount(0)
  await expect(panel.locator('.linked-section-selection')).toHaveCount(0)
})

test('keeps a panel’s selection in the link, and reads it again when the link opens @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  await bar.getByRole('button', { name: 'Show s2 beside' }).click()
  const panel = page.getByRole('region', { name: 's2' })
  await panel.getByRole('button', { name: 'Tools of s2' }).click()
  await page
    .getByRole('group', { name: 'Tool in s2' })
    .getByRole('button', { name: /^Box selection/ })
    .click()
  await expect.poll(() => new URL(page.url()).hash).toContain('compareTool=box')

  const box = await panel.boundingBox()
  if (box === null) throw new Error('Expected the panel on screen.')
  await page.mouse.move(box.x + box.width * 0.04, box.y + box.height * 0.12)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.96, box.y + box.height * 0.96, {
    steps: 8,
  })
  await page.mouse.up()
  const card = panel.getByRole('region', { name: 'Selection in s2' })
  await expect(card).toContainText(/^Selection in s2\d+ cells/)
  const counted = /^Selection in s2(\d+) cells/.exec(
    (await card.textContent()) ?? '',
  )?.[1]

  // Drawn, the panel is back at Pan and its selection is in the link.
  await expect.poll(() => new URL(page.url()).hash).toMatch(/compareRoi=box%3A/)
  expect(new URL(page.url()).hash).not.toContain('compareTool=')

  // The link opens with the selection read again.
  await page.reload()
  const reopened = page
    .getByRole('region', { name: 's2' })
    .getByRole('region', { name: 'Selection in s2' })
  await expect(reopened).toContainText(`Selection in s2${counted ?? ''} cells`, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(
    page.getByRole('region', { name: 's2' }).locator('.linked-section-selection'),
  ).toHaveCount(1)
})

test('says why the 3D views and side-by-side sections are not drawn without WebGL 2 @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)

  await refuseWebgl2(page)
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad())
  await routeZStackOmeZarr(page)
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  await bar.getByRole('button', { name: 'Show s2 beside' }).click()
  await expect(
    page.locator('.linked-section').getByText(/^The cells cannot be drawn/),
  ).toBeVisible()
  await bar.getByRole('button', { name: 'Show s2 beside' }).click()

  await bar.getByRole('button', { name: 'Stack in 3D' }).click()
  await expect(
    page
      .getByRole('region', { name: '3D section stack' })
      .getByText(/^The stack cannot be drawn/),
  ).toBeVisible()
  await bar.getByRole('button', { name: 'Stack in 3D' }).click()

  const cells = await openControls(page, 'cell-appearance')
  await cells
    .getByRole('group', { name: 'Cell view' })
    .getByRole('button', { name: '3D' })
    .click()
  await expect(
    page
      .getByRole('region', { name: '3D cells' })
      .getByText(/^The cells cannot be drawn/),
  ).toBeVisible()

  // A new page load: a link in the hash alone keeps this page.
  await page.goto(
    `/?${new URLSearchParams({ dataset: new URL('/z-stack.ome.zarr', baseURL).toString() }).toString()}`,
  )
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const image = await openControls(page, 'image')
  await image
    .getByRole('group', { name: 'Image view' })
    .getByRole('button', { name: '3D' })
    .click()
  await expect(
    page
      .getByRole('region', { name: '3D view' })
      .getByText(/^The volume cannot be drawn/),
  ).toBeVisible()
})

// Plan 27 with the 3D views: the z-stack in 3D drawn again off screen by a
// Deck of its own, its volume loaded into it again, matches the screen.
test('saves a screenshot of the 3D view that matches the screen @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  const webglContexts = await trackWebglContexts(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await routeZStackOmeZarr(page)
  const link = new URLSearchParams({
    dataset: new URL('/z-stack.ome.zarr', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const image = await openControls(page, 'image')
  await image
    .getByRole('group', { name: 'Image view' })
    .getByRole('button', { name: '3D' })
    .click()
  const volume = page.getByRole('region', { name: '3D view' })
  await expect(volume.locator('canvas')).toHaveCount(1)
  // Read whole: its size alone.
  await expect(volume.locator('.viewport-message')).toHaveText('16 × 16 × 4 voxels')
  // The view keeps still, with the volume drawn.
  await page.waitForTimeout(1_000)
  const frame = page.getByRole('img', { name: '3D view canvas area' })
  const box = await frame.boundingBox()
  if (box === null) throw new Error('The 3D view has no box.')
  const screen = await frame.screenshot()
  const live = (await webglContexts()).live

  await page.getByRole('button', { name: 'Screenshot' }).click()
  const dialog = page.getByRole('dialog', { name: 'Screenshot', exact: true })
  // A perspective has no one pixel size, scale bar or axes.
  await expect(dialog.getByText(/ px · \d+ × \d+ mm at 300 dpi$/)).toBeVisible()
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  const downloading = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save PNG' }).click()
  const png = await readFile(await (await downloading).path())
  await expect.poll(async () => (await webglContexts()).live).toBe(live)
  expect((await webglContexts()).lostOnPage).toBe(0)

  const chunks = pngChunks(png)
  expect([chunks[0]?.data.readUInt32BE(0), chunks[0]?.data.readUInt32BE(4)]).toEqual([
    Math.round(box.width) * 2,
    Math.round(box.height) * 2,
  ])
  const description = chunks
    .filter((chunk) => chunk.type === 'tEXt')
    .map((chunk) => chunk.data.toString('latin1'))
    .find((text) => text.startsWith('Description\0'))
  expect(description).toBe(
    'Description\u00003D view of the z-stack, 16 × 16 × 4 voxels (level 1), max intensity, depth ×1; 2× scale',
  )
  const difference = await pngScreenDifference(page, png, screen, 0.25)
  expect(difference.mean).toBeLessThan(6)
})

// Plan 27 with the section stack: drawn at 8× in tiles of 512 px, each the
// whole frame's camera moved onto the Deck's canvas, it matches the screen.
test('saves a tiled screenshot of the 3D section stack that matches the screen @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1000, height: 760 })
  await routeH5adBytes(page, '/sections-3d.h5ad', await createSections3dH5ad(3))
  const link = new URLSearchParams({
    collection: new URL('/sections-3d.h5ad', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 's1', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await bar.getByRole('button', { name: 'Stack in 3D' }).click()
  const stack = page.getByRole('region', { name: '3D section stack' })
  await expect(stack.locator('canvas')).toHaveCount(1)
  await expect(stack.locator('.viewport-message')).toHaveCount(0)
  await page.waitForTimeout(1_000)
  const frame = page.getByRole('img', { name: '3D section stack canvas area' })
  const box = await frame.boundingBox()
  if (box === null) throw new Error('The stack has no box.')
  // Without the settings over the canvas, which the saved PNG leaves out and
  // which reach into the part compared.
  const screen = await frame.screenshot({
    style: '.volume-viewer-toolbar { visibility: hidden; }',
  })

  await page.getByRole('button', { name: 'Screenshot' }).click()
  const dialog = page.getByRole('dialog', { name: 'Screenshot', exact: true })
  await dialog.getByRole('button', { name: '8×' }).click()
  await dialog.getByRole('checkbox', { name: 'Legend' }).uncheck()
  const downloading = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save PNG' }).click()
  const png = await readFile(await (await downloading).path())

  const chunks = pngChunks(png)
  expect([chunks[0]?.data.readUInt32BE(0), chunks[0]?.data.readUInt32BE(4)]).toEqual([
    Math.round(box.width) * 8,
    Math.round(box.height) * 8,
  ])
  // Over the whole frame but its controls' corners: the tiles' edges at
  // 512 px cross it.
  const difference = await pngScreenDifference(page, png, screen, 0.15)
  expect(difference.mean).toBeLessThan(6)
})

// A blank stack passes the screenshot test above, so this one draws something
// it can tell from a blank: two Space Ranger sections whose 1 × 1 white tissue
// image (500 µm across at its scale factor) is a plane at each depth once
// Images is on, and not once it is off.
test('draws the sections’ images as planes in the 3D stack @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1000, height: 760 })
  await routeVisiumSpaceRangerFixture(page, '/visium-stack-a')
  await routeVisiumSpaceRangerFixture(page, '/visium-stack-b')
  await page.route('**/visium-stack.json', (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        version: 1,
        name: 'Visium stack',
        datasets: [
          {
            dataset: new URL('/visium-stack-a/', baseURL).toString(),
            name: 'A',
            coordinateSystem: 'block',
            z: 0,
          },
          {
            dataset: new URL('/visium-stack-b/', baseURL).toString(),
            name: 'B',
            coordinateSystem: 'block',
            z: 10,
          },
        ],
      }),
    }),
  )
  const link = new URLSearchParams({
    collection: new URL('/visium-stack.json', baseURL).toString(),
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 'A', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await bar.getByRole('button', { name: 'Stack in 3D' }).click()
  const stack = page.getByRole('region', { name: '3D section stack' })
  await expect(stack.locator('canvas')).toHaveCount(1)
  await expect(stack.locator('.viewport-message')).toHaveCount(0, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await page.waitForTimeout(1_000)
  const frame = page.getByRole('img', { name: '3D section stack canvas area' })
  const cellsOnly = await frame.screenshot()

  const images = stack.getByRole('switch', { name: 'Images' })
  await expect(images).toHaveAttribute('aria-checked', 'false')
  await images.click()
  await expect(stack.getByText(/^Images drawn at up to 1 × 1 pixels/)).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await page.waitForTimeout(1_000)
  const withImages = await frame.screenshot()
  // Two translucent white planes over black: the canvas is much lighter.
  expect(
    (await pngScreenDifference(page, withImages, cellsOnly, 0.15)).mean,
  ).toBeGreaterThan(10)

  await images.click()
  await page.waitForTimeout(1_000)
  const off = await frame.screenshot()
  expect((await pngScreenDifference(page, off, cellsOnly, 0.15)).mean).toBeLessThan(2)
})

// The mean and largest difference of each colour between the PNG, scaled to
// the screenshot's size, and the screenshot, over the middle of the frame
// with `margin` of each side left out.
async function pngScreenDifference(
  page: Page,
  png: Buffer,
  screen: Buffer,
  margin: number,
): Promise<{ readonly mean: number; readonly largest: number }> {
  return page.evaluate(
    async ({ pngBase64, screenBase64, margin }) => {
      const decode = (base64: string) =>
        createImageBitmap(
          new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))]),
        )
      const [saved, shown] = await Promise.all([decode(pngBase64), decode(screenBase64)])
      const pixels = (image: ImageBitmap) => {
        const canvas = document.createElement('canvas')
        canvas.width = shown.width
        canvas.height = shown.height
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('No 2D canvas.')
        context.imageSmoothingQuality = 'high'
        context.drawImage(image, 0, 0, shown.width, shown.height)
        return context.getImageData(
          Math.floor(shown.width * margin),
          Math.floor(shown.height * margin),
          Math.floor(shown.width * (1 - 2 * margin)),
          Math.floor(shown.height * (1 - 2 * margin)),
        ).data
      }
      const [a, b] = [pixels(saved), pixels(shown)]
      let total = 0
      let largest = 0
      for (let index = 0; index < a.length; index += 4) {
        for (let channel = 0; channel < 3; channel += 1) {
          const delta = Math.abs((a[index + channel] ?? 0) - (b[index + channel] ?? 0))
          total += delta
          largest = Math.max(largest, delta)
        }
      }
      return { mean: total / ((a.length / 4) * 3), largest }
    },
    {
      pngBase64: png.toString('base64'),
      screenBase64: screen.toString('base64'),
      margin,
    },
  )
}

// Serves src/test/fixtures/<folder>/<name> (see make_fixtures.py and the
// other scripts there) at /<name>, with byte ranges, suffix ranges and HEAD
// as a bucket answers them: sharded Zarr v3 arrays read their index from the
// end of a shard.
async function routeFixtureFolder(page: Page, folder: string, name: string) {
  await page.route(`**/${name}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname
    let bytes: Buffer

    try {
      bytes = await readFile(
        new URL(`../../src/test/fixtures/${folder}${path}`, import.meta.url),
      )
    } catch {
      await route.fulfill({
        status: 404,
        headers: { 'Access-Control-Allow-Origin': '*' },
      })
      return
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(route.request().headers()['range'] ?? '')
    const suffix = match !== null && match[1] === ''
    const start =
      match === null ? 0 : suffix ? bytes.byteLength - Number(match[2]) : Number(match[1])
    const end =
      match === null || suffix || match[2] === ''
        ? bytes.byteLength - 1
        : Math.min(bytes.byteLength - 1, Number(match[2]))
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(end - start + 1),
      ...(match === null
        ? {}
        : { 'Content-Range': `bytes ${start}-${end}/${bytes.byteLength}` }),
    }
    await route.fulfill(
      route.request().method() === 'HEAD'
        ? { status: 200, headers }
        : {
            status: match === null ? 200 : 206,
            headers,
            body: bytes.subarray(start, end + 1),
          },
    )
  })
}

// Serves src/test/fixtures/icechunk/<repository> (see make_fixtures.py there)
// at the same path.
async function routeIcechunkFixture(page: Page, repository: string) {
  await routeFixtureFolder(page, 'icechunk', repository)
}

test('loads AnnData from an Icechunk repository with gene expression @smoke @cross-browser', async ({
  page,
}) => {
  test.setTimeout(120_000)

  await routeIcechunkFixture(page, 'anndata.icechunk')
  await page.goto('/')

  const repositoryUrl = new URL('/anndata.icechunk', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(repositoryUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  await expectLogEntry(page, /Icechunk AnnData ready: 6 cells, 4 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'Gapdh', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    '3 of 6 cells have Gapdh',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
})

// Two Visium sections in one AnnData file (scanpy concat layout): obs
// `library_id`, `in_tissue` with 3 of 10 spots per row off the tissue, and a
// hires image per library. GeneB is expressed only in section-B.
async function createTwoLibraryVisiumH5ad(): Promise<Uint8Array> {
  const h5wasm = (await import('h5wasm')).default
  const { FS } = await h5wasm.ready
  const fileName = `/playwright-${randomUUID()}.h5ad`
  const libraries = ['section-A', 'section-B']
  const rows = libraries.flatMap((_library, library) =>
    Array.from({ length: 100 }, (_spot, spot) => {
      const row = Math.floor(spot / 10)
      const col = (row % 2) + (spot % 10) * 2
      return {
        library,
        row,
        col,
        x: 200 + col * 100,
        y: 200 + row * 100 * Math.sqrt(3),
        inTissue: spot % 10 < 7 ? 1 : 0,
      }
    }),
  )
  const file = new h5wasm.File(fileName, 'w')
  const obs = file.create_group('obs')
  obs.create_attribute('_index', '_index')
  obs.create_attribute('column-order', [
    'in_tissue',
    'array_row',
    'array_col',
    'library_id',
  ])
  obs.create_dataset({ name: '_index', data: rows.map((_row, index) => `spot-${index}`) })
  obs.create_dataset({
    name: 'in_tissue',
    data: new Int32Array(rows.map((row) => row.inTissue)),
  })
  obs.create_dataset({
    name: 'array_row',
    data: new Int32Array(rows.map((row) => row.row)),
  })
  obs.create_dataset({
    name: 'array_col',
    data: new Int32Array(rows.map((row) => row.col)),
  })
  const library = obs.create_group('library_id')
  library.create_attribute('encoding-type', 'categorical')
  library.create_dataset({ name: 'categories', data: libraries })
  library.create_dataset({
    name: 'codes',
    data: new Int8Array(rows.map((row) => row.library)),
  })
  const varGroup = file.create_group('var')
  varGroup.create_attribute('_index', '_index')
  varGroup.create_dataset({ name: '_index', data: ['GeneA', 'GeneB'] })
  file.create_dataset({
    name: 'X',
    data: new Float32Array(
      rows.flatMap((row) => [row.library === 0 ? 2 : 0, row.library]),
    ),
    shape: [rows.length, 2],
  })
  file.create_group('obsm').create_dataset({
    name: 'spatial',
    data: new Float64Array(rows.flatMap((row) => [row.x, row.y])),
    shape: [rows.length, 2],
  })
  const spatial = file.create_group('uns').create_group('spatial')

  for (const id of libraries) {
    const group = spatial.create_group(id)
    const scalefactors = group.create_group('scalefactors')
    scalefactors.create_dataset({ name: 'tissue_hires_scalef', data: 0.1 })
    scalefactors.create_dataset({ name: 'spot_diameter_fullres', data: 130 })
    group.create_group('images').create_dataset({
      name: 'hires',
      data: new Uint8Array(40 * 30 * 3).fill(id === 'section-A' ? 200 : 120),
      shape: [30, 40, 3],
    })
  }

  file.close()
  const bytes = FS.readFile(fileName)
  FS.unlink(fileName)
  return bytes
}

test('switches Visium libraries and off-tissue spots and keeps them in the link @smoke @cross-browser', async ({
  page,
}) => {
  await routeH5adBytes(page, '/two-sections.h5ad', await createTwoLibraryVisiumH5ad())
  await page.goto('/')

  const datasetUrl = new URL('/two-sections.h5ad', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(datasetUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  // The library is a view option in the info drawer; off-tissue spots and the
  // tissue image are in the Spots and Image sections.
  const info = await openControls(page, 'view-options')
  const visiumPanel = info.getByRole('region', { name: 'Visium dataset' })
  await expect(visiumPanel).toContainText('70 × 55 µm (30 off tissue hidden)', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const library = visiumPanel.getByTitle('Visium library to show')
  await expect(library).toHaveValue('section-A')
  await expect(page).toHaveURL(/vimg=hires/)
  await expect(page).toHaveURL(/vlib=section-A/)

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('GeneB')
  await genesPanel.getByRole('button', { name: 'GeneB', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /0 of 70 spots have GeneB/,
  )

  // The library switch reloads from the link, which follows within 160 ms.
  await expect(page).toHaveURL(/genes=GeneB/)
  await openControls(page, 'view-options')
  await library.selectOption('section-B')
  await expectLogEntry(page, /Visium library section-B: 70 spots/)
  await expect(page).toHaveURL(/vlib=section-B/)
  // The gene selection survives the reload.
  await openControls(page, 'genes')
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /70 of 70 spots have GeneB/,
  )

  const spots = await openControls(page, 'spot-options')
  await spots.getByLabel('Show off-tissue spots', { exact: true }).check()
  await expect(visiumPanel).toContainText('100 × 55 µm (incl. 30 off tissue)')
  await expect(page).toHaveURL(/voff=1/)
  const image = await openControls(page, 'tissue-image')
  await image.getByTitle('Visium tissue image to show').selectOption('')
  await expect(page).toHaveURL(/vimg=none/)

  // A fresh page opened from the link restores all three choices, and the
  // open drawer and sections (panel=).
  await page.reload()
  await expect(visiumPanel).toContainText('100 × 55 µm (incl. 30 off tissue)', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(library).toHaveValue('section-B')
  await expect(spots.getByLabel('Show off-tissue spots', { exact: true })).toBeChecked()
  await expect(image.getByTitle('Visium tissue image to show')).toHaveValue('')
})

test('loads a Space Ranger Visium folder as 55 um spots with its tissue image @smoke @cross-browser', async ({
  page,
}) => {
  await routeVisiumSpaceRangerFixture(page)
  await page.goto('/')

  const datasetUrl = new URL('/visium-smoke/', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(datasetUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  const info = await openControls(page, 'view-options')
  const visiumPanel = info.getByRole('region', { name: 'Visium dataset' })
  await expect(visiumPanel).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(visiumPanel).toContainText('Visium (Space Ranger)')
  await expect(visiumPanel).toContainText('36 × 55 µm')
  await expect(visiumPanel).toContainText('smoke-library')
  await expect(visiumPanel).toContainText('0.5 µm per pixel (array row/column fit')
  const image = await openControls(page, 'tissue-image')
  await expect(image.getByTitle('Visium tissue image to show')).toHaveValue('hires')
  await expectLogEntry(page, /Visium ready: 36 spots, 3 genes/)
  await expectLogEntry(page, /Visium hires tissue image ready/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(
    page
      .getByRole('complementary', { name: 'Layers' })
      .getByRole('button', { name: /^Transcripts/ }),
  ).toHaveCount(0)

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('Gad1')
  await genesPanel.getByRole('button', { name: 'Gad1', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /18 of 36 spots have Gad1/,
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
})

test('shows the full-resolution image a Visium manifest names, in the spots’ pixels @smoke', async ({
  page,
}) => {
  // The microscope image Space Ranger was given: a plain TIFF that states
  // no pixel size, drawn at the spots' 0.5 µm per pixel.
  await routeRangeFiles(page, '/visium-fullres-image', {
    'image.tif': tinyTiff(1600, 1300, 8, (x, y) => (x + y) % 256),
  })
  await page.goto('/')
  const imageUrl = new URL('/visium-fullres-image/image.tif', page.url()).toString()
  await routeVisiumSpaceRangerFixture(page, '/visium-fullres', {
    'explorer.json': {
      type: 'application/json',
      body: Buffer.from(
        JSON.stringify({
          version: 1,
          platform: 'visium',
          files: { fullresImage: imageUrl },
        }),
      ),
    },
  })

  const datasetUrl = new URL('/visium-fullres/explorer.json', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(datasetUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  const image = await openControls(page, 'tissue-image')
  const choice = image.getByTitle('Visium tissue image to show')
  await expect(choice).toHaveValue('hires', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(choice.locator('option')).toHaveText([
    'None',
    'High-res',
    'Full resolution',
  ])

  await choice.selectOption('fullres')
  await expectLogEntry(page, /Morphology image ready/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(choice).toHaveValue('fullres')
  await expect(page).toHaveURL(/vimg=fullres/)

  // Back to the high-res picture: a second reload, which reads it again.
  await choice.selectOption('hires')
  await expect(
    page
      .getByRole('region', { name: 'Activity log' })
      .getByText(/Visium hires tissue image ready/),
  ).toHaveCount(2, { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(choice).toHaveValue('hires')
})

// A MERSCOPE region folder as the instrument writes it: three cells with
// 19-digit IDs, three genes and two Blank columns, and boundaries with one row
// per cell per z plane (src/test/fixtures/merscope); `transcripts` adds its
// detected_transcripts.csv. Other paths answer 404, so detection falls
// through to MERSCOPE.
async function routeMerscopeFixture(
  page: Page,
  folder = '/merscope-smoke',
  options: { readonly vzg?: boolean; readonly transcripts?: boolean } = {},
) {
  const fixtures = 'src/test/fixtures/merscope'
  const files: Record<string, { body: Buffer; type: string }> = {
    ...(options.vzg === true
      ? {
          // The .vzg's name carries the run, so a manifest names it.
          'explorer.json': {
            type: 'application/json',
            body: Buffer.from(
              JSON.stringify({
                version: 1,
                platform: 'merscope',
                files: { vzg: 'region_0.vzg' },
              }),
            ),
          },
          'region_0.vzg': {
            type: 'application/zip',
            body: await readFile(`${fixtures}/region_0.vzg`),
          },
        }
      : {}),
    'cell_by_gene.csv': {
      type: 'text/csv',
      body: await readFile(`${fixtures}/cell_by_gene.csv`),
    },
    'cell_metadata.csv': {
      type: 'text/csv',
      body: await readFile(`${fixtures}/cell_metadata.csv`),
    },
    'cell_boundaries.parquet': {
      type: 'application/octet-stream',
      body: await readFile(`${fixtures}/cell_boundaries.parquet`),
    },
    ...(options.transcripts === true
      ? {
          'detected_transcripts.csv': {
            type: 'text/csv',
            body: await readFile(`${fixtures}/detected_transcripts.csv`),
          },
        }
      : {}),
  }

  await page.route(`**${folder}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(folder.length + 1)
    const file = files[path]

    if (file === undefined) {
      await route.fulfill({ status: 404 })
      return
    }

    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Content-Length': String(file.body.byteLength),
      'Content-Type': file.type,
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers()['range'] ?? '')

    if (range !== null && route.request().method() !== 'HEAD') {
      const start = Number(range[1])
      const end = Math.min(Number(range[2]) + 1, file.body.byteLength)
      await route.fulfill({
        status: 206,
        headers: { ...headers, 'Content-Length': String(end - start) },
        body: file.body.subarray(start, end),
      })
      return
    }

    await route.fulfill(
      route.request().method() === 'HEAD'
        ? { status: 200, headers }
        : { status: 200, headers, body: file.body },
    )
  })
}

// a11y-ui review ISS-162: Auto contrast is a secondary button; warning
// yellow is for warnings.
test('draws Auto contrast as a secondary button @smoke @cross-browser', async ({
  page,
}) => {
  await routeMerscopeFixture(page, '/merscope-vzg', { vzg: true })
  await page.goto('/')
  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/merscope-vzg/', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  const image = await openControls(page, 'image')
  const auto = image.getByRole('button', { name: 'DAPI auto contrast' })
  await expect(auto).toBeVisible()
  const look = await auto.evaluate((button) => {
    const style = getComputedStyle(button)
    const tokens = getComputedStyle(document.documentElement)
    const probe = document.createElement('i')
    document.body.append(probe)
    const colour = (token: string) => {
      probe.style.color = tokens.getPropertyValue(token)
      return getComputedStyle(probe).color
    }
    const result = {
      background: style.backgroundColor,
      surface: colour('--surface-3'),
      warning: colour('--warning'),
    }
    probe.remove()
    return result
  })
  expect(look.background).toBe(look.surface)
  expect(look.background).not.toBe(look.warning)
})

test('shows a MERSCOPE .vzg stain and switches it off @smoke', async ({ page }) => {
  await routeMerscopeFixture(page, '/merscope-vzg', { vzg: true })
  await page.goto('/')

  const datasetUrl = new URL('/merscope-vzg/', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(datasetUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  await expectLogEntry(page, /MERSCOPE ready: 3 cells/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  const image = await openControls(page, 'image')
  await expect(image.getByTitle('MERSCOPE stain to show')).toHaveValue('DAPI')
  await expect(image.getByTitle('MERSCOPE z plane to show')).toContainText('z3 (19 KiB)')
  await expect(image.getByLabel('Image channels')).toContainText('DAPI')

  await image.getByTitle('MERSCOPE stain to show').selectOption('')
  await expectLogEntry(page, /MERSCOPE image change: none/)
  await expect(page).toHaveURL(/mimg=none/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(
    (await openControls(page, 'image')).getByTitle('MERSCOPE stain to show'),
  ).toHaveValue('', { timeout: H5AD_LOAD_TIMEOUT_MS })
})

// Plan 26: Cell Query measures the .vzg stain under each cell, a disc of
// the Radius field's 5 µm as MERSCOPE cells have no area. The fixture's
// cells' DAPI means at 2 µm/px are about 1,927, 1,987 and 1,430
// (tifffile and numpy), and 1,810, 1,926 and 1,304 at 0.5 µm/px.
test('finds MERSCOPE cells by a stain measured under each @smoke', async ({ page }) => {
  test.setTimeout(120_000)
  await routeMerscopeFixture(page, '/merscope-vzg', { vzg: true })
  await page.goto('/')

  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/merscope-vzg/', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /MERSCOPE ready: 3 cells/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })

  const query = await openControls(page, 'query')
  const addCondition = query.getByRole('combobox', { name: 'Add condition' })
  const mean = addCondition.locator('optgroup[label="Image"] option', {
    hasText: /^DAPI mean \(2 µm\/px, radius 5 µm\)$/,
  })
  await addCondition.selectOption((await mean.getAttribute('value')) ?? '')
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  const from = query.getByRole('spinbutton', { name: 'From' })
  await from.fill('1700')
  await from.press('Enter')

  await expect(query.getByText('2 of 3 cells match')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page).toHaveURL(
    /[#&]query=image%3Amean%3A2%3Ar5%3A[^&]*%7Cat-least%7C1700/,
  )
  await expect(query.getByRole('spinbutton', { name: 'Radius' })).toHaveValue('5')
  await expectLogEntry(page, /Cell query: measured DAPI at level 2 in /)

  const findings: AxeFindings = new Map()
  await openControls(page, 'query')
  await collectAxeFindings(page, 'MERSCOPE fixture, image condition', findings)
  expectAxeFindingsMatchBaseline(findings)

  // A finer level is another column, measured again.
  await query.getByRole('combobox', { name: 'Resolution' }).selectOption({ index: 0 })
  await expect(
    query.getByTitle('DAPI mean (0.5 µm/px, radius 5 µm)', { exact: true }),
  ).toBeVisible()
  await expect(query.getByText('2 of 3 cells match')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(page, /Cell query: measured DAPI at level 0 in /)
})

// Plan 26, M2: a SpatialData store's OME-Zarr image, measured chunk by
// chunk. The store (src/test/fixtures/spatialdata/make_image_store.py) has 6
// cells at the centres of 24 µm blocks of one value each: DAPI 500 to 5,500
// in steps of 1,000, and CD3 4,000 and 1,000 in turn. Discs of the Radius
// field's 5 µm stay inside the blocks, so they measure those values.
test('finds SpatialData cells by image channels measured under each @smoke', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeFixtureFolder(page, 'spatialdata', 'image_cells.zarr')
  await page.goto('/')

  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/image_cells.zarr', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /SpatialData ready: 6 cells/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })

  const query = await openControls(page, 'query')
  const addCondition = query.getByRole('combobox', { name: 'Add condition' })
  const option = (label: RegExp) =>
    addCondition.locator('optgroup[label="Image"] option', { hasText: label })
  await addCondition.selectOption(
    (await option(/^DAPI mean \(2 µm\/px, radius 5 µm\)$/).getAttribute('value')) ?? '',
  )
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  const from = query.getByRole('spinbutton', { name: 'From' })
  await from.fill('3000')
  await from.press('Enter')

  await expect(query.getByText('3 of 6 cells match')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page).toHaveURL(
    /[#&]query=image%3Amean%3A1%3Ar5%3AChannel%3A0%7Cat-least%7C3000/,
  )
  await expectLogEntry(page, /Cell query: measured DAPI at level 1 in /)
  // Each level's read is at most its chunks decoded.
  await expect(
    query.getByRole('combobox', { name: 'Resolution' }).locator('option'),
  ).toHaveText(['1 µm/px, under 0.1 MiB', '2 µm/px, under 0.1 MiB (default)'])

  // CD3 above Otsu's threshold over at least half of each disc.
  await addCondition.selectOption(
    (await option(/^CD3 % above [\d,]+ \(2 µm\/px, radius 5 µm\)$/).getAttribute(
      'value',
    )) ?? '',
  )
  await query.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(query.getByText('1 of 6 cells match')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const findings: AxeFindings = new Map()
  await openControls(page, 'query')
  await collectAxeFindings(page, 'SpatialData fixture, image conditions', findings)
  expectAxeFindingsMatchBaseline(findings)

  // The finer level, measured again.
  await query
    .getByRole('combobox', { name: 'Resolution' })
    .first()
    .selectOption({ index: 0 })
  await expect(
    query.getByTitle('DAPI mean (1 µm/px, radius 5 µm)', { exact: true }),
  ).toBeVisible()
  await expect(query.getByText('1 of 6 cells match')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(page, /Cell query: measured DAPI at level 0 in /)
})

// Plan 10: a store's other images in the coordinate system shown are added as
// layers, placed by the store's transformations, and a link reopens them so.
// image_layers.zarr (make_image_store.py) adds `overview`, scaled by 2 into
// global, beside `stain`.
test("adds a SpatialData store's other image as a layer placed by the store @smoke", async ({
  page,
}) => {
  test.setTimeout(120_000)
  await routeFixtureFolder(page, 'spatialdata', 'image_layers.zarr')
  await page.goto('/')
  const storeUrl = new URL('/image_layers.zarr', page.url()).toString()

  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(storeUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /SpatialData ready: 6 cells/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })

  const image = await openControls(page, 'image')
  const storeImages = image.getByRole('group', { name: 'Store images' })
  await storeImages.getByRole('button', { name: 'Add overview' }).click()
  await expect(storeImages.getByRole('button', { name: 'overview added' })).toBeDisabled({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(image.getByRole('list', { name: 'Custom image layers' })).toContainText(
    'overview',
  )
  await expectLogEntry(
    page,
    /Custom layer overview placed by the store's transformations/,
  )
  await expect(page).toHaveURL(
    new RegExp(`[#&]customImageUrl=${encodeURIComponent(`${storeUrl}/images/overview`)}`),
  )

  // The link opens the layer through the store again.
  await page.reload()
  await expectLogEntry(page, /Custom layer ready: 1 channel/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(
    page,
    /Custom layer overview placed by the store's transformations/,
  )
})

// a11y-ui review ISS-152: a panel beside opens with the main view's image and
// cell boundaries, so two sections compare like with like.
test('opens a panel beside with the main view’s image and boundaries @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeMerscopeFixture(page, '/beside-layers/a', { vzg: true })
  await routeMerscopeFixture(page, '/beside-layers/b', { vzg: true })
  await page.route('**/beside-layers/collection.json', (route) =>
    route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        name: 'Two regions',
        datasets: [
          { dataset: 'a/', name: 'A' },
          { dataset: 'b/', name: 'B' },
        ],
      }),
    }),
  )
  const folder = new URL('/beside-layers/', baseURL).toString()
  await page.goto(
    `/#${new URLSearchParams({ collection: `${folder}collection.json`, dataset: `${folder}a/` }).toString()}`,
  )
  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  const cells = await openControls(page, 'cell-appearance')
  await expect(cells.getByLabel('Cell boundaries', { exact: true })).toBeChecked()

  const bar = page.getByRole('navigation', { name: 'Collection' })
  await bar.getByRole('button', { name: 'Show B beside' }).click()
  const panel = page.getByRole('region', { name: 'B', exact: true })
  await expect(
    panel.getByRole('button', { name: 'Show the image of B' }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(
    panel.getByRole('button', { name: 'Show the cell boundaries of B' }),
  ).toHaveAttribute('aria-pressed', 'true')
})

test('loads a MERSCOPE region folder with its cell outlines and genes @smoke @cross-browser', async ({
  page,
}) => {
  await routeMerscopeFixture(page)
  await page.goto('/')

  const datasetUrl = new URL('/merscope-smoke/', page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(datasetUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  await expectLogEntry(page, /MERSCOPE ready: 3 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(page, /2 Blank columns summed into blank_count/)
  await expect(
    page.getByRole('status').filter({ hasText: 'MERSCOPE · 3 cells' }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('complementary', { name: 'Layers' })
      .getByRole('button', { name: /^Transcripts/ }),
  ).toHaveCount(0)

  const cellsPanel = await openControls(page, 'cell-appearance')
  await expect(cellsPanel.getByLabel('Cell boundaries', { exact: true })).toBeChecked()
  await expectLogEntry(page, /MERSCOPE cell boundaries ready: 3 cells at z plane 3/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('GENE_B')
  await genesPanel.getByRole('button', { name: 'GENE_B', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /1 of 3 cells has GENE_B/,
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await expect(genesPanel.getByRole('button', { name: 'Blank-0' })).toHaveCount(0)
})

// detected_transcripts.csv is read whole when Transcripts is first shown:
// its 8 transcripts are exact points, 6 in cells and 2 in none.
test('shows the transcripts of a MERSCOPE region @smoke', async ({ page }) => {
  await routeMerscopeFixture(page, '/merscope-transcripts', { transcripts: true })
  const transcriptRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/detected_transcripts.csv')) {
      transcriptRequests.push(request.method())
    }
  })
  await page.goto('/')

  await openControls(page, 'open-dataset')
  await page
    .getByLabel('Dataset or image URL')
    .fill(new URL('/merscope-transcripts/', page.url()).toString())
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /MERSCOPE ready: 3 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  // Detection asks only for its size.
  expect(transcriptRequests).toEqual(['HEAD'])

  const transcriptsPanel = await openControls(page, 'transcripts')
  await page.getByRole('checkbox', { name: 'Show transcripts', exact: true }).check()
  const summary = transcriptsPanel.getByLabel('Transcript overlay summary')
  await expect(summary).toContainText('detected_transcripts.csv', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(summary).toContainText(/Rendered\s*8(?!\d)/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(transcriptsPanel.getByLabel('Top transcript groups')).toContainText(
    'GENE_B',
  )
  expect(transcriptRequests).toEqual(['HEAD', 'GET'])
})

// A legacy CosMx run's flat files under their run prefix
// (src/test/cosmxFixtures.ts), opened by the count matrix's address: the
// other files are found beside it. Other paths answer 404.
test('loads a CosMx run from its count matrix with outlines and genes @smoke', async ({
  page,
}) => {
  const folder = '/cosmx-smoke'
  const files = cosmxRunFiles('Run1', LEGACY_RUN)

  await page.route(`**${folder}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(folder.length + 1)
    const text = files[name]

    if (text === undefined) {
      await route.fulfill({ status: 404 })
      return
    }

    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Content-Length': String(Buffer.byteLength(text)),
      'Content-Type': 'text/csv',
    }
    await route.fulfill(
      route.request().method() === 'HEAD'
        ? { status: 200, headers }
        : { status: 200, headers, body: text },
    )
  })
  await page.goto('/')

  const datasetUrl = new URL(`${folder}/Run1_exprMat_file.csv`, page.url()).toString()
  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(datasetUrl)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  await expectLogEntry(page, /CosMx ready: 3 cells, 2 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(page, /2 control columns summed per cell; pixel size unknown/)
  await expect(
    page.getByRole('status').filter({ hasText: 'CosMx · 3 cells' }),
  ).toBeVisible()
  // The legacy files record no pixel size.
  await expectLogEntry(page, /These CosMx files do not record a pixel size/)

  const cellsPanel = await openControls(page, 'cell-appearance')
  await expect(cellsPanel.getByLabel('Cell boundaries', { exact: true })).toBeChecked()
  await expectLogEntry(page, /CosMx cell boundaries ready: 3 cells/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('GENE_B')
  await genesPanel.getByRole('button', { name: 'GENE_B', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /2 of 3 cells have GENE_B/,
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await expect(genesPanel.getByRole('button', { name: 'NegPrb3' })).toHaveCount(0)
})

// A little-endian, uncompressed, single-strip grayscale TIFF of `bits`-bit
// samples, value(x, y) at each pixel, with an optional ImageDescription
// (OME-XML for an OME-TIFF).
function tinyTiff(
  width: number,
  height: number,
  bits: 8 | 32,
  value: (x: number, y: number) => number,
  description?: string,
): Buffer {
  const bytesPerSample = bits / 8
  const pixels = Buffer.alloc(width * height * bytesPerSample)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * bytesPerSample

      if (bits === 8) pixels.writeUInt8(value(x, y), offset)
      else pixels.writeUInt32LE(value(x, y), offset)
    }
  }

  const ASCII = 2
  const SHORT = 3
  const LONG = 4
  const pixelOffset = 8
  const text =
    description === undefined ? null : Buffer.from(`${description}\0`, 'latin1')
  // [tag, type, value, count]; the description's value is its offset.
  const entries: readonly (readonly [number, number, number, number])[] = [
    [256, LONG, width, 1],
    [257, LONG, height, 1],
    [258, SHORT, bits, 1],
    [259, SHORT, 1, 1],
    [262, SHORT, 1, 1],
    ...(text === null ? [] : [[270, ASCII, 0, text.byteLength] as const]),
    [273, LONG, pixelOffset, 1],
    [277, SHORT, 1, 1],
    [278, LONG, height, 1],
    [279, LONG, pixels.byteLength, 1],
  ]
  const ifdOffset = pixelOffset + pixels.byteLength + (pixels.byteLength % 2)
  const ifd = Buffer.alloc(2 + entries.length * 12 + 4)
  ifd.writeUInt16LE(entries.length, 0)
  entries.forEach(([tag, type, entryValue, count], index) => {
    const offset = 2 + index * 12
    ifd.writeUInt16LE(tag, offset)
    ifd.writeUInt16LE(type, offset + 2)
    ifd.writeUInt32LE(count, offset + 4)
    if (type === ASCII) ifd.writeUInt32LE(ifdOffset + ifd.byteLength, offset + 8)
    else if (type === SHORT) ifd.writeUInt16LE(entryValue, offset + 8)
    else ifd.writeUInt32LE(entryValue, offset + 8)
  })
  const header = Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0])
  header.writeUInt32LE(ifdOffset, 4)

  return Buffer.concat([
    header,
    pixels,
    Buffer.alloc(ifdOffset - pixelOffset - pixels.byteLength),
    ifd,
    ...(text === null ? [] : [text]),
  ])
}

// Serves files under `folder` with HEAD and Range requests, as object
// storage does; other paths answer 404.
async function routeRangeFiles(
  page: Page,
  folder: string,
  files: Readonly<Record<string, Buffer>>,
) {
  await page.route(`**${folder}/**`, async (route) => {
    const request = route.request()
    const body = files[new URL(request.url()).pathname.slice(folder.length + 1)]

    if (body === undefined) {
      await route.fulfill({
        status: 404,
        headers: { 'Access-Control-Allow-Origin': '*' },
      })
      return
    }

    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
      'Accept-Ranges': 'bytes',
      'Content-Type': 'application/octet-stream',
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers()['range'] ?? '')

    if (request.method() === 'HEAD' || range === null) {
      await route.fulfill({
        status: 200,
        headers: { ...headers, 'Content-Length': String(body.byteLength) },
        ...(request.method() === 'HEAD' ? {} : { body }),
      })
      return
    }

    const start = Number(range[1])
    const end = Math.min(
      body.byteLength - 1,
      range[2] === '' ? body.byteLength - 1 : Number(range[2]),
    )
    await route.fulfill({
      status: 206,
      headers: {
        ...headers,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${body.byteLength}`,
      },
      body: body.subarray(start, end + 1),
    })
  })
}

test('draws contrast edits from tiles decoded once, with one set of workers @smoke @cross-browser', async ({
  page,
  baseURL,
}) => {
  // Tiles hold their samples as decoded and are windowed as they are drawn
  // (B1), so an edit decodes nothing; the decode workers stay one set.
  const started: string[] = []
  const alive = new Set<object>()
  page.on('worker', (worker) => {
    if (!worker.url().includes('tileDecode')) return
    started.push(worker.url())
    alive.add(worker)
    worker.on('close', () => alive.delete(worker))
  })
  await page.addInitScript(() => {
    const decodes = { count: 0 }
    Object.assign(window, { tileDecodes: decodes })
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (!String(url).includes('tileDecode')) return
        const post = this.postMessage.bind(this) as (
          message: unknown,
          transfer: Transferable[],
        ) => void
        this.postMessage = ((message: unknown, transfer: Transferable[]) => {
          // A tile decode, rather than auto-contrast samples or the like.
          if (
            typeof message === 'object' &&
            message !== null &&
            'bytes' in message &&
            !['sampling', 'measure', 'stripRows', 'labelTrace', 'pixels'].some(
              (key) => key in message,
            )
          ) {
            decodes.count += 1
          }
          post(message, transfer)
        }) as Worker['postMessage']
      }
    }
  })
  const decodes = () =>
    page.evaluate(
      () => (window as unknown as { tileDecodes: { count: number } }).tileDecodes.count,
    )
  // One channel, named in the OME-XML, so the Image section has its contrast.
  const omeXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">',
    '<Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" Type="uint8"',
    ' SizeX="64" SizeY="64" SizeC="1" SizeZ="1" SizeT="1"',
    ' PhysicalSizeX="0.5" PhysicalSizeY="0.5">',
    '<Channel ID="Channel:0:0" Name="rings" SamplesPerPixel="1"/>',
    '<TiffData IFD="0" PlaneCount="1"/></Pixels></Image></OME>',
  ].join('')
  await routeRangeFiles(page, '/contrast-smoke', {
    'slide.ome.tif': tinyTiff(64, 64, 8, (x, y) => (x * 4 + y) % 256, omeXml),
  })
  const folder = new URL('/contrast-smoke/', baseURL).toString()
  await page.goto(`/#dataset=${encodeURIComponent(`${folder}slide.ome.tif`)}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
  ).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const image = await openControls(page, 'image')
  const maximum = image.getByLabel('rings maximum')
  await expect.poll(() => started.length).toBeGreaterThan(0)
  const brightness = async () => {
    const [red = 0, green = 0, blue = 0] = await meanImageColour(page)
    return red + green + blue
  }
  await maximum.fill('250')
  await expect.poll(brightness).toBeGreaterThan(20)
  await page.waitForTimeout(500)
  const decoded = await decodes()
  const before = await brightness()

  for (let edit = 1; edit <= 10; edit += 1) {
    await maximum.fill(String(250 - edit * 10))
    await page.waitForTimeout(200)
  }

  // A window ending at 150 rather than 250 draws the rings brighter.
  await expect.poll(brightness).toBeGreaterThan(before * 1.3)
  expect(await decodes()).toBe(decoded)
  await page.waitForTimeout(1000)
  expect(alive.size).toBeLessThanOrEqual(8)
})

test('opens a Xenium run zipped whole, its workers reading from the zip @smoke', async ({
  baseURL,
  page,
}) => {
  // The private-bucket Xenium run, zipped without compression as `zip -0 -r`
  // does: DuckDB reads its cells and a worker its outlines, from the zip.
  const folder = 'tests/e2e/fixtures/private-s3/xenium'
  const names = [
    'cell_boundaries.parquet',
    'cells.parquet',
    'experiment.xenium',
    'explorer.json',
    'gene_panel.json',
    'morphology.ome.tif',
  ]
  const zip = zipArchive(
    await Promise.all(
      names.map(async (name) => ({
        name: `run_outs/${name}`,
        data: new Uint8Array(await readFile(`${folder}/${name}`)),
      })),
    ),
  )
  const paths: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/zipped-xenium/')) paths.push(path)
  })
  await routeRangeFiles(page, '/zipped-xenium', { 'run_outs.zip': Buffer.from(zip) })
  const url = new URL('/zipped-xenium/run_outs.zip', baseURL).toString()
  await page.goto(`/#dataset=${encodeURIComponent(url)}`)

  await expectLogEntry(page, /Dataset ready: 12 cells/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  // Every read went to the zip itself, none to a path inside it.
  expect(paths.length).toBeGreaterThan(0)
  expect(paths.filter((path) => path !== '/zipped-xenium/run_outs.zip')).toEqual([])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test("has no accessibility violations in an image's channel controls @smoke", async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  const findings: AxeFindings = new Map()
  const omeXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">',
    '<Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" Type="uint8"',
    ' SizeX="64" SizeY="64" SizeC="1" SizeZ="1" SizeT="1"',
    ' PhysicalSizeX="0.5" PhysicalSizeY="0.5">',
    '<Channel ID="Channel:0:0" Name="rings" SamplesPerPixel="1"/>',
    '<TiffData IFD="0" PlaneCount="1"/></Pixels></Image></OME>',
  ].join('')
  await routeRangeFiles(page, '/channels-axe', {
    'slide.ome.tif': tinyTiff(64, 64, 8, (x, y) => (x * 4 + y) % 256, omeXml),
  })
  const slide = new URL('/channels-axe/slide.ome.tif', baseURL).toString()

  // Wide, as the review measured, and at phone width, where the layers are a
  // sheet that opens from its handle.
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.goto(`/#dataset=${encodeURIComponent(slide)}`)
    await expect(
      page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
    ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
    // Under 860 px the layers are a sheet, opened from its handle, whose
    // name also holds "Image".
    const layers = page.getByRole('complementary', { name: 'Layers' })
    if (width < 860) {
      await layers.getByRole('button', { name: /^Layers(?! panel$)/ }).click()
    }
    const section = layers.getByRole('heading', { level: 3 }).getByTitle(/ Image$/)
    if ((await section.getAttribute('aria-expanded')) !== 'true') await section.click()
    await expect(layers.getByRole('img', { name: 'rings histogram' })).toBeVisible()
    await collectAxeFindings(page, `image channel controls, ${width} px`, findings)
  }

  // The image again in a panel beside the main view, with its own channels
  // in a popover (plan 30-D8).
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/#dataset=${encodeURIComponent(slide)}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const image = await openControls(page, 'image')
  await image.getByRole('button', { name: 'Show beside' }).click()
  const panel = page.getByRole('region', { name: /, beside$/ })
  await panel.getByRole('button', { name: /^Channels of / }).click()
  await expect(panel.getByRole('dialog', { name: /^Image of / })).toBeVisible()
  await collectAxeFindings(page, 'image beside, channels popover', findings)

  // The panel's view is a Tab stop, with the keyboard focus ring on it.
  await page.keyboard.press('Escape')
  const view = panel.getByRole('img', { name: /, beside view$/ })
  await view.focus()
  await expect(view).toBeFocused()
  await collectAxeFindings(page, 'image beside, panel view focused', findings)

  expectAxeFindingsMatchBaseline(findings)
})

test('draws an image channel in the colour picked for it @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  // OME Color -16776961 is 0xFF0000FF: the channel opens red.
  const omeXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">',
    '<Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" Type="uint8"',
    ' SizeX="64" SizeY="64" SizeC="1" SizeZ="1" SizeT="1"',
    ' PhysicalSizeX="0.5" PhysicalSizeY="0.5">',
    '<Channel ID="Channel:0:0" Name="rings" Color="-16776961" SamplesPerPixel="1"/>',
    '<TiffData IFD="0" PlaneCount="1"/></Pixels></Image></OME>',
  ].join('')
  await routeRangeFiles(page, '/colour-smoke', {
    'slide.ome.tif': tinyTiff(64, 64, 8, (x, y) => (x * 4 + y) % 256, omeXml),
  })
  const folder = new URL('/colour-smoke/', baseURL).toString()
  await page.goto(`/#dataset=${encodeURIComponent(`${folder}slide.ome.tif`)}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const image = await openControls(page, 'image')

  await expect
    .poll(async () => {
      const [red = 0, green = 0] = await meanImageColour(page)
      return red > 20 && green === 0
    })
    .toBe(true)

  // The tiles already drawn are redrawn in the new colour (EXP-043).
  await image.getByLabel('rings color').fill('#00ff00')
  await expect
    .poll(async () => {
      const [red = 0, green = 0] = await meanImageColour(page)
      return green > 20 && red === 0
    })
    .toBe(true)
})

test("draws an image in its loaded tiles' window while it is auto-contrasted, with provisionalContrast @smoke", async ({
  baseURL,
  page,
}) => {
  // Dim 8-bit samples, 20 to 51: nearly black in the type's 0–255 window.
  const omeXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">',
    '<Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" Type="uint8"',
    ' SizeX="64" SizeY="64" SizeC="1" SizeZ="1" SizeT="1"',
    ' PhysicalSizeX="0.5" PhysicalSizeY="0.5">',
    '<Channel ID="Channel:0:0" Name="dim" Color="-1" SamplesPerPixel="1"/>',
    '<TiffData IFD="0" PlaneCount="1"/></Pixels></Image></OME>',
  ].join('')
  await routeRangeFiles(page, '/provisional-contrast', {
    'slide.ome.tif': tinyTiff(64, 64, 8, (x, y) => 20 + ((x + y) % 32), omeXml),
  })
  // Auto-contrast's code loads when it starts; held, it does not finish.
  let releaseAutoContrast = () => {}
  const autoContrastHeld = new Promise<void>((resolve) => {
    releaseAutoContrast = resolve
  })
  await page.route('**/morphologyContrast*', async (route) => {
    await autoContrastHeld
    await route.continue()
  })
  const brightness = async () => {
    const [red = 0, green = 0, blue = 0] = await meanImageColour(page)
    return (red + green + blue) / 3
  }
  const slide = new URL('/provisional-contrast/slide.ome.tif', baseURL).toString()

  const imageLoaded = page.getByRole('status').filter({ hasText: 'Image · 1 channel' })

  // Without the option, the image waits for auto-contrast in the dark.
  await page.goto(`/#dataset=${encodeURIComponent(slide)}`)
  await expect(imageLoaded).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const image = await openControls(page, 'image')
  await expect(image.getByLabel('dim maximum')).toHaveValue('255')
  // Read back unpremultiplied, the mean is about the windowed value: 36 of
  // 255 in the type's window, about 128 in the tiles' (20 to 51).
  await expect.poll(brightness).toBeGreaterThan(0)
  expect(await brightness()).toBeLessThan(60)

  // A new document: a hash change alone keeps the open dataset.
  await page.goto('about:blank')
  await page.goto(`/#dataset=${encodeURIComponent(slide)}&provisionalContrast=1`)
  await expect(imageLoaded).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const provisional = await openControls(page, 'image')
  await expect.poll(brightness).toBeGreaterThan(90)
  // The channel keeps the type's window until auto-contrast sets one.
  await expect(provisional.getByLabel('dim maximum')).toHaveValue('255')
  await expect(page).toHaveURL(/provisionalContrast=1/)

  releaseAutoContrast()
  await expect(provisional.getByLabel('dim maximum')).not.toHaveValue('255')
  expect(await brightness()).toBeGreaterThan(90)
})

// The mean red, green and blue over the middle of the image canvas.
async function meanImageColour(page: Page): Promise<readonly number[]> {
  return meanCanvasColour(page.locator('canvas.morphology-canvas'))
}

// The mean red, green and blue over the middle of the first of `canvases`,
// or none before it is drawn.
async function meanCanvasColour(canvases: Locator): Promise<readonly number[]> {
  return canvases.evaluateAll((elements) => {
    const canvas = elements[0] instanceof HTMLCanvasElement ? elements[0] : null
    const context = canvas?.getContext('2d')
    if (canvas === null || context === null || context === undefined) return []
    const width = Math.floor(canvas.width * 0.4)
    const height = Math.floor(canvas.height * 0.4)
    const { data } = context.getImageData(
      Math.floor(canvas.width * 0.3),
      Math.floor(canvas.height * 0.3),
      width,
      height,
    )
    const sums = [0, 0, 0]
    for (let index = 0; index < data.length; index += 4) {
      sums[0] += data[index] ?? 0
      sums[1] += data[index + 1] ?? 0
      sums[2] += data[index + 2] ?? 0
    }
    return sums.map((sum) => sum / (width * height))
  })
}

// A 2D OME-Zarr (Zarr v2, one level) of 64 × 64 pixels at 0.5 µm under
// `prefix`, each channel a bright ramp, named and coloured in `omero`.
function omeZarr2dFiles(
  prefix: string,
  channels: readonly { readonly label: string; readonly color: string }[],
): Record<string, Buffer> {
  const json = (value: unknown) => Buffer.from(JSON.stringify(value))
  const size = 64
  const files: Record<string, Buffer> = {
    [`${prefix}/.zgroup`]: json({ zarr_format: 2 }),
    [`${prefix}/.zattrs`]: json({
      multiscales: [
        {
          version: '0.4',
          axes: [
            { name: 'c', type: 'channel' },
            { name: 'y', type: 'space', unit: 'micrometer' },
            { name: 'x', type: 'space', unit: 'micrometer' },
          ],
          datasets: [
            {
              path: '0',
              coordinateTransformations: [{ type: 'scale', scale: [1, 0.5, 0.5] }],
            },
          ],
        },
      ],
      omero: {
        channels: channels.map(({ label, color }) => ({
          label,
          color,
          active: true,
          window: { start: 0, end: 255, min: 0, max: 255 },
        })),
      },
    }),
    [`${prefix}/0/.zarray`]: json({
      zarr_format: 2,
      shape: [channels.length, size, size],
      chunks: [1, size, size],
      dtype: '|u1',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    }),
  }
  channels.forEach((_channel, index) => {
    files[`${prefix}/0/${index}/0/0`] = Buffer.from(
      Uint8Array.from({ length: size * size }, (_v, i) => 128 + (i % 128)),
    )
  })
  return files
}

// A value of the link's hash, as the app last wrote it.
function linkValue(page: Page, key: string): string | null {
  return new URLSearchParams(new URL(page.url()).hash.slice(1)).get(key)
}

// Drags from the middle of `target` by `dx` pixels, as a pan.
async function dragBy(page: Page, target: Locator, dx: number): Promise<void> {
  const box = await target.boundingBox()
  expect(box).not.toBeNull()
  if (box === null) return
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 10 })
  await page.mouse.up()
}

test('shows an OME-Zarr image beside itself, with channels and a link of its own @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeRangeFiles(
    page,
    '/beside-smoke',
    omeZarr2dFiles('a.ome.zarr', [
      { label: 'nuclei', color: 'FF0000' },
      { label: 'membrane', color: '00FF00' },
    ]),
  )
  const image = new URL('/beside-smoke/a.ome.zarr', baseURL).toString()
  await page.goto(`/#dataset=${encodeURIComponent(image)}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 2 channels' }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })
  const main = page.locator('.viewer-main-tile')
  const mainCanvas = main.locator('canvas.morphology-canvas')
  await expect
    .poll(async () => {
      const [red = 0, green = 0] = await meanCanvasColour(mainCanvas)
      return red > 20 && green > 20
    })
    .toBe(true)

  // The same image beside the main view, linked, with both channels on as
  // in the main view (plan 30-D8).
  const section = await openControls(page, 'image')
  await section.getByRole('button', { name: 'Show beside' }).click()
  const panel = page.getByRole('region', { name: /, beside$/ })
  const panelCanvas = panel.locator('canvas.morphology-canvas')
  const linkToggle = panel.getByRole('button', { name: /^Link .* to the main view$/ })
  await expect(linkToggle).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(async () => {
      const [red = 0, green = 0] = await meanCanvasColour(panelCanvas)
      return red > 20 && green > 20
    })
    .toBe(true)

  // The panel's channels are its own: membrane off there only (D5).
  await panel.getByRole('button', { name: /^Channels of / }).click()
  const popover = panel.getByRole('dialog', { name: /^Image of / })
  await popover.getByRole('checkbox', { name: 'membrane' }).uncheck()
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await expect
    .poll(async () => {
      const [red = 0, green = -1] = await meanCanvasColour(panelCanvas)
      return red > 20 && green === 0
    })
    .toBe(true)
  const [, mainGreen = 0] = await meanCanvasColour(mainCanvas)
  expect(mainGreen).toBeGreaterThan(20)
  await expect.poll(() => linkValue(page, 'compareChannels')).toBe('Channel:0')
  await expect.poll(() => linkValue(page, 'view')).not.toBeNull()

  // Unlinked, panning the panel leaves the main view where it is, and the
  // link keeps the panel's own view (D2, D6).
  await linkToggle.click()
  await expect(linkToggle).toHaveAttribute('aria-pressed', 'false')
  const mainView = linkValue(page, 'view')
  await dragBy(page, panelCanvas, 120)
  await expect.poll(() => linkValue(page, 'compareLink')).toMatch(/^0,/)
  expect(linkValue(page, 'view')).toBe(mainView)

  // Linked again where it is: an offset, which panning the panel keeps as
  // it moves the main view; Reset drops it.
  await linkToggle.click()
  await expect(linkToggle).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => linkValue(page, 'compareLink')).toMatch(/^1,-?[\d.]+,/)
  const offset = linkValue(page, 'compareLink')
  const reset = panel.getByRole('button', { name: /^Reset the offset of / })
  await expect(reset).toBeEnabled()
  await dragBy(page, panelCanvas, -80)
  await expect.poll(() => linkValue(page, 'view')).not.toBe(mainView)
  expect(linkValue(page, 'compareLink')).toBe(offset)
  await reset.click()
  await expect(reset).toBeDisabled()
  await expect.poll(() => linkValue(page, 'compareLink')).toBeNull()
})

// Plan 27 with plan 30's panels: the screenshot holds the image beside
// itself too, where it lies, in the panel's own channels.
test('saves a screenshot of the image beside itself, each viewer in its own channels @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeRangeFiles(
    page,
    '/beside-screenshot',
    omeZarr2dFiles('a.ome.zarr', [
      { label: 'nuclei', color: 'FF0000' },
      { label: 'membrane', color: '00FF00' },
    ]),
  )
  const image = new URL('/beside-screenshot/a.ome.zarr', baseURL).toString()
  await page.goto(`/#dataset=${encodeURIComponent(image)}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 2 channels' }),
  ).toBeVisible({ timeout: H5AD_LOAD_TIMEOUT_MS })

  // The panel shows nuclei alone; the main view both channels.
  const section = await openControls(page, 'image')
  await section.getByRole('button', { name: 'Show beside' }).click()
  const panel = page.getByRole('region', { name: /, beside$/ })
  await panel.getByRole('button', { name: /^Channels of / }).click()
  await panel
    .getByRole('dialog', { name: /^Image of / })
    .getByRole('checkbox', { name: 'membrane' })
    .uncheck()
  await page.keyboard.press('Escape')
  await expect
    .poll(async () => {
      const [red = 0, green = -1] = await meanCanvasColour(
        panel.locator('canvas.morphology-canvas'),
      )
      return red > 20 && green === 0
    })
    .toBe(true)
  // The views keep still.
  await page.waitForTimeout(1_000)
  const main = await page
    .locator('.viewer-main-tile')
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  const beside = await panel.boundingBox()
  if (main === null || beside === null) throw new Error('A viewer has no box.')

  await page.getByRole('button', { name: 'Screenshot' }).click()
  const dialog = page.getByRole('dialog', { name: 'Screenshot', exact: true })
  await dialog.getByRole('button', { name: '1×' }).click()
  for (const mark of ['Scale bar', 'Legend', 'Axes', 'Selections', 'Names']) {
    await dialog.getByRole('checkbox', { name: mark }).uncheck()
  }
  const downloading = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save PNG' }).click()
  const png = await readFile(await (await downloading).path())

  // The main view, the 1 px line, then the panel.
  const panelX = Math.round(beside.x - main.x)
  const chunks = pngChunks(png)
  expect([chunks[0]?.data.readUInt32BE(0), chunks[0]?.data.readUInt32BE(4)]).toEqual([
    panelX + Math.round(beside.width),
    Math.round(main.height),
  ])
  const description = chunks
    .filter((chunk) => chunk.type === 'tEXt')
    .map((chunk) => chunk.data.toString('latin1'))
    .find((text) => text.startsWith('Description\0'))
  expect(description).toMatch(/, beside: x .* per pixel; 1× scale$/)

  // Each viewer's middle in its own channels: red and green in the main
  // view, red alone in the panel.
  const colours = await page.evaluate(
    async ({ pngBase64, split }) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(pngBase64), (char) => char.charCodeAt(0))]),
      )
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('No 2D canvas.')
      context.drawImage(bitmap, 0, 0)
      const mean = (x: number, width: number) => {
        const { data } = context.getImageData(
          Math.floor(x + width * 0.4),
          Math.floor(bitmap.height * 0.4),
          Math.floor(width * 0.2),
          Math.floor(bitmap.height * 0.2),
        )
        const sums = [0, 0, 0]
        for (let index = 0; index < data.length; index += 4) {
          sums[0] += data[index] ?? 0
          sums[1] += data[index + 1] ?? 0
          sums[2] += data[index + 2] ?? 0
        }
        return sums.map((sum) => sum / (data.length / 4))
      }
      return {
        main: mean(0, split - 1),
        panel: mean(split, bitmap.width - split),
        line: [
          ...context.getImageData(split - 1, Math.floor(bitmap.height / 2), 1, 1).data,
        ],
      }
    },
    { pngBase64: png.toString('base64'), split: panelX },
  )
  const [mainRed = 0, mainGreen = 0] = colours.main
  const [panelRed = 0, panelGreen = -1] = colours.panel
  expect({ mainRed: mainRed > 20, mainGreen: mainGreen > 20 }).toEqual({
    mainRed: true,
    mainGreen: true,
  })
  expect({ panelRed: panelRed > 20, panelGreen }).toEqual({
    panelRed: true,
    panelGreen: 0,
  })
  // The line between them in the border colour, as on screen.
  expect(colours.line.slice(0, 3)).toEqual([0x3a, 0x39, 0x34])
})

// a11y-ui review ISS-102: a collection's dataset being opened is named by its
// collection label, in the top bar and the loading list, and linking or
// unlinking a panel beside is said in the page's status line.
test('names an opening collection dataset by its label and says a panel unlinked @smoke @cross-browser', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  const bytes = await createTinyH5adFixture()
  await routeH5adBytes(page, '/g102/c1.h5ad', bytes)
  // The second dataset is held, so its opening stays on screen.
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/g102/c2.h5ad', async (route) => {
    await held
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(bytes.byteLength),
      'Content-Type': 'application/octet-stream',
    }
    await route.fulfill(
      route.request().method() === 'HEAD'
        ? { status: 200, headers }
        : { status: 200, headers, body: Buffer.from(bytes) },
    )
  })
  await page.route('**/g102/collection.json', (route) =>
    route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        name: 'Two controls',
        datasets: [
          { dataset: 'c1.h5ad', name: 'Control 1' },
          { dataset: 'c2.h5ad', name: 'Control 2' },
        ],
      }),
    }),
  )
  const folder = new URL('/g102/', baseURL).toString()
  await page.goto(
    `/#${new URLSearchParams({ collection: `${folder}collection.json`, dataset: `${folder}c1.h5ad` }).toString()}`,
  )
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(
    bar.getByRole('button', { name: 'Control 1', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })

  await bar.getByRole('button', { name: 'Control 2', exact: true }).click()
  await expect(page.locator('.shell-summary')).toHaveText('Opening Control 2…')
  await expect(page.getByRole('status', { name: 'Active loading tasks' })).toContainText(
    'Control 2',
  )
  await expect(page.locator('.shell-summary')).not.toContainText('c2.h5ad')
  release()
  await expect(
    bar.getByRole('button', { name: 'Control 2', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })

  await bar.getByRole('button', { name: 'Show Control 1 beside' }).click()
  // This panel opens unlinked; linking and unlinking it are both said.
  const link = page.getByRole('button', { name: 'Link Control 1 to the main view' })
  await expect(link).toHaveAttribute('aria-pressed', 'false', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const announcer = page.locator('#app-announcer')
  await link.click()
  await expect(link).toHaveAttribute('aria-pressed', 'true')
  await expect(announcer).toHaveText('Control 1 linked to the main view')
  await link.click()
  await expect(link).toHaveAttribute('aria-pressed', 'false')
  await expect(announcer).toHaveText('Control 1 unlinked: it pans and zooms on its own')
})

// a11y-ui review ISS-074, ISS-082, ISS-171: the collection's description in
// Dataset info, a section button reached by Tab scrolled into the bar, and
// Previews drawn with its own icon.
test('describes the collection, scrolls a tabbed section into the bar and draws Previews apart @smoke @cross-browser', async ({
  baseURL,
  browserName,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1024, height: 768 })
  const bytes = await createTinyH5adFixture()
  const names = Array.from({ length: 10 }, (_, index) => `Section ${index + 1}`)
  for (let index = 1; index <= names.length; index += 1) {
    await routeH5adBytes(page, `/g53/s${index}.h5ad`, bytes)
  }
  await page.route('**/g53/collection.json', (route) =>
    route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        name: 'Ten sections',
        description: 'Ten serial sections of one sample, 5 µm apart.',
        datasets: names.map((name, index) => ({
          dataset: `s${index + 1}.h5ad`,
          name,
        })),
      }),
    }),
  )
  const folder = new URL('/g53/', baseURL).toString()
  await page.goto(
    `/#${new URLSearchParams({ collection: `${folder}collection.json`, dataset: `${folder}s1.h5ad` }).toString()}`,
  )
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(
    bar.getByRole('button', { name: 'Section 1', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })

  // Previews is a grid of thumbnails, not the image layers' picture.
  await expect(
    bar.getByRole('button', { name: 'Previews' }).locator('svg circle'),
  ).toHaveCount(0)

  // The first section button the strip cuts, reached by Tab from the one
  // before it, is scrolled whole into the strip.
  const strip = bar.locator('.collection-bar-groups')
  const cut = await strip.evaluate((groups) => {
    const right = groups.getBoundingClientRect().right
    const buttons = [...groups.querySelectorAll<HTMLElement>('.collection-bar-dataset')]
    return buttons.findIndex((button) => button.getBoundingClientRect().right > right + 1)
  })
  expect(cut).toBeGreaterThan(0)
  await bar.getByRole('button', { name: `Show ${names[cut - 1] ?? ''} beside` }).focus()
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  const tabbed = bar.getByRole('button', { name: names[cut] ?? '', exact: true })
  await expect(tabbed).toBeFocused()
  await expect
    .poll(() =>
      strip.evaluate((groups) => {
        const button = document.activeElement?.getBoundingClientRect()
        const box = groups.getBoundingClientRect()
        return (
          button !== undefined &&
          button.left >= box.left - 1 &&
          button.right <= box.right + 1
        )
      }),
    )
    .toBe(true)

  // Dataset info names the collection and what it holds.
  await page.getByRole('button', { name: 'Dataset info' }).click()
  const about = page.getByRole('region', { name: 'About this collection' })
  await expect(about).toContainText('Ten sections')
  await expect(about).toContainText('Ten serial sections of one sample, 5 µm apart.')
})

test('shows a collection section’s image beside the open one without opening it @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeRangeFiles(page, '/beside-collection', {
    ...omeZarr2dFiles('a.ome.zarr', [
      { label: 'nuclei', color: 'FF0000' },
      { label: 'membrane', color: '00FF00' },
    ]),
    ...omeZarr2dFiles('b.ome.zarr', [{ label: 'dapi', color: '0000FF' }]),
    // Two slides, not registered: no coordinateSystem.
    'collection.json': Buffer.from(
      JSON.stringify({
        version: 1,
        name: 'Beside smoke',
        datasets: [
          { dataset: 'a.ome.zarr', name: 'A' },
          { dataset: 'b.ome.zarr', name: 'B' },
        ],
      }),
    ),
  })
  const folder = new URL('/beside-collection/', baseURL).toString()
  const link = new URLSearchParams({
    collection: `${folder}collection.json`,
    dataset: `${folder}a.ome.zarr`,
  })
  await page.goto(`/#${link.toString()}`)
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(bar.getByRole('button', { name: 'A', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )

  // B has no cells, so its panel reads its image at once, unlinked as it
  // is not registered to A (plan 30-D1, D4).
  await bar.getByRole('button', { name: 'Show B beside' }).click()
  const panel = page.getByRole('region', { name: 'B', exact: true })
  await expect(
    panel.getByRole('button', { name: 'Link B to the main view' }),
  ).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(async () => {
      const [red = -1, green = -1, blue = 0] = await meanCanvasColour(
        panel.locator('canvas.morphology-canvas'),
      )
      return blue > 20 && red === 0 && green === 0
    })
    .toBe(true)

  // A stays the open dataset, its image in its own channels.
  await expect(bar.getByRole('button', { name: 'A', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  )
  const [red = 0, green = 0, blue = -1] = await meanCanvasColour(
    page.locator('.viewer-main-tile canvas.morphology-canvas'),
  )
  expect({ red: red > 20, green: green > 20, blue }).toEqual({
    red: true,
    green: true,
    blue: 0,
  })
  expect(linkValue(page, 'dataset')).toBe(`${folder}a.ome.zarr`)
  await expect.poll(() => linkValue(page, 'compare')).toBe(`${folder}b.ome.zarr`)
})

test('previews each image of a collection in the bar, in the main view’s channels @smoke', async ({
  baseURL,
  page,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await routeRangeFiles(page, '/image-previews', {
    ...omeZarr2dFiles('a.ome.zarr', [
      { label: 'nuclei', color: 'FF0000' },
      { label: 'membrane', color: '00FF00' },
    ]),
    ...omeZarr2dFiles('b.ome.zarr', [{ label: 'dapi', color: '0000FF' }]),
    'collection.json': Buffer.from(
      JSON.stringify({
        version: 1,
        name: 'Image previews',
        datasets: [
          { dataset: 'a.ome.zarr', name: 'A' },
          { dataset: 'b.ome.zarr', name: 'B' },
        ],
      }),
    ),
  })
  const folder = new URL('/image-previews/', baseURL).toString()
  await page.goto(
    `/#${new URLSearchParams({ collection: `${folder}collection.json` }).toString()}`,
  )
  const bar = page.getByRole('navigation', { name: 'Collection' })
  const picture = (name: string) =>
    bar
      .getByRole('button', { name, exact: true })
      .locator('.collection-bar-preview canvas')

  // Neither has cells: each shows its picture, drawn in its own channels, the
  // open one's and the other's alike.
  await expect
    .poll(
      async () => {
        const [red = -1, green = -1, blue = 0] = await meanCanvasColour(picture('B'))
        return blue > 20 && red === 0 && green === 0
      },
      { timeout: H5AD_LOAD_TIMEOUT_MS },
    )
    .toBe(true)
  await expect
    .poll(
      async () => {
        const [red = 0, green = 0, blue = -1] = await meanCanvasColour(picture('A'))
        return red > 20 && green > 20 && blue === 0
      },
      { timeout: H5AD_LOAD_TIMEOUT_MS },
    )
    .toBe(true)
  await expect(bar.getByText('No cells to preview')).toHaveCount(0)

  // A's picture follows the main view's channels; B, whose channel the main
  // view does not have, keeps its own.
  const image = await openControls(page, 'image')
  await image.getByRole('checkbox', { name: 'membrane' }).uncheck()
  await expect
    .poll(async () => {
      const [red = 0, green = -1, blue = -1] = await meanCanvasColour(picture('A'))
      return red > 20 && green === 0 && blue === 0
    })
    .toBe(true)
  const [red = -1, green = -1, blue = 0] = await meanCanvasColour(picture('B'))
  expect({ red, green, blue: blue > 20 }).toEqual({ red: 0, green: 0, blue: true })

  // The main view's contrast is offered, and kept in the link.
  const contrast = bar.getByRole('button', { name: "Use the main view's contrast" })
  await expect(contrast).toHaveAttribute('aria-pressed', 'false')
  await contrast.click()
  await expect(contrast).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => linkValue(page, 'collectionContrast')).toBe('main')
})

test('draws an imported label mask and WKT outlines over an image @smoke @cross-browser', async ({
  page,
  baseURL,
}) => {
  // A 64 x 64 image with four 32-bit labels, one past 65,535 as Cellpose
  // writes them over that many cells, and two WKT polygons in pixels.
  await routeRangeFiles(page, '/segmentation-smoke', {
    'slide.tif': tinyTiff(64, 64, 8, (x, y) => (x + y) % 256),
    'mask.tif': tinyTiff(64, 64, 32, (x, y) =>
      x < 16 && y < 16
        ? 1
        : x >= 40 && y < 16
          ? 70_000
          : x < 16 && y >= 40
            ? 3
            : x >= 40 && y >= 40
              ? 4
              : 0,
    ),
    'cells.csv': Buffer.from(
      'cell_id,geometry\na,"POLYGON ((2 2, 20 2, 20 20, 2 20, 2 2))"\nb,"POLYGON ((30 30, 60 30, 45 60, 30 30))"\n',
    ),
  })
  const folder = new URL('/segmentation-smoke/', baseURL).toString()
  await page.goto(
    `/#dataset=${encodeURIComponent(`${folder}slide.tif`)}&segmentation=${encodeURIComponent(`${folder}mask.tif`)}&panel=segmentation`,
  )

  const section = page.locator('[data-layer-section="segmentation"]')
  await expect(section).toContainText('Label TIFF · 64 × 64', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(section).toContainText('4 outlines drawn.', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page).toHaveURL(/segmentation=.*mask\.tif/)

  await section.getByRole('button', { name: 'Remove mask.tif' }).click()
  await section.getByLabel('Segmentation URL').fill(`${folder}cells.csv`)
  await section.getByRole('button', { name: 'Load', exact: true }).click()
  await expect(section).toContainText('WKT · 2', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(section).toContainText('2 outlines drawn.', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(page).toHaveURL(/segmentation=.*cells\.csv/)
})

// Plan 34: a segmentation's outlines or a mask's labels as the image's cells,
// each channel measured under them.
// a11y-ui review ISS-112: imported GeoJSON shapes are listed in the legend
// by name and colour, and their checkboxes show or hide them.
test('lists imported GeoJSON shapes in the legend by name and colour @smoke @cross-browser', async ({
  page,
  baseURL,
}) => {
  await routeRangeFiles(page, '/legend-shapes', {
    ...omeZarr2dFiles('slide.ome.zarr', [{ label: 'DAPI', color: '0000FF' }]),
  })
  const slide = new URL('/legend-shapes/slide.ome.zarr', baseURL).toString()
  await page.goto(`/#dataset=${encodeURIComponent(slide)}`)
  await expect(
    page.getByRole('status').filter({ hasText: 'Image · 1 channel' }),
  ).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  const polygon = (x: number, name: string, color: number[]) => ({
    type: 'Feature',
    properties: { name, classification: { name, color } },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, 4],
          [x + 20, 4],
          [x + 20, 24],
          [x, 24],
          [x, 4],
        ],
      ],
    },
  })
  const shapes = await openControls(page, 'shapes')
  await shapes.getByLabel('Import GeoJSON').setInputFiles({
    name: 'regions.geojson',
    mimeType: 'application/geo+json',
    buffer: Buffer.from(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          polygon(2, 'Tumour region', [200, 30, 30]),
          polygon(30, 'Tumour region', [200, 30, 30]),
          polygon(2, 'Stroma region', [30, 30, 200]),
        ],
      }),
    ),
  })
  await expect(shapes).toContainText('3 loaded')

  const legend = page.getByRole('region', { name: 'Legend' })
  await expect(legend).toContainText('GeoJSON shapes')
  // One row per name and colour, with its shapes.
  await expect(legend).toContainText(/Tumour region\s*2/)
  await expect(legend).toContainText(/Stroma region\s*1/)
  const stroma = legend.getByRole('checkbox', { name: /Stroma region/ })
  await expect(stroma).toBeChecked()
  await stroma.uncheck()
  await expect(stroma).not.toBeChecked()
})

test('turns a label mask and polygons into the image’s cells @smoke', async ({
  page,
  baseURL,
}) => {
  // A 64 x 64 image of two channels, a mask of three labels over it and two
  // polygons in pixels.
  await routeRangeFiles(page, '/cells-smoke', {
    ...omeZarr2dFiles('slide.ome.zarr', [
      { label: 'DAPI', color: '0000FF' },
      { label: 'CD3', color: '00FF00' },
    ]),
    'mask.tif': tinyTiff(64, 64, 32, (x, y) =>
      x < 16 && y < 16 ? 1 : x >= 40 && y < 16 ? 70_000 : x < 16 && y >= 40 ? 3 : 0,
    ),
    'cells.csv': Buffer.from(
      'cell_id,geometry\na,"POLYGON ((2 2, 20 2, 20 20, 2 20, 2 2))"\nb,"POLYGON ((40 40, 60 40, 60 60, 40 60, 40 40))"\n',
    ),
  })
  const folder = new URL('/cells-smoke/', baseURL).toString()
  // A link's `cells=` measures the mask's labels at its level (34-D9).
  await page.goto(
    `/#dataset=${encodeURIComponent(`${folder}slide.ome.zarr`)}&segmentation=${encodeURIComponent(`${folder}mask.tif`)}&cells=0&panel=segmentation`,
  )

  const section = page.locator('[data-layer-section="segmentation"]')
  await expect(page.getByText('Image with cells · 3 cells · 2 channels')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(section).toContainText('Measured at level 0')
  await expect(page.getByRole('button', { name: 'Plots' })).toBeEnabled()
  expect(linkValue(page, 'cells')).toBe('0')

  // Image Only goes back to the image and its outlines.
  await section.getByRole('button', { name: 'Image Only' }).click()
  await expect(section).toContainText('3 outlines drawn.', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect.poll(() => linkValue(page, 'cells')).toBeNull()

  // Polygons become cells from the button.
  await section.getByRole('button', { name: 'Remove mask.tif' }).click()
  await section.getByLabel('Segmentation URL').fill(`${folder}cells.csv`)
  await section.getByRole('button', { name: 'Load', exact: true }).click()
  await expect(section).toContainText('2 outlines drawn.', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await section.getByRole('button', { name: 'Measure Cells' }).click()
  await expect(page.getByText('Image with cells · 2 cells · 2 channels')).toBeVisible({
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect.poll(() => linkValue(page, 'cells')).toBe('0')
})

test('offers Segment Region on an image without fetching the model @smoke', async ({
  page,
  baseURL,
}) => {
  // A 64 x 64 image of two channels; CI has no GPU, so nothing is run.
  await routeRangeFiles(page, '/segment-smoke', {
    ...omeZarr2dFiles('slide.ome.zarr', [
      { label: 'DAPI', color: '0000FF' },
      { label: 'CD3', color: '00FF00' },
    ]),
  })
  const modelRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('huggingface.co')) modelRequests.push(request.url())
  })
  const folder = new URL('/segment-smoke/', baseURL).toString()
  await page.goto(
    `/#dataset=${encodeURIComponent(`${folder}slide.ome.zarr`)}&panel=segmentation`,
  )

  const group = page.locator('.segment-region')
  await expect(group).toContainText('Segment Region', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(group).toContainText('Input 1')
  await expect(group.getByLabel('Region', { exact: true })).toHaveValue('view')
  await expect(group).toContainText('64 × 64 px')
  await expect(group.getByRole('button', { name: 'Run', exact: true })).toBeVisible()
  expect(modelRequests).toEqual([])
})

// Plan 45, M2: a link's segment= fills the group, and nothing is fetched or
// run until Run.
test('fills Segment Region from a link without fetching the model @smoke', async ({
  page,
  baseURL,
}) => {
  await routeRangeFiles(page, '/segment-link-smoke', {
    ...omeZarr2dFiles('slide.ome.zarr', [
      { label: 'DAPI', color: '0000FF' },
      { label: 'CD3', color: '00FF00' },
    ]),
  })
  const modelRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('huggingface.co')) modelRequests.push(request.url())
  })
  const folder = new URL('/segment-link-smoke/', baseURL).toString()
  const segment = 'inputs:sum(dapi|CD3);diameter:20;minsize:30;norm:CD3~5~180'
  await page.goto(
    `/#${new URLSearchParams({
      dataset: `${folder}slide.ome.zarr`,
      panel: 'segmentation',
      segment,
    }).toString()}`,
  )

  const group = page.locator('.segment-region')
  const input = group.getByRole('group', { name: 'Input 1' })
  await expect(input).toContainText('DAPI', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect(input).toContainText('CD3')
  await expect(group.getByRole('group', { name: 'Input 2' })).toHaveCount(0)
  await expect(group.getByLabel('Diameter')).toHaveValue('20')
  await expect(group.getByLabel('Minimum size')).toHaveValue('30')
  await expect(group.getByLabel('CD3 low')).toHaveValue('5')
  await expect(group.getByRole('button', { name: 'Run', exact: true })).toBeVisible()
  // Kept as written until a setting changes.
  await expect.poll(() => linkValue(page, 'segment')).toBe(segment)

  // The diameter is folded away until opened (a11y-ui review ISS-195).
  await expect(group.getByLabel('Diameter')).toBeHidden()
  await group.getByText('Diameter and normalisation').click()
  await group.getByLabel('Diameter').fill('25')
  await group.getByLabel('Diameter').press('Enter')
  await expect
    .poll(() => linkValue(page, 'segment'))
    .toBe('inputs:sum(DAPI|CD3);diameter:25;minsize:30;norm:CD3~5~180')
  expect(modelRequests).toEqual([])
})

// Plan 46, D13: a link names StarDist and its thresholds; nothing is
// fetched or run until Run.
test('offers StarDist in Segment Region from a link without fetching it @smoke', async ({
  page,
  baseURL,
}) => {
  await routeRangeFiles(page, '/segment-stardist-smoke', {
    ...omeZarr2dFiles('slide.ome.zarr', [
      { label: 'DAPI', color: '0000FF' },
      { label: 'CD3', color: '00FF00' },
    ]),
  })
  const modelRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('huggingface.co')) modelRequests.push(request.url())
  })
  const folder = new URL('/segment-stardist-smoke/', baseURL).toString()
  const segment = 'model:stardist;inputs:CD3;prob:0.6'
  await page.goto(
    `/#${new URLSearchParams({
      dataset: `${folder}slide.ome.zarr`,
      panel: 'segmentation',
      segment,
    }).toString()}`,
  )

  const group = page.locator('.segment-region')
  await expect(group.getByLabel('Model', { exact: true })).toHaveValue('stardist', {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect(group.getByRole('group', { name: 'Input 1' })).toContainText('CD3')
  // One input, and no diameter.
  await expect(group.getByRole('button', { name: 'Add Input' })).toHaveCount(0)
  await expect(group.getByLabel('Diameter')).toHaveCount(0)
  await expect(group).toContainText('StarDist downloads 6 MB the first time it runs.')
  await expect.poll(() => linkValue(page, 'segment')).toBe(segment)

  await group.getByText('Thresholds', { exact: true }).click()
  await expect(group.getByLabel('Probability threshold')).toHaveValue('0.6')
  await group.getByLabel('Overlap threshold').fill('0.4')
  await group.getByLabel('Overlap threshold').press('Enter')
  await expect
    .poll(() => linkValue(page, 'segment'))
    .toBe('model:stardist;inputs:CD3;prob:0.6;nms:0.4')

  // Cellpose-SAM keeps its own inputs and thresholds.
  await group.getByLabel('Model', { exact: true }).selectOption('cellpose-sam')
  await expect(group.getByLabel('Flow threshold')).toBeVisible()
  await expect(group.getByRole('button', { name: 'Add Input' })).toBeVisible()
  expect(modelRequests).toEqual([])
})

// Plan 45, M3: a Xenium run's image has a Segmentation section of its own,
// holding Segment Region alone; CI has no GPU, so nothing is run.
test("offers Segment Region on a Xenium run's image without fetching the model @smoke", async ({
  page,
  baseURL,
}) => {
  const folder = 'tests/e2e/fixtures/private-s3/xenium'
  const names = [
    'cell_boundaries.parquet',
    'cells.parquet',
    'experiment.xenium',
    'explorer.json',
    'gene_panel.json',
    'morphology.ome.tif',
  ]
  await routeRangeFiles(
    page,
    '/segment-xenium-smoke',
    Object.fromEntries(
      await Promise.all(
        names.map(async (name) => [name, await readFile(`${folder}/${name}`)] as const),
      ),
    ),
  )
  const modelRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('huggingface.co')) modelRequests.push(request.url())
  })
  const url = new URL('/segment-xenium-smoke/', baseURL).toString()
  await page.goto(`/#dataset=${encodeURIComponent(url)}&panel=segmentation`)

  await expectLogEntry(page, /Morphology image ready/, { timeout: H5AD_LOAD_TIMEOUT_MS })
  const layers = page.getByRole('complementary', { name: 'Layers' })
  await expect(layers.getByRole('button', { name: /^Segmentation/ })).toContainText(
    'No preview',
  )
  const group = page.locator('.segment-region')
  await expect(group).toContainText('Segment Region')
  await expect(group.getByLabel('Region', { exact: true })).toHaveValue('view')
  await expect(group.getByRole('button', { name: 'Run', exact: true })).toBeVisible()
  // A run's segmentation comes with it: there is nothing to import.
  await expect(page.getByRole('form', { name: 'Import segmentation' })).toHaveCount(0)
  expect(modelRequests).toEqual([])
})

// Plan 27: a 2× PNG of an image with outlines over it, with its dpi and text
// chunks, that looks as the screen does.
test('saves a 2× screenshot of the view that matches the screen @smoke @cross-browser', async ({
  page,
  baseURL,
}) => {
  // The view and the screenshot draw with WebGL 2, which a browser may not
  // have on a machine with no GPU (Firefox headless on Linux). Asked on the
  // blank page, before the context count below starts.
  const webgl2 = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return gl !== null
  })
  test.skip(!webgl2, 'No WebGL 2 in this browser here, which the view needs.')
  const webglContexts = await trackWebglContexts(page)
  await routeRangeFiles(page, '/screenshot-smoke', {
    // Bright on the left, dark on the right, so a misplaced image shows.
    'slide.tif': tinyTiff(64, 64, 8, (x, y) => (x < 32 ? 200 : 20 + ((x + y) % 16))),
    'cells.csv': Buffer.from(
      'cell_id,geometry\na,"POLYGON ((8 8, 56 8, 56 56, 8 56, 8 8))"\n',
    ),
  })
  const folder = new URL('/screenshot-smoke/', baseURL).toString()
  await page.goto(
    `/#dataset=${encodeURIComponent(`${folder}slide.tif`)}&segmentation=${encodeURIComponent(`${folder}cells.csv`)}&panel=segmentation`,
  )
  await expect(page.locator('[data-layer-section="segmentation"]')).toContainText(
    '1 outline drawn.',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  // The view keeps still, with its image drawn.
  await page.waitForTimeout(1_000)
  const frame = page.getByRole('img', { name: 'Spatial viewer canvas area' })
  const box = await frame.boundingBox()
  if (box === null) throw new Error('The view has no box.')
  const screen = await frame.screenshot()

  await page.getByRole('button', { name: 'Screenshot' }).click()
  const dialog = page.getByRole('dialog', { name: 'Screenshot', exact: true })
  await expect(dialog.getByRole('button', { name: '2×' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  // Only the map, to compare with the screen.
  for (const mark of ['Scale bar', 'Legend', 'Axes', 'Selections']) {
    await dialog.getByRole('checkbox', { name: mark }).uncheck()
  }
  const downloading = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save PNG' }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('slide-screenshot.png')
  await expect(dialog.locator('.shell-screenshot-saved')).toHaveText(
    'Saved slide-screenshot.png.',
  )
  // The screenshot's Deck gave its WebGL context back once it left the
  // page, so the view keeps its own and counts no loss.
  await expect.poll(async () => (await webglContexts()).live).toBe(1)
  expect((await webglContexts()).lostOnPage).toBe(0)
  const png = await readFile(await download.path())

  const chunks = pngChunks(png)
  expect(chunks.map((chunk) => chunk.type).slice(0, 2)).toEqual(['IHDR', 'pHYs'])
  expect([chunks[0]?.data.readUInt32BE(0), chunks[0]?.data.readUInt32BE(4)]).toEqual([
    Math.round(box.width) * 2,
    Math.round(box.height) * 2,
  ])
  // 300 dpi is 11,811 pixels per metre.
  expect(chunks[1]?.data.readUInt32BE(0)).toBe(11_811)
  const text = Object.fromEntries(
    chunks
      .filter((chunk) => chunk.type === 'tEXt')
      .map((chunk) => {
        const nul = chunk.data.indexOf(0)
        return [
          chunk.data.subarray(0, nul).toString('latin1'),
          chunk.data.subarray(nul + 1).toString('latin1'),
        ]
      }),
  )
  expect(text.Software).toMatch(/^Spatial Omics Explorer/)
  expect(text.Source).toBe(`${folder}slide.tif`)
  expect(text.Description).toMatch(/µm per pixel; 2× scale$/)
  expect(text['Creation Time']).toMatch(/^\d{4}-\d\d-\d\dT/)

  // Halved, the PNG is the screen: the image in place and the outline over
  // it. The middle of the view leaves out the readouts and the minimap.
  const difference = await page.evaluate(
    async ({ pngBase64, screenBase64 }) => {
      const decode = (base64: string) =>
        createImageBitmap(
          new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))]),
        )
      const [saved, shown] = await Promise.all([decode(pngBase64), decode(screenBase64)])
      const pixels = (image: ImageBitmap) => {
        const canvas = document.createElement('canvas')
        canvas.width = shown.width
        canvas.height = shown.height
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('No 2D canvas.')
        context.drawImage(image, 0, 0, shown.width, shown.height)
        return context.getImageData(
          Math.floor(shown.width * 0.25),
          Math.floor(shown.height * 0.25),
          Math.floor(shown.width * 0.5),
          Math.floor(shown.height * 0.5),
        ).data
      }
      const [a, b] = [pixels(saved), pixels(shown)]
      let total = 0
      let largest = 0
      for (let index = 0; index < a.length; index += 4) {
        for (let channel = 0; channel < 3; channel += 1) {
          const delta = Math.abs((a[index + channel] ?? 0) - (b[index + channel] ?? 0))
          total += delta
          largest = Math.max(largest, delta)
        }
      }
      return { mean: total / ((a.length / 4) * 3), largest }
    },
    { pngBase64: png.toString('base64'), screenBase64: screen.toString('base64') },
  )
  expect(difference.mean).toBeLessThan(6)
})

function pngChunks(png: Buffer): { readonly type: string; readonly data: Buffer }[] {
  const chunks: { type: string; data: Buffer }[] = []
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset)
    const type = png.subarray(offset + 4, offset + 8).toString('latin1')
    chunks.push({ type, data: png.subarray(offset + 8, offset + 8 + length) })
    offset += 12 + length
    if (type === 'IEND') break
  }
  return chunks
}

test('loads a CELLxGENE Visium H5AD with uns/spatial as spots over its H&E @live', async ({
  page,
}) => {
  test.setTimeout(180_000)

  await page.goto('/')

  test.skip(
    !(await hostedFixtureAvailable(page, VISIUM_CENSUS_H5AD_URL)),
    'Census Visium H5AD is unavailable.',
  )

  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(VISIUM_CENSUS_H5AD_URL)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  const info = await openControls(page, 'view-options')
  const visiumPanel = info.getByRole('region', { name: 'Visium dataset' })
  await expect(visiumPanel).toBeVisible({ timeout: H5AD_HOSTED_LOAD_TIMEOUT_MS })
  await expect(visiumPanel).toContainText('Visium (H5AD)')
  await expect(visiumPanel).toContainText('370 × 55 µm (4,622 off tissue hidden)')
  await expect(visiumPanel).toContainText('GSM6592057_M10')
  await expect(visiumPanel).toContainText('µm per pixel (array row/column fit')
  await expectLogEntry(page, /Visium hires tissue image ready/, {
    timeout: H5AD_HOSTED_LOAD_TIMEOUT_MS,
  })

  // Symbols come from the categorical var/feature_name, not the Ensembl index.
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('MALAT1')
  await genesPanel.getByRole('button', { name: 'MALAT1', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /[1-9][0-9,]* of 370 spots have MALAT1/,
    { timeout: H5AD_HOSTED_LOAD_TIMEOUT_MS },
  )
})

test('loads the hosted PBMC3K H5AD fixture @live', async ({ page }) => {
  test.setTimeout(180_000)

  await page.goto('/')

  test.skip(
    !(await hostedFixtureAvailable(page, H5AD_PBMC3K_REFERENCE_URL)),
    'Hosted PBMC3K H5AD fixture is unavailable.',
  )

  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(H5AD_PBMC3K_REFERENCE_URL)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  await expectLogEntry(page, /H5AD ready: 2,638 cells, 1,838 genes/, {
    timeout: H5AD_HOSTED_LOAD_TIMEOUT_MS,
  })
  await expect(
    page.getByRole('img', { name: 'Spatial viewer canvas area' }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('complementary', { name: 'Layers' })
      .getByRole('button', { name: /^Transcripts/ }),
  ).toHaveCount(0)

  const genesPanel = await openControls(page, 'color-by')
  await expect(genesPanel.getByLabel('Cell color')).toHaveValue('transcript-count')
  await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('CD79A')
  await genesPanel.getByRole('button', { name: 'CD79A', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /[1-9][0-9,]* of 2,638 cells have CD79A/,
    { timeout: H5AD_HOSTED_LOAD_TIMEOUT_MS },
  )

  const annotationsPanel = await openControls(page, 'clusters')
  await expect(annotationsPanel.getByLabel('Annotation set')).toHaveValue('none')
  await annotationsPanel.getByLabel('Annotation set').selectOption({ label: 'leiden' })
  await annotationsPanel.getByRole('button', { name: 'Load Annotations' }).click()
  await expect(
    annotationsPanel.getByRole('region', { name: 'leiden labels' }),
  ).toBeVisible({ timeout: H5AD_HOSTED_LOAD_TIMEOUT_MS })

  await openControls(page, 'color-by')
  await expect(genesPanel.getByLabel('Cell color')).toHaveValue('annotations')

  await genesPanel.getByLabel('Cell color').selectOption('metadata')
  await expect(genesPanel.getByLabel('Metadata track', { exact: true })).toContainText(
    'n_genes',
  )
})

test('loads the hosted Atera kidney run with boundaries, genes, transcripts, and cell types @live', async ({
  page,
}) => {
  test.setTimeout(240_000)

  await page.goto('/')

  test.skip(
    !(await hostedFixtureAvailable(page, `${ATERA_REFERENCE_URL}/experiment.spatial`)),
    'Hosted Atera reference run is unavailable.',
  )

  await openControls(page, 'open-dataset')
  await page.getByLabel('Dataset or image URL').fill(ATERA_REFERENCE_URL)
  await openControls(page, 'open-dataset')
  await page.getByRole('button', { name: 'Load Dataset' }).click()

  await expectLogEntry(page, /Atera ready: 93,864 cells, 18,050 genes/, {
    timeout: ATERA_LOAD_TIMEOUT_MS,
  })
  await expect(
    page
      .getByRole('complementary', { name: 'Layers' })
      .getByRole('button', { name: /^Transcripts/ }),
  ).toBeVisible()
  await expectLogEntry(page, /Morphology image ready/, {
    timeout: ATERA_LOAD_TIMEOUT_MS,
  })

  const layersPanel = await openControls(page, 'image')
  const imageChannels = layersPanel.getByLabel('Image channels')
  await expect(imageChannels).toContainText('DAPI')
  await expect(imageChannels).toContainText('ATP1A1/CD45/E-Cadherin')
  await expect(imageChannels).toContainText('alphaSMA/Vimentin')
  const cellsPanel = await openControls(page, 'cell-appearance')
  await expect(cellsPanel.getByLabel('Cell boundaries', { exact: true })).toBeChecked()
  await expect(cellsPanel.getByLabel('Nucleus boundaries', { exact: true })).toBeEnabled()

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByLabel('Gene selection').fill('UMOD')
  await genesPanel.getByRole('button', { name: 'UMOD', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /[1-9][0-9,]* of 93,864 cells have UMOD/,
    { timeout: ATERA_LOAD_TIMEOUT_MS },
  )

  const annotationsPanel = await openControls(page, 'clusters')
  await annotationsPanel
    .getByLabel('Annotation set')
    .selectOption({ label: 'azimuth_broad' })
  await annotationsPanel.getByRole('button', { name: 'Load Annotations' }).click()
  await expect(
    annotationsPanel.getByRole('region', { name: 'azimuth_broad labels' }),
  ).toContainText('Epithelial cell', { timeout: ATERA_LOAD_TIMEOUT_MS })
  // Azimuth classes take the colours Atera stores beside the column.
  await expect(
    annotationsPanel.getByLabel('azimuth_broad: Epithelial cell color'),
  ).toHaveValue('#007b96')

  // With UMOD selected, Atera transcripts are its density from
  // binned_transcripts.zarr.zip; for all features they are cell-summary squares.
  const transcriptsPanel = await openControls(page, 'transcripts')
  const transcriptSummary = transcriptsPanel.getByLabel('Transcript overlay summary')
  await page.getByRole('checkbox', { name: 'Show transcripts', exact: true }).check()
  await expect(transcriptsPanel).toContainText(
    /Showing native 1 selected-feature density squares at QV 20\+ from binned_transcripts\.zarr\.zip/,
    { timeout: ATERA_LOAD_TIMEOUT_MS },
  )
  await expect(transcriptSummary).toContainText('Per-gene LOD + exact')
  await expect(transcriptSummary).toContainText(/Rendered[1-9][0-9,]* squares/)
  await expect(page.getByRole('checkbox', { name: 'Gene-only calls' })).toBeDisabled()

  // Density follows Min QV: QV 30 bins UMOD's rows from transcripts.zarr.zip,
  // or, over the rows one view reads (whole-slide UMOD is), says so. Min QV
  // applies on Enter or blur, not on each keystroke.
  const minQv = transcriptsPanel.getByRole('spinbutton', { name: 'Min QV' })
  await minQv.fill('30')
  await minQv.press('Enter')
  await expect(transcriptsPanel).toContainText(
    /at QV 30\+ from transcripts\.zarr\.zip|Min QV 30 needs [0-9,]+ transcript rows here/,
    { timeout: ATERA_LOAD_TIMEOUT_MS },
  )
  await minQv.fill('20')
  await minQv.press('Enter')

  await transcriptsPanel.getByLabel('Feature filter').selectOption('all')
  await expect(transcriptsPanel).toContainText('Set Feature filter to Selected genes', {
    timeout: ATERA_LOAD_TIMEOUT_MS,
  })
  await expect(transcriptSummary).toContainText('Cell summary')

  // Zoomed in on UMOD-rich tubules, the selected-gene estimate fits the
  // exact budget and points come from transcripts.zarr.zip. Leaving the page
  // first makes this a fresh load; a hash-only goto lets the app's pending
  // link write replace the new hash before a reload reads it.
  await page.goto('about:blank')
  await page.goto(
    `/#xv=1&dataset=${encodeURIComponent(ATERA_REFERENCE_URL)}&genes=UMOD&view=8716%2C-5133%2C0%2C2&tab=transcripts&tx=1&txFilter=selected`,
  )
  await expect(
    page
      .getByRole('complementary', { name: 'Layers' })
      .getByRole('button', { name: /^Transcripts.*UMOD · points/ }),
  ).toBeVisible({ timeout: ATERA_LOAD_TIMEOUT_MS })
  await expect(transcriptSummary).toContainText(/Rendered[1-9][0-9,]*/)
  await expect(transcriptsPanel.getByLabel('Top transcript groups')).toContainText('UMOD')

  // The cell at the centre of the view: its UMOD transcripts by z.
  const canvas = page.getByRole('img', { name: 'Spatial viewer canvas area' })
  await canvas.focus()
  const cellCard = page.getByRole('region', { name: 'Cell', exact: true })
  for (let step = 0; step < 6 && !(await cellCard.isVisible()); step += 1) {
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1_000)
    if (!(await cellCard.isVisible())) await page.keyboard.press('ArrowRight')
  }
  const cellZ = cellCard.getByLabel('Cell transcript z-axis distribution')
  await expect(cellZ).toContainText(/[0-9,]+ z records/, {
    timeout: ATERA_LOAD_TIMEOUT_MS,
  })
  await expect(cellZ).toContainText('UMOD')
  await cellCard.getByRole('button', { name: 'Clear selected cell' }).click()

  // Magic Lens summarises the view's cells from the matrix.
  const magicLens = await openControls(page, 'magic-lens')
  await magicLens.getByRole('button', { name: 'Summarise View' }).click()
  const magicLensCard = page.getByRole('region', { name: 'Magic Lens', exact: true })
  await expect(magicLensCard.getByLabel('Magic lens gene distribution')).toContainText(
    'UMOD',
    { timeout: ATERA_LOAD_TIMEOUT_MS },
  )
  await magicLensCard.getByRole('button', { name: 'Clear Magic Lens' }).click()

  // ROI transcript export: the selected genes' transcripts in the box.
  const boxTool = page.getByRole('button', { name: 'Box selection' })
  await boxTool.click()
  const canvasBox = await canvas.boundingBox()
  expect(canvasBox).not.toBeNull()
  if (canvasBox === null) return
  await page.mouse.move(
    canvasBox.x + canvasBox.width * 0.4,
    canvasBox.y + canvasBox.height * 0.4,
  )
  await page.mouse.down()
  await page.mouse.move(
    canvasBox.x + canvasBox.width * 0.6,
    canvasBox.y + canvasBox.height * 0.6,
    { steps: 10 },
  )
  await page.mouse.up()
  const roiCard = page.getByRole('region', { name: 'ROI 1' })
  await expect(roiCard).toContainText(/[1-9][0-9,]* cells? · /, {
    timeout: ATERA_LOAD_TIMEOUT_MS,
  })
  const downloadPromise = page.waitForEvent('download')
  await roiCard.getByRole('button', { name: 'Export Transcripts' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(
    '50170325-wsi-kid-04-region1-roi-1-transcripts.csv',
  )
  const downloadPath = await download.path()
  expect(downloadPath).not.toBeNull()
  if (downloadPath === null) return
  const transcriptRows = (await readFile(downloadPath, 'utf8')).trim().split('\n')
  expect(transcriptRows[0]).toBe(
    'cell_id,feature_name,x_location,y_location,z_location,qv,overlaps_nucleus,is_gene',
  )
  expect(transcriptRows[1]).toContain(',UMOD,')

  // The 3D DAPI stack replaces the 2D image and gets Z plane.
  const imagePanel = await openControls(page, 'image')
  await imagePanel.getByLabel('Morphology', { exact: true }).selectOption('3d')
  await expect(page).toHaveURL(/aimg=3d/, { timeout: ATERA_LOAD_TIMEOUT_MS })
  await expect(await openControls(page, 'image')).toContainText(/8 \/ 15/, {
    timeout: ATERA_LOAD_TIMEOUT_MS,
  })
})

test('exercises the live Xenium dataset, morphology, transcripts, ROI, and cell panels @live', async ({
  page,
}) => {
  test.setTimeout(300_000)

  await loadDefaultXeniumDataset(page)

  await expectLogEntry(page, /Morphology image ready/, {
    timeout: XENIUM_LOAD_TIMEOUT_MS,
  })

  const layersPanel = await openControls(page, 'image')
  const imageChannels = layersPanel.getByLabel('Image channels')
  await expect(imageChannels).toContainText('DAPI')
  await expect(imageChannels).toContainText('18S')

  const transcriptsPanel = await openControls(page, 'transcripts')
  await expect(
    page.getByRole('checkbox', { name: 'Show transcripts', exact: true }),
  ).toBeEnabled()
  await page.getByRole('combobox', { name: 'Detail' }).selectOption('density')
  await page.getByRole('checkbox', { name: 'Show transcripts', exact: true }).check()
  await expect(transcriptsPanel).toContainText(
    /Showing native all-transcript density squares from transcripts\.zarr\.zip/,
    { timeout: XENIUM_TRANSCRIPT_TIMEOUT_MS },
  )
  await expect(transcriptsPanel.getByLabel('Transcript overlay summary')).toContainText(
    /Rendered[1-9][0-9,]* squares/,
  )

  const boxTool = page.getByRole('button', { name: 'Box selection' })
  await expect(boxTool).toHaveAttribute('aria-disabled', 'false', {
    timeout: XENIUM_ROI_TIMEOUT_MS,
  })
  await boxTool.click()
  await expect(boxTool).toHaveAttribute('aria-pressed', 'true')

  const viewer = page.getByRole('img', { name: 'Spatial viewer canvas area' })
  const viewerBox = await viewer.boundingBox()
  expect(viewerBox).not.toBeNull()

  if (viewerBox === null) {
    return
  }

  await page.mouse.move(
    viewerBox.x + viewerBox.width * 0.48,
    viewerBox.y + viewerBox.height * 0.48,
  )
  await page.mouse.down()
  await page.mouse.move(
    viewerBox.x + viewerBox.width * 0.52,
    viewerBox.y + viewerBox.height * 0.52,
    {
      steps: 10,
    },
  )
  await page.mouse.up()

  const selectionCard = page.getByRole('region', { name: 'ROI 1' })
  await expect(selectionCard).toContainText(/[1-9][0-9,]* cells? · /, {
    timeout: XENIUM_ROI_TIMEOUT_MS,
  })
  await selectionCard.getByRole('tab', { name: 'Cells' }).click()
  await expect(selectionCard.getByLabel('ROI summary')).toContainText(/Cells\s*[1-9]/)
  await expect(selectionCard.getByRole('button', { name: 'Export Cells' })).toBeEnabled()
  await expect(
    selectionCard.getByRole('button', { name: 'Export Transcripts' }),
  ).toBeEnabled()

  const downloadPromise = page.waitForEvent('download')
  await selectionCard.getByRole('button', { name: 'Export Cells' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(
    'output-xetg00155-0033412-sob23-bra-0-ffpe-2-s30-20240829-110328-roi-1-cells.csv',
  )

  const downloadPath = await download.path()
  expect(downloadPath).not.toBeNull()

  if (downloadPath !== null) {
    await expect(readFile(downloadPath, 'utf8')).resolves.toContain(
      'cell_id,x_centroid_um,y_centroid_um,transcript_counts,cell_area',
    )
  }

  // About 0.7% of the demo's transcripts are outside every cell (cell_id
  // UNASSIGNED); they export with an empty cell_id rather than failing.
  const transcriptsDownloadPromise = page.waitForEvent('download', {
    timeout: XENIUM_ROI_TIMEOUT_MS,
  })
  await selectionCard.getByRole('button', { name: 'Export Transcripts' }).click()
  const transcriptsDownload = await transcriptsDownloadPromise
  expect(transcriptsDownload.suggestedFilename()).toBe(
    'output-xetg00155-0033412-sob23-bra-0-ffpe-2-s30-20240829-110328-roi-1-transcripts.csv',
  )
  const transcriptsPath = await transcriptsDownload.path()
  expect(transcriptsPath).not.toBeNull()

  if (transcriptsPath !== null) {
    const transcriptRows = (await readFile(transcriptsPath, 'utf8')).trim().split('\n')
    expect(transcriptRows[0]).toBe(
      'cell_id,feature_name,x_location,y_location,z_location,qv,overlaps_nucleus,is_gene',
    )
    expect(transcriptRows.length).toBeGreaterThan(1)
  }

  // The Cell card shows only once a cell is clicked.
  await expect(page.getByRole('region', { name: 'Cell', exact: true })).toHaveCount(0)
})

// Plan 22, M2: the Plots panel reads SNAP25 in every cell of the demo from
// cell_feature_matrix.zarr.zip and groups it by the graph clusters. The time
// to the first plot goes into the report.
test('plots SNAP25 by the Xenium graph clusters @live', async ({ page }, testInfo) => {
  test.setTimeout(300_000)
  const startedAt = Date.now()

  await page.goto(
    `/#xv=2&dataset=${encodeURIComponent(XENIUM_DEMO_URL)}&groups=analysis:0&genes=SNAP25&panel=plots`,
  )
  const plots = page.getByRole('region', { name: 'Plots' })
  await expect(
    plots.getByRole('img', { name: /^Dot plot of SNAP25 across [1-9][0-9]* groups/ }),
  ).toBeVisible({ timeout: XENIUM_LOAD_TIMEOUT_MS })
  testInfo.annotations.push({
    type: 'Time to first plot',
    description: `${((Date.now() - startedAt) / 1000).toFixed(1)} s from opening the link`,
  })

  await plots.getByRole('switch', { name: 'Show numbers' }).click()
  await expect(plots.getByRole('row', { name: /^Cluster 1 SNAP25/ })).toContainText(
    /SNAP25[1-9][0-9,]*[0-9.]+%/,
  )
  await expectLogEntry(page, /Plots: read 1 gene \(about [0-9.]+ MiB\) in /)
})

// Plan 23: Cell Query matches the demo's 1.4 million cells by transcript
// count and a graph cluster read for the query alone, in its worker, and
// draws the first page of pictures with their outlines. The times to the
// first count and to the first page of pictures go into the report.
test('finds Xenium cells by transcript count and graph cluster @live', async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000)
  const startedAt = Date.now()
  const query = 'cell:transcripts|at-least|400;set:dataset-set:analysis:0|in|analysis:0:0'

  await page.goto(
    `/#xv=2&dataset=${encodeURIComponent(XENIUM_DEMO_URL)}&panel=query&query=${encodeURIComponent(query)}`,
  )
  const panel = page.getByRole('region', { name: 'Cell Query' })
  await expect(panel.getByText(/^[1-9][0-9,]* of 1,414,155 cells match$/)).toBeVisible({
    timeout: XENIUM_LOAD_TIMEOUT_MS,
  })
  testInfo.annotations.push({
    type: 'Time to first count',
    description: `${((Date.now() - startedAt) / 1000).toFixed(1)} s from opening the link`,
  })

  const rows = panel.getByRole('table', { name: 'Matching cells' }).getByRole('row')
  await expect(rows.nth(1)).toContainText('Cluster 1')

  // Pictures (plan 23-G, 23-H): 40 µm across, with the cell's outline from
  // cell_boundaries.parquet.
  const firstPicture = panel.getByRole('img', { name: /, 40 µm across$/ }).first()
  await expect(firstPicture.locator('.cell-query-outline path')).toBeAttached({
    timeout: XENIUM_BOUNDARY_TIMEOUT_MS,
  })
  testInfo.annotations.push({
    type: 'Time to first page of pictures',
    description: `${((Date.now() - startedAt) / 1000).toFixed(1)} s from opening the link`,
  })
  await expectLogEntry(page, /Cell query: [0-9,]+ of 1,414,155 match in /)
  await expectLogEntry(page, /Cell query: [0-9,]+ outlines? in [0-9,]+ ms/)
})

// Plan 26: a link with an image condition measures the demo's DAPI under
// all 1.4 million cells at the default level, 0.85 µm/px (180 MB), as it
// opens. The time to the count goes into the report.
test('finds Xenium cells by DAPI measured under each @live', async ({
  page,
}, testInfo) => {
  test.setTimeout(400_000)
  const startedAt = Date.now()
  const query = 'image:above:2:t2188:Channel:0|at-least|50'

  await page.goto(
    `/#xv=2&dataset=${encodeURIComponent(XENIUM_DEMO_URL)}&panel=query&query=${encodeURIComponent(query)}`,
  )
  const panel = page.getByRole('region', { name: 'Cell Query' })
  await expect(panel.getByText(/^Measuring DAPI… [0-9]+%$/)).toBeVisible({
    timeout: XENIUM_LOAD_TIMEOUT_MS,
  })
  await expect(panel.getByText(/^[1-9][0-9,]* of 1,414,155 cells match$/)).toBeVisible({
    timeout: 300_000,
  })
  testInfo.annotations.push({
    type: 'Time to measure DAPI',
    description: `${((Date.now() - startedAt) / 1000).toFixed(1)} s from opening the link`,
  })
  await expectLogEntry(page, /Cell query: measured DAPI at level 2 in [0-9.]+ s/)
})

test('draws Xenium nucleus boundaries without reading cell outlines @live', async ({
  page,
}) => {
  test.setTimeout(300_000)

  await page.goto(
    `/#xv=2&dataset=${encodeURIComponent(XENIUM_DEMO_URL)}&view=${encodeURIComponent(XENIUM_TISSUE_VIEW)}&cellBounds=0&nucleusBounds=1`,
  )
  const cellsPanel = await openControls(page, 'cell-appearance')
  await expect(cellsPanel.getByLabel('Cell boundaries')).not.toBeChecked()
  await expect(cellsPanel.getByLabel('Nucleus boundaries')).toBeChecked()

  // With cell outlines hidden only nucleus_boundaries.parquet is queried.
  await expectLogEntry(
    page,
    /Nucleus boundaries ready: [1-9][0-9,]* nuclei in [0-9,]+ ms/,
    {
      timeout: XENIUM_BOUNDARY_TIMEOUT_MS,
    },
  )
  const log = page.getByRole('region', { name: 'Activity log' })
  await expect(log.getByText(/^Cell boundaries started/)).toHaveCount(0)
  await expect(log.getByText('Nucleus boundary load failed')).toHaveCount(0)
  await expect(page.locator('.viewport-message-error')).toHaveCount(0)
})

// Plan 36: a selection's transcripts in 3D, each with its cell and z from
// transcripts.parquet, and the cells' outlines around them.
test("shows a Xenium selection's transcripts in 3D, coloured by cell @live", async ({
  page,
}) => {
  test.setTimeout(300_000)

  await page.goto(
    `/#xv=2&dataset=${encodeURIComponent(XENIUM_DEMO_URL)}&view=${encodeURIComponent(XENIUM_TISSUE_VIEW)}&roi=${encodeURIComponent('box:1293,1910,1313,1930')}&roiView=3d`,
  )
  const view = page.getByRole('region', { name: '3D view of the selection' })
  await expect(view).toContainText(
    /[1-9][0-9,]* transcripts at QV ≥ 20 in [1-9][0-9,]* cells .*z [0-9.]+ to [0-9.]+ µm\./,
    { timeout: XENIUM_TRANSCRIPT_TIMEOUT_MS },
  )
  await expect(view.getByText('Reading cell outlines…')).toHaveCount(0, {
    timeout: XENIUM_BOUNDARY_TIMEOUT_MS,
  })
  await expect(view.locator('.viewport-message-error')).toHaveCount(0)
  await expect(page).toHaveURL(/roiView=3d/)

  // A click on the middle of the region focuses the cell there.
  const canvas = view.getByRole('img', { name: '3D selection canvas area' })
  await canvas.focus()
  await page.keyboard.press('z')
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  if (box === null) return
  for (const [dx, dy] of [
    [0, 0],
    [12, 8],
    [-14, 10],
    [8, -16],
  ] as const) {
    await page.mouse.click(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy)
    if ((await view.getByText(/^Cell [a-p]{8}-1$/).count()) > 0) break
  }
  await expect(view).toContainText(/Cell [a-p]{8}-1: [1-9][0-9,]* transcripts? in view/)

  await view.getByRole('button', { name: '2D View' }).click()
  await expect(view).toHaveCount(0)
  await expect(page).not.toHaveURL(/roiView=3d/)
})

// Plan 27: a 4× PNG of the whole slide draws every one of its 1.4 million
// cells, not the screen's sample, and reads the image at its scale.
test('saves a 4× screenshot of the whole Xenium slide @live', async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000)

  await page.goto(`/#xv=2&dataset=${encodeURIComponent(XENIUM_DEMO_URL)}`)
  await expect(
    page.getByRole('status').filter({ hasText: /Xenium · 1\.41 M cells/ }),
  ).toBeVisible({ timeout: XENIUM_LOAD_TIMEOUT_MS })
  await page.getByRole('button', { name: 'Screenshot' }).click()
  const dialog = page.getByRole('dialog', { name: 'Screenshot', exact: true })
  await dialog.getByRole('button', { name: '4×' }).click()
  await expect(dialog).toContainText(/Draws all 1,414,155 cells in view/)

  const startedAt = Date.now()
  const downloading = page.waitForEvent('download', { timeout: 240_000 })
  await dialog.getByRole('button', { name: /Save PNG|and save/ }).click()
  const download = await downloading
  testInfo.annotations.push({
    type: 'Time to a 4× PNG',
    description: `${((Date.now() - startedAt) / 1000).toFixed(1)} s from Save PNG`,
  })
  const png = await readFile(await download.path())
  const box = await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .boundingBox()
  // IHDR's width and height.
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
    Math.round(box?.width ?? 0) * 4,
    Math.round(box?.height ?? 0) * 4,
  ])
  await expect(page.locator('.screenshot-deck-host')).toHaveCount(0)
})

test('draws STHELAR nuclei over its axis-swapped and flipped H&E @live', async ({
  page,
}) => {
  test.setTimeout(600_000)

  await page.goto(
    `/#dataset=${encodeURIComponent(STHELAR_BONE_MARROW_URL)}&sdImage=he&view=${encodeURIComponent(STHELAR_TISSUE_VIEW)}&cellBounds=1&nucleusBounds=1`,
  )

  // The H&E is shown, and the nucleus shapes are not among the elements left
  // out.
  await expectLogEntry(
    page,
    /SpatialData view: coordinate system global; image he; table table_cells/,
    { timeout: STHELAR_LOAD_TIMEOUT_MS },
  )
  const log = page.getByRole('region', { name: 'Activity log' })
  await expect(log.getByText(/not shown .*shapes\/nucleus_boundaries/)).toHaveCount(0)
  const cellsPanel = await openControls(page, 'cell-appearance')
  await expect(cellsPanel.getByLabel('Nucleus boundaries')).toBeChecked()

  // Every nucleus shares its index with a cell shape.
  await expectLogEntry(
    page,
    /SpatialData shapes nucleus_boundaries: 225,906 of 225,906 nuclei match table rows/,
    { timeout: STHELAR_LOAD_TIMEOUT_MS },
  )
  await expectLogEntry(page, /Cell boundaries ready: [1-9][0-9,]* cells in [0-9,]+ ms/, {
    timeout: STHELAR_LOAD_TIMEOUT_MS,
  })
  await expectLogEntry(
    page,
    /Nucleus boundaries ready: [1-9][0-9,]* nuclei in [0-9,]+ ms/,
    {
      timeout: STHELAR_LOAD_TIMEOUT_MS,
    },
  )
  await expect(log.getByText(/^(Cell|Nucleus) boundary load failed/)).toHaveCount(0)
  await expect(page.locator('.viewport-message-error')).toHaveCount(0)
})

test('loads the Visium HD reference dataset with tissue image and 16 um bins @live', async ({
  page,
}) => {
  test.setTimeout(120_000)

  await loadVisiumHdReferenceDataset(page)
  await expectVisiumHdBoundaryLayersOffByDefault(page)
})

test('exercises Visium HD tiers, Feature Slice genes, ROI export, and advanced controls @live', async ({
  page,
}) => {
  test.setTimeout(600_000)

  const visiumPanel = await loadVisiumHdReferenceDataset(page)

  await expect(visiumPanel.getByRole('button', { name: '16 µm' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await visiumPanel.getByRole('button', { name: '8 µm' }).click()
  await expect(visiumPanel).toContainText('215,320 at 8 µm', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })
  await expect(visiumPanel.getByRole('button', { name: '8 µm' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await visiumPanel.getByRole('button', { name: '16 µm' }).click()
  await expect(visiumPanel).toContainText('54,504 at 16 µm', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })

  await expect(visiumPanel.getByRole('button', { name: '2 µm' })).toBeEnabled()
  await expect(visiumPanel.getByRole('button', { name: '2 µm' })).toHaveAttribute(
    'title',
    '2 µm bins',
  )

  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'A2M', exact: true }).click()
  await expect(genesPanel.getByTitle('Remove A2M')).toBeVisible()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /[1-9][0-9,]* of 54,504 bins have A2M/,
    { timeout: 60_000 },
  )

  // Summarise View scans the whole view into the Magic Lens card (D14).
  const magicLensPopover = await openControls(page, 'magic-lens')
  await expect(magicLensPopover.getByRole('spinbutton', { name: 'Min QV' })).toHaveCount(
    0,
  )
  await expect(
    magicLensPopover.getByRole('button', { name: 'Summarise View' }),
  ).toBeEnabled()
  await magicLensPopover.getByRole('button', { name: 'Summarise View' }).click()
  const magicLensCard = page.getByRole('region', { name: 'Magic Lens' })
  const magicLensResults = magicLensCard.getByLabel('Magic lens results')
  await expect(magicLensResults).toContainText('UMIs', { timeout: 60_000 })
  await expect(magicLensResults).toContainText('Bins')
  await expect(magicLensCard.getByLabel('Magic lens gene distribution')).toContainText(
    'A2M',
  )
  await magicLensCard.getByRole('button', { name: 'Clear Magic Lens' }).click()

  // The Bin card shows only once a bin is clicked.
  await expect(page.getByRole('region', { name: 'Bin', exact: true })).toHaveCount(0)

  const boxTool = page.getByRole('button', { name: 'Box selection' })
  await expect(boxTool).toHaveAttribute('aria-disabled', 'false')
  await expect(page.getByRole('button', { name: 'Lasso selection' })).toHaveAttribute(
    'aria-disabled',
    'false',
  )
  await boxTool.click()
  await expect(boxTool).toHaveAttribute('aria-pressed', 'true')

  const viewer = page.getByRole('img', { name: 'Spatial viewer canvas area' })
  const viewerBox = await viewer.boundingBox()
  expect(viewerBox).not.toBeNull()

  if (viewerBox === null) {
    return
  }

  await page.mouse.move(
    viewerBox.x + viewerBox.width * 0.45,
    viewerBox.y + viewerBox.height * 0.45,
  )
  await page.mouse.down()
  await page.mouse.move(
    viewerBox.x + viewerBox.width * 0.56,
    viewerBox.y + viewerBox.height * 0.56,
    {
      steps: 10,
    },
  )
  await page.mouse.up()

  const selectionCard = page.getByRole('region', { name: 'ROI 1' })
  await selectionCard.getByRole('tab', { name: 'Bins' }).click()
  const roiSummary = selectionCard.getByLabel('ROI summary')
  await expect(roiSummary).toContainText('Bins')
  await expect(roiSummary).toContainText('0')
  await expect(
    selectionCard.getByRole('button', { name: 'Export Barcodes' }),
  ).toBeEnabled()

  const downloadPromise = page.waitForEvent('download')
  await selectionCard.getByRole('button', { name: 'Export Barcodes' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(
    'spaceranger401-count-50314-48d90238006ebffe73177a68c2b4f48f-roi-1-barcodes.csv',
  )

  const downloadPath = await download.path()
  expect(downloadPath).not.toBeNull()

  if (downloadPath !== null) {
    await expect(readFile(downloadPath, 'utf8')).resolves.toContain(
      'barcode,bin_size_um,array_row,array_col,fullres_row,fullres_col,in_tissue,x_centroid,y_centroid,expression_count,expression_genes',
    )
  }
})

test('opens a Visium HD bin card from the keyboard and again from its link @live', async ({
  page,
}) => {
  test.setTimeout(300_000)

  await openVisiumHdReferenceTissueLink(page)
  const binCard = await selectVisiumHdBinAtCentre(page)
  const barcode = await binCard.getByText(/^s_016um_\d{5}_\d{5}-1$/).innerText()

  await expectVisiumHdBinDetails(binCard, barcode)
  await expectVisiumHdBinProfile(binCard)
  await expect(page).toHaveURL(new RegExp(`&card=bin%3A${barcode}(&|$)`))

  // A fresh load of the link reopens the same bin.
  const link = page.url()
  await page.goto('about:blank')
  await page.goto(link)
  await expect(binCard).toContainText(`Barcode${barcode}`, {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })
  await expect(binCard).toContainText('Selected bin')
  await expectVisiumHdBinDetails(binCard, barcode)
  await expectVisiumHdBinProfile(binCard)
})

// deck.gl picks the bin on pointerdown, and under headless Chromium's
// software WebGL that pick can take over 250 ms, after which mjolnir.js
// dropped the click. Holding the click for 400 ms does the same on any
// machine.
test('opens a Visium HD bin card with a click @live', async ({ page }) => {
  test.setTimeout(300_000)

  await openVisiumHdReferenceTissueLink(page)
  await page
    .getByRole('img', { name: 'Spatial viewer canvas area' })
    .click({ delay: 400 })

  const binCard = page.getByRole('region', { name: 'Bin', exact: true })
  await expect(binCard).toContainText('Selected bin', { timeout: 30_000 })
  await expect(binCard.getByText(/^s_016um_\d{5}_\d{5}-1$/)).toBeVisible()
})

// Reading all of barcode_mappings.parquet (110 MB, 1,123 row groups) sent
// 6,738 range requests at once, one per column chunk, and Chromium failed
// them with net::ERR_INSUFFICIENT_RESOURCES ("Network request failed: Failed
// to fetch"). The card now reads only the row groups that can hold the bin,
// with merged and limited range requests.
test('reads a Visium HD bin cell assignment from barcode_mappings.parquet @live', async ({
  page,
}) => {
  test.setTimeout(300_000)

  await openVisiumHdReferenceTissueLink(page)
  const binCard = await selectVisiumHdBinAtCentre(page)

  await expect(binCard.getByText('Reading all available mapping rows')).toHaveCount(0, {
    timeout: VISIUM_HD_BIN_ASSIGNMENT_TIMEOUT_MS,
  })
  await expect(binCard).toContainText(/Cell assignment(Loaded|Not found)/)
})

test('draws Visium HD cell and nucleus segmentation boundaries around the view @live', async ({
  page,
}) => {
  test.setTimeout(360_000)

  const geojsonReads = new Map<string, number>()
  page.on('request', (request) => {
    const file = /\/segmented_outputs\/([^/?]+\.geojson)/.exec(request.url())?.[1]

    if (file !== undefined && request.method() === 'GET') {
      geojsonReads.set(file, (geojsonReads.get(file) ?? 0) + 1)
    }
  })

  const visiumPanel = await openVisiumHdReferenceTissueLink(page)
  await expectVisiumHdBoundaryLayersOffByDefault(page)

  const cellsPanel = await openControls(page, 'cell-appearance')
  await cellsPanel.getByLabel('Cell boundaries').check()
  await cellsPanel.getByLabel('Nucleus boundaries').check()
  await expect(page).toHaveURL(/&cellBounds=1&nucleusBounds=1/)

  // The view holds about 2,400 bins, under the 100,000 boundary limit, so the
  // polygons load; the log counts those kept from each GeoJSON.
  await expectLogEntry(page, /Cell boundaries ready: [1-9][0-9,]* cells in [0-9,]+ ms/, {
    timeout: VISIUM_HD_BOUNDARY_TIMEOUT_MS,
  })
  await expectLogEntry(
    page,
    /Nucleus boundaries ready: [1-9][0-9,]* nuclei in [0-9,]+ ms/,
    {
      timeout: VISIUM_HD_BOUNDARY_TIMEOUT_MS,
    },
  )
  const log = page.getByRole('region', { name: 'Activity log' })
  await expect(log.getByText(/^(Cell|Nucleus) boundary load failed/)).toHaveCount(0)
  await expect(log.getByText(/^Boundaries deferred/)).toHaveCount(0)
  await expect(page.getByText(/^Loading (cell|nucleus) boundaries$/)).toHaveCount(0)
  await expect(page.locator('.viewport-message-error')).toHaveCount(0)
  await expect(visiumPanel).toContainText('54,504 at 16 µm')

  // Panning past the padded request area queries boundaries again, from the
  // files already read.
  const ready = log.getByText(/Cell boundaries ready: /).first()
  const firstReady = await ready.innerText()
  await page.getByRole('img', { name: 'Spatial viewer canvas area' }).focus()
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press('Shift+ArrowDown')
  }
  await expect(ready).not.toHaveText(firstReady, {
    timeout: VISIUM_HD_BOUNDARY_TIMEOUT_MS,
  })
  await expect(ready).toHaveText(/Cell boundaries ready: [0-9,]+ cells in [0-9,]+ ms/)
  expect(Object.fromEntries(geojsonReads)).toEqual({
    'cell_segmentations.geojson': 1,
    'nucleus_segmentations.geojson': 1,
  })
})

// 3.4 million 2 µm bins take 7-15 s and 2 GB of JS heap locally (42 s with
// 150 ms latency and a 6x CPU slowdown emulated), so they get a test of their
// own.
test('switches Visium HD to 2 um bins, read exactly once zoomed in @live', async ({
  page,
}) => {
  test.setTimeout(160_000)
  test.slow()

  const visiumPanel = await openVisiumHdReferenceTissueLink(page)
  const twoMicrometers = visiumPanel.getByRole('button', { name: '2 µm' })
  await twoMicrometers.click()
  await expect(twoMicrometers).toHaveAttribute('aria-pressed', 'true')

  // Below zoom 3 the 16 µm bins stand in for the selected 2 µm ones.
  await expect(visiumPanel).toContainText('54,504 at 16 µm view; 2 µm selected', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })

  const zoomIn = page.getByRole('group', { name: 'Zoom' }).getByRole('button', {
    name: /^Zoom in/,
  })
  for (let step = 0; step < 3; step += 1) {
    await zoomIn.click()
  }
  await expect(visiumPanel).toContainText('3,443,936 at 2 µm', {
    timeout: VISIUM_HD_TWO_MICROMETER_TIMEOUT_MS,
  })
  await expectLogEntry(
    page,
    /Visium HD 2 µm view ready for selected 2 µm bins: 3,443,936 in /,
  )

  const binCard = await selectVisiumHdBinAtCentre(page)
  const barcode = await binCard.getByText(/^s_002um_\d{5}_\d{5}-1$/).innerText()
  await expectVisiumHdBinDetails(binCard, barcode)
  await expectVisiumHdBinProfile(binCard)

  await page
    .getByRole('group', { name: 'Zoom' })
    .getByRole('button', { name: /^Zoom out/ })
    .click()
  await expect(visiumPanel).toContainText('54,504 at 16 µm view; 2 µm selected', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })
})

test('opens a Visium HD dataset with only a 2 um tier and colours a gene zoomed out @live', async ({
  page,
}) => {
  test.setTimeout(VISIUM_HD_TWO_MICROMETER_TIMEOUT_MS)
  test.slow()

  // A manifest listing only the reference run's 2 µm bins: they are placed by
  // feature_slice.h5's spot transform, with no positions file read.
  const manifestUrl = 'https://manifest.test/visium-hd-2um-only.json'
  await page.route(manifestUrl, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({
        version: 1,
        platform: 'visium-hd',
        root: VISIUM_HD_REFERENCE_URL,
        files: { bins: [{ size: 2, path: 'binned_outputs/square_002um' }] },
      }),
    }),
  )
  const positionsRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('tissue_positions')) {
      positionsRequests.push(request.url())
    }
  })

  await page.goto(`/#xv=2&dataset=${encodeURIComponent(manifestUrl)}`)
  const visiumPanel = page.getByRole('region', { name: 'Visium HD dataset' })
  await expect(visiumPanel).toContainText('3,443,936 at 2 µm', {
    timeout: VISIUM_HD_TWO_MICROMETER_TIMEOUT_MS,
  })
  expect(positionsRequests).toEqual([])

  // Zoomed out, 16 µm bins made from the 2 µm ones are coloured.
  const genesPanel = await openControls(page, 'genes')
  await genesPanel.getByRole('button', { name: 'A2M', exact: true }).click()
  await expect(genesPanel.locator('.analysis-status')).toContainText(
    /[1-9][0-9,]* of 3,443,936 bins have A2M/,
    { timeout: VISIUM_HD_TWO_MICROMETER_TIMEOUT_MS },
  )
})

test('loads Visium HD clusters for each bin size @live', async ({ page }) => {
  test.setTimeout(VISIUM_HD_TWO_MICROMETER_TIMEOUT_MS)

  const visiumPanel = await openVisiumHdReferenceTissueLink(page)
  const clusters = await openControls(page, 'clusters')
  const annotationSet = clusters.getByLabel('Annotation set')
  // Space Ranger's clusterings of the 16 µm bins; graph-based is chosen.
  await expect(annotationSet).toHaveValue(
    'visium-hd-clusters:16:gene_expression_graphclust',
    { timeout: VISIUM_HD_LOAD_TIMEOUT_MS },
  )
  await expect(annotationSet.locator('option', { hasText: 'kmeans 10' })).toHaveCount(1)
  await clusters.getByRole('button', { name: 'Load Annotations' }).click()
  const labels = clusters.getByRole('region', { name: 'graphclust labels' })
  await expect(labels).toContainText('54,504 bins', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })
  await expect(labels).toContainText('Cluster 1')
  await expect(page.getByRole('region', { name: 'Legend' })).toContainText('Cluster 1')

  // The 8 µm bins have their own clustering, read when the size changes.
  await visiumPanel.getByRole('button', { name: '8 µm' }).click()
  await expect(visiumPanel).toContainText('215,320 at 8 µm', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })
  // The 8 µm bins can be in already (the 16 µm grid is placed from them), so
  // the wait starts at the click; the tier's sets are listed with HEAD
  // requests after it, and the selector holds no 8 µm option until then.
  await expect(annotationSet).toHaveValue(
    'visium-hd-clusters:8:gene_expression_graphclust',
    { timeout: VISIUM_HD_LOAD_TIMEOUT_MS },
  )
  await expect(labels).toContainText('215,196 bins', {
    timeout: VISIUM_HD_LOAD_TIMEOUT_MS,
  })

  // 2 µm bins are not clustered.
  await visiumPanel.getByRole('button', { name: '2 µm' }).click()
  await expect(labels).toHaveCount(0, { timeout: VISIUM_HD_LOAD_TIMEOUT_MS })
  await expect(annotationSet).toHaveValue('none')
})

// Public S3 addresses (plan 37): objects served at the HTTPS addresses an
// S3 address reads, on Amazon (virtual-hosted, eu-west-2) and on an
// S3-compatible endpoint (path style). Records each request, to check the
// address it went to and that none was signed.
interface S3Request {
  readonly method: string
  readonly url: string
  readonly authorization: boolean
}

async function routeS3Objects(
  page: Page,
  objects: ReadonlyMap<string, { readonly body: Buffer; readonly type: string }>,
  requests: S3Request[],
) {
  const hosts = new Set([...objects.keys()].map((url) => new URL(url).host))

  await page.route(
    (url) => hosts.has(url.host),
    async (route) => {
      const request = route.request()
      requests.push({
        method: request.method(),
        url: request.url(),
        authorization: (await request.allHeaders()).authorization !== undefined,
      })
      const cors = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Expose-Headers': 'Content-Range, Content-Length, ETag',
      }

      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: cors })
        return
      }

      const object = objects.get(request.url())
      if (object === undefined) {
        await route.fulfill({ status: 404, headers: cors })
        return
      }

      const headers = {
        ...cors,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(object.body.byteLength),
        'Content-Type': object.type,
      }
      await route.fulfill(
        request.method() === 'HEAD'
          ? { status: 200, headers }
          : { status: 200, headers, body: object.body },
      )
    },
  )
}

function linkParams(page: Page): URLSearchParams {
  return new URLSearchParams(new URL(page.url()).hash.slice(1))
}

function expectUnsigned(requests: readonly S3Request[]) {
  expect(requests.length).toBeGreaterThan(0)
  for (const request of requests) {
    expect(request.authorization, request.url).toBe(false)
    expect(request.url, request.url).not.toMatch(/[?&]X-Amz-/i)
  }
}

test('opens public S3 addresses from the form, a link and a collection, and reopens the copied link @smoke', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000)

  const h5ad = Buffer.from(await createTinyH5adFixture())
  const json = (value: unknown) => ({
    body: Buffer.from(JSON.stringify(value)),
    type: 'application/json',
  })
  const file = { body: h5ad, type: 'application/octet-stream' }
  const amazon = 'https://explorer-test.s3.eu-west-2.amazonaws.com'
  const objects = new Map([
    [
      `${amazon}/study/collection.json`,
      json({
        version: 1,
        datasets: [
          { dataset: 'a/explorer.json', name: 'Relative' },
          { dataset: 's3://explorer-other/b+1.h5ad', name: 'Absolute S3' },
          { dataset: 'https://public.example.test/c.h5ad', name: 'HTTPS' },
        ],
      }),
    ],
    [
      `${amazon}/study/a/explorer.json`,
      json({ version: 1, platform: 'h5ad', files: { h5ad: '../shared/tiny.h5ad' } }),
    ],
    [`${amazon}/study/shared/tiny.h5ad`, file],
    ['https://explorer-other.s3.eu-west-2.amazonaws.com/b%2B1.h5ad', file],
    ['https://public.example.test/c.h5ad', file],
    ['https://s3.example.test/bucket-a/run%201/tiny.h5ad', file],
  ])
  const requests: S3Request[] = []
  await routeS3Objects(page, objects, requests)

  // The form, on Amazon in another region.
  await page.goto('/')
  const form = await openControls(page, 'open-dataset')
  await form
    .getByLabel('Dataset or image URL')
    .fill('s3://explorer-test/study/shared/tiny.h5ad')
  const s3 = form.getByRole('group', { name: 'S3 endpoint' })
  await s3.getByRole('combobox', { name: 'Region' }).fill('eu-west-2')
  // The fieldset's description in Chromium's tree; Playwright's own
  // description check skips an <output>.
  await expect(s3.getByRole('status')).toHaveText(
    `Reads ${amazon}/study/shared/tiny.h5ad`,
  )
  await form.getByRole('button', { name: 'Load Dataset' }).click()
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  await expect
    .poll(() => linkParams(page).get('dataset'))
    .toBe('s3://explorer-test/study/shared/tiny.h5ad')
  expect(linkParams(page).get('s3Region')).toBe('eu-west-2')
  expect(new Set(requests.map((request) => request.url))).toEqual(
    new Set([`${amazon}/study/shared/tiny.h5ad`]),
  )

  // A link on another endpoint, path style by default.
  requests.length = 0
  await page.goto(
    `/#${new URLSearchParams({
      dataset: 's3://bucket-a/run 1/tiny.h5ad',
      s3Endpoint: 'https://s3.example.test',
    }).toString()}`,
  )
  await expectLogEntry(page, /H5AD ready: 4 cells, 3 genes/, {
    timeout: H5AD_LOAD_TIMEOUT_MS,
  })
  expect(new Set(requests.map((request) => request.url))).toEqual(
    new Set(['https://s3.example.test/bucket-a/run%201/tiny.h5ad']),
  )
  const menu = await openControls(page, 'open-dataset')
  await expect(menu.getByLabel('Dataset or image URL')).toHaveValue(
    's3://bucket-a/run 1/tiny.h5ad',
  )
  await expect(menu.getByRole('textbox', { name: 'Endpoint' })).toHaveValue(
    'https://s3.example.test',
  )
  await expect
    .poll(() => linkParams(page).get('dataset'))
    .toBe('s3://bucket-a/run 1/tiny.h5ad')
  expect(linkParams(page).get('s3Endpoint')).toBe('https://s3.example.test')

  // A collection of a relative manifest, an absolute S3 address and an
  // HTTPS address, opened by its S3 address.
  requests.length = 0
  await page.goto(
    `/#${new URLSearchParams({
      collection: 's3://explorer-test/study/collection.json',
      s3Region: 'eu-west-2',
    }).toString()}`,
  )
  const bar = page.getByRole('navigation', { name: 'Collection' })
  await expect(
    bar.getByRole('button', { name: 'Relative', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect
    .poll(() => linkParams(page).get('dataset'))
    .toBe('s3://explorer-test/study/a/explorer.json')
  expect(linkParams(page).get('collection')).toBe(
    's3://explorer-test/study/collection.json',
  )
  expect(linkParams(page).get('s3Region')).toBe('eu-west-2')

  await bar.getByRole('button', { name: 'Absolute S3', exact: true }).click()
  await expect(
    bar.getByRole('button', { name: 'Absolute S3', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })
  await expect
    .poll(() => linkParams(page).get('dataset'))
    .toBe('s3://explorer-other/b+1.h5ad')

  await bar.getByRole('button', { name: 'HTTPS', exact: true }).click()
  await expect(bar.getByRole('button', { name: 'HTTPS', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
    { timeout: H5AD_LOAD_TIMEOUT_MS },
  )
  await expect
    .poll(() => linkParams(page).get('dataset'))
    .toBe('https://public.example.test/c.h5ad')
  // Back reloads the previous dataset's link, with its S3 address.
  await page.goBack()
  await expect(
    page
      .getByRole('navigation', { name: 'Collection' })
      .getByRole('button', { name: 'Absolute S3', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })
  expect(linkParams(page).get('dataset')).toBe('s3://explorer-other/b+1.h5ad')
  await page.goForward()
  await expect(
    page
      .getByRole('navigation', { name: 'Collection' })
      .getByRole('button', { name: 'HTTPS', exact: true }),
  ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })

  // Every request went to the bucket or host an entry names: its objects,
  // and the manifest folder's listing, which the viewer looks for.
  const read = new Set(requests.map((request) => request.url))
  for (const url of [
    `${amazon}/study/collection.json`,
    `${amazon}/study/a/explorer.json`,
    `${amazon}/study/shared/tiny.h5ad`,
    'https://explorer-other.s3.eu-west-2.amazonaws.com/b%2B1.h5ad',
    'https://public.example.test/c.h5ad',
  ]) {
    expect(read).toContain(url)
  }
  for (const url of read) {
    expect(
      url.startsWith(`${amazon}/study/`) ||
        url.startsWith('https://explorer-other.s3.eu-west-2.amazonaws.com/') ||
        url.startsWith('https://public.example.test/'),
      url,
    ).toBe(true)
  }

  // The copied link, in a browser context of its own.
  const link = page.url()
  expect(link).not.toContain('amazonaws.com')
  const context = await browser.newContext()
  try {
    const fresh = await context.newPage()
    const freshRequests: S3Request[] = []
    await routeLocalExamplesIndex(fresh)
    await routeS3Objects(fresh, objects, freshRequests)
    await fresh.goto(link)
    const freshBar = fresh.getByRole('navigation', { name: 'Collection' })
    await expect(
      freshBar.getByRole('button', { name: 'HTTPS', exact: true }),
    ).toHaveAttribute('aria-current', 'true', { timeout: H5AD_LOAD_TIMEOUT_MS })
    expect(freshRequests.map((request) => request.url)).toContain(
      `${amazon}/study/collection.json`,
    )
    expectUnsigned(freshRequests)
  } finally {
    await context.close()
  }

  expectUnsigned(requests)
})
