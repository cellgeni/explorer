import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DATASET_COLLECTION_DEFAULT_KEYS,
  DATASET_COLLECTION_ENTRY_KEYS,
  DATASET_COLLECTION_TOP_LEVEL_KEYS,
  DatasetCollectionError,
  MAX_COLLECTION_DATASETS,
  parseDatasetCollection,
} from './datasetCollection'
import {
  DATASET_IMAGE_COORDINATES,
  DATASET_MANIFEST_S3_KEYS,
  DATASET_MANIFEST_SOURCE_KEYS,
  parseDatasetManifest,
} from './datasetManifest'
import { SEGMENTATION_FORMATS } from './segmentationSource'

// The JSON Schema in public/ is for editors; the parser is what the viewer
// enforces. These checks keep their field lists and values in step.
interface SchemaNode {
  readonly type?: string
  readonly properties?: Readonly<Record<string, SchemaNode>>
  readonly items?: SchemaNode
  readonly enum?: readonly unknown[]
  readonly minItems?: number
  readonly const?: unknown
  readonly maxItems?: number
  readonly uniqueItems?: boolean
  readonly required?: readonly string[]
  readonly dependentRequired?: Readonly<Record<string, readonly string[]>>
  readonly allOf?: readonly SchemaNode[]
  readonly if?: SchemaNode
  readonly then?: SchemaNode
  readonly $defs?: Readonly<Record<string, SchemaNode>>
}

// Whether a value satisfies the schema's array and number keywords, which is
// all a transform matrix uses.
function satisfies(node: SchemaNode, value: unknown): boolean {
  if (node.type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (node.type !== 'array') throw new Error(`Unhandled schema type ${node.type}`)
  if (!Array.isArray(value)) return false
  if (node.minItems !== undefined && value.length < node.minItems) return false
  if (node.maxItems !== undefined && value.length > node.maxItems) return false

  return node.items === undefined || value.every((item) => satisfies(node.items!, item))
}

function readSchema(file: string): SchemaNode {
  return JSON.parse(
    readFileSync(join(process.cwd(), 'public/schemas', file), 'utf8'),
  ) as SchemaNode
}

const schema = readSchema('explorer-collection.v1.json')
const manifestSchema = readSchema('explorer-manifest.v1.json')

function keys(node: SchemaNode | undefined): readonly string[] {
  return Object.keys(node?.properties ?? {}).sort()
}

describe('dataset collection JSON Schema', () => {
  it('lists the fields the parser accepts', () => {
    expect(keys(schema)).toEqual([...DATASET_COLLECTION_TOP_LEVEL_KEYS].sort())
    expect(keys(schema.$defs?.dataset)).toEqual([...DATASET_COLLECTION_ENTRY_KEYS].sort())
    expect(keys(schema.$defs?.source)).toEqual([...DATASET_MANIFEST_SOURCE_KEYS].sort())
    expect(keys(schema.properties?.s3)).toEqual([...DATASET_MANIFEST_S3_KEYS].sort())
    expect(keys(schema.$defs?.defaults)).toEqual(
      [...DATASET_COLLECTION_DEFAULT_KEYS].sort(),
    )
    expect(schema.properties?.datasets?.maxItems).toBe(MAX_COLLECTION_DATASETS)
    const entry = schema.$defs?.dataset?.properties
    expect(entry?.coordinates?.enum).toEqual(DATASET_IMAGE_COORDINATES)
    expect(entry?.labelsCoordinates?.enum).toEqual(DATASET_IMAGE_COORDINATES)
    expect(entry?.labelsFormat?.enum).toEqual(SEGMENTATION_FORMATS)
  })

  it('describes a transform as the parser reads it', () => {
    const transform = schema.$defs?.dataset?.properties?.transform
    // A transform needs the coordinate system it places the section in.
    expect(schema.$defs?.dataset?.dependentRequired?.transform).toEqual([
      'coordinateSystem',
    ])
    expect(transform).toBeDefined()

    const accepted = (matrix: unknown) => {
      try {
        parseDatasetCollection(
          {
            version: 1,
            datasets: [{ dataset: 'a', coordinateSystem: 'block', transform: matrix }],
          },
          'https://example.test/collection.json',
        )
        return true
      } catch {
        return false
      }
    }
    const matrices: readonly unknown[] = [
      // A turn, a flip, a shift and a scale.
      [
        [0, -1, 500],
        [1, 0, -20.5],
      ],
      [
        [-1, 0, 0],
        [0, 1, 0],
      ],
      [
        [1, 0, 30],
        [0, 1, 0],
      ],
      [
        [0.5, 0, 0],
        [0, 0.5, 0],
      ],
      // Not a 2 × 3 matrix of numbers.
      [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      [[1, 0, 0]],
      [
        [1, 0],
        [0, 1],
      ],
      [1, 0, 0, 0, 1, 0],
      'rotate 90',
      {},
      [
        [1, 0, 0],
        [0, '1', 0],
      ],
      [
        [1, 0, null],
        [0, 1, 0],
      ],
    ]

    for (const matrix of matrices) {
      expect(satisfies(transform!, matrix), JSON.stringify(matrix)).toBe(accepted(matrix))
    }
    // The schema cannot say a determinant is not 0, which the parser refuses.
    expect(
      satisfies(transform!, [
        [1, 2, 0],
        [2, 4, 0],
      ]),
    ).toBe(true)
    expect(
      accepted([
        [1, 2, 0],
        [2, 4, 0],
      ]),
    ).toBe(false)
  })

  // Labels stand without an image, so editors must not flag them; only
  // coordinates in image pixels need the image that gives the pixel size.
  it('needs an image for image-pixel coordinates only, as the parser does', () => {
    const entry = schema.$defs?.dataset
    expect(entry?.dependentRequired).not.toHaveProperty('labels')
    expect(entry?.dependentRequired).not.toHaveProperty('coordinates')
    expect(
      entry?.allOf?.map((rule) => {
        const [field] = Object.keys(rule.if?.properties ?? {})

        return [field, rule.if?.properties?.[field ?? '']?.const, rule.then?.required]
      }),
    ).toEqual([
      ['coordinates', 'image-pixels', ['image']],
      ['labelsCoordinates', 'image-pixels', ['image']],
    ])

    const parse = (entry: object) =>
      parseDatasetCollection(
        { version: 1, datasets: [{ dataset: 'a', ...entry }] },
        'https://example.test/collection.json',
      )
    expect(() => parse({ labels: 'cells.parquet' })).not.toThrow()
    expect(() => parse({ coordinates: 'image-pixels' })).toThrow(DatasetCollectionError)
    expect(() =>
      parse({ labels: 'cells.parquet', labelsCoordinates: 'image-pixels' }),
    ).toThrow(DatasetCollectionError)
  })

  // Editors may pass a collection the viewer refuses, such as one naming a
  // dataset twice in two spellings, but must not flag one it opens (EXP-031).
  it('refuses blank strings and repeated entries, as the parser does', () => {
    const strings: Record<string, unknown>[] = []
    const walk = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return
      const record = node as Record<string, unknown>
      if (record.type === 'string' && record.minLength === 1) strings.push(record)
      Object.values(record).forEach(walk)
    }
    walk(schema)

    expect(strings.length).toBeGreaterThan(5)
    for (const node of strings) {
      expect(typeof node.pattern).toBe('string')
      const nonBlank = new RegExp(node.pattern as string)
      expect(nonBlank.test(' \t ')).toBe(false)
      expect(nonBlank.test(' a ')).toBe(true)
    }

    expect(schema.properties?.datasets?.uniqueItems).toBe(true)
    expect(() =>
      parseDatasetCollection(
        { version: 1, datasets: [{ dataset: 'a' }, { dataset: 'a' }] },
        'https://example.test/collection.json',
      ),
    ).toThrow(DatasetCollectionError)
  })

  it('offers the same default values as the dataset manifest', () => {
    for (const key of DATASET_COLLECTION_DEFAULT_KEYS) {
      expect(schema.$defs?.defaults?.properties?.[key]).toEqual(
        manifestSchema.$defs?.defaults?.properties?.[key],
      )
    }
  })
})

// The collections in docs/collections/ are opened from their raw GitHub URLs,
// so their datasets must be on data hosts, or be dataset manifests in this
// repository that point at the data there.
describe('documented collections', () => {
  const rawMain = 'https://raw.githubusercontent.com/cellgeni/explorer/main/'
  const folder = join(process.cwd(), 'docs/collections')
  const files = readdirSync(folder).filter((file) => file.endsWith('.json'))

  it.each(files)('%s is a valid collection with readable dataset URLs', (file) => {
    const collection = parseDatasetCollection(
      JSON.parse(readFileSync(join(folder, file), 'utf8')),
      `${rawMain}docs/collections/${file}`,
    )

    expect(collection.name).toBeDefined()

    for (const entry of collection.datasets) {
      if (!entry.url.startsWith(rawMain)) {
        expect(entry.url).not.toContain('raw.githubusercontent.com')
        continue
      }

      const path = entry.url.slice(rawMain.length)
      const manifest = parseDatasetManifest(
        JSON.parse(readFileSync(join(process.cwd(), path), 'utf8')),
        entry.url,
      )

      for (const manifestFile of Object.values(manifest.files)) {
        expect(manifestFile.url, `${path} points at its data`).not.toContain(
          'raw.githubusercontent.com',
        )
      }
    }
  })
})
