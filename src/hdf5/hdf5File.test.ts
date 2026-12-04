import { describe, expect, it } from 'vitest'
import { bdvFixtureValue, fixtureByteSource } from '../test/bdvFixtures'
import { Hdf5File, type Hdf5Dataset } from './hdf5File'
import { decodeHdf5Chunk } from './hdf5Filters'

async function openFixture(name: string) {
  const source = fixtureByteSource(name)
  return { file: await Hdf5File.open(source), source }
}

async function requireDataset(file: Hdf5File, path: string): Promise<Hdf5Dataset> {
  const dataset = await file.dataset(path)

  if (dataset === undefined) {
    throw new Error(`${path} is missing`)
  }

  return dataset
}

// The values of one chunk, decoded and read as uint16 in the dataset's order.
async function chunkValues(
  file: Hdf5File,
  dataset: Hdf5Dataset,
  coords: readonly number[],
): Promise<Uint16Array | undefined> {
  const [location] = await file.chunkLocations(dataset, [coords])

  if (location === undefined) {
    return undefined
  }

  if (dataset.layout.kind !== 'chunked') {
    throw new Error('not chunked')
  }

  const [stored] = await file.readChunks([location])
  const elements = dataset.layout.chunkDims.reduce((product, size) => product * size, 1)
  const bytes = decodeHdf5Chunk(stored ?? new Uint8Array(), {
    filters: dataset.filters,
    filterMask: location.filterMask,
    elementSize: dataset.datatype.size,
    elements,
  })

  return new Uint16Array(bytes.slice().buffer)
}

function expectChunk(
  values: Uint16Array | undefined,
  dataset: Hdf5Dataset,
  coords: readonly number[],
  expected: (z: number, y: number, x: number) => number,
): void {
  if (dataset.layout.kind !== 'chunked' || values === undefined) {
    throw new Error('no chunk')
  }

  const [cz = 1, cy = 1, cx = 1] = dataset.layout.chunkDims
  const [sz = 0, sy = 0, sx = 0] = dataset.shape
  let compared = 0

  for (let dz = 0; dz < cz; dz += 1) {
    for (let dy = 0; dy < cy; dy += 1) {
      for (let dx = 0; dx < cx; dx += 1) {
        const z = (coords[0] ?? 0) * cz + dz
        const y = (coords[1] ?? 0) * cy + dy
        const x = (coords[2] ?? 0) * cx + dx

        if (z < sz && y < sy && x < sx) {
          expect(values[(dz * cy + dy) * cx + dx]).toBe(expected(z, y, x))
          compared += 1
        }
      }
    }
  }

  expect(compared).toBeGreaterThan(0)
}

describe('Hdf5File on files in the format BigStitcher writes (superblock 0)', () => {
  it('reads the superblock and resolves BDV paths through symbol tables', async () => {
    const { file } = await openFixture('tiny.h5')

    expect(file.superblock.version).toBe(0)
    expect(file.superblock.rootSymbolTable).toBeDefined()
    expect(await file.resolve('t00000/s01/1/cells')).toBeTypeOf('number')
    expect(await file.resolve('t00002/s03/0/cells')).toBeUndefined()
    expect(await file.resolve('t00001')).toBeUndefined()
  })

  it('lists the members of groups', async () => {
    const { file } = await openFixture('tiny.h5')
    const root = await file.members('/')

    expect(root).toEqual(
      expect.arrayContaining(['s00', 's01', 's02', 's03', 't00000', 't00002']),
    )
    expect(root).not.toContain('t00001')
    expect(await file.members('t00000/s01')).toEqual(['0', '1'])
    expect(await file.members('t00001')).toBeUndefined()
  })

  it('reads small numeric datasets', async () => {
    const { file } = await openFixture('tiny.h5')

    expect(await file.readNumbers(await requireDataset(file, 's00/resolutions'))).toEqual(
      [1, 1, 1, 2, 2, 1],
    )
    expect(
      await file.readNumbers(await requireDataset(file, 's03/subdivisions')),
    ).toEqual([8, 8, 2, 8, 8, 2])
  })

  it('describes chunked datasets', async () => {
    const { file } = await openFixture('tiny.h5')
    const dataset = await requireDataset(file, 't00000/s00/0/cells')

    expect(dataset.shape).toEqual([6, 24, 72])
    expect(dataset.datatype).toEqual({
      kind: 'integer',
      size: 2,
      signed: true,
      bigEndian: false,
    })
    expect(dataset.layout).toMatchObject({ kind: 'chunked', chunkDims: [2, 8, 8] })
    expect(dataset.filters.map((filter) => filter.id)).toEqual([2, 1])
  })

  it('finds every chunk of a B-tree with more than one leaf', async () => {
    const { file } = await openFixture('tiny.h5')
    const dataset = await requireDataset(file, 't00000/s00/0/cells')
    const coords = []

    for (let z = 0; z < 3; z += 1) {
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 9; x += 1) {
          coords.push([z, y, x])
        }
      }
    }

    const locations = await file.chunkLocations(dataset, coords)

    expect(locations.every((location) => location !== undefined)).toBe(true)
    expect(new Set(locations.map((location) => location?.address)).size).toBe(81)
    expect(
      await file.chunkLocations(dataset, [
        [3, 0, 0],
        [0, 3, 0],
        [0, 0, 9],
      ]),
    ).toEqual([undefined, undefined, undefined])
  })

  it.each([
    [0, 'shuffle and deflate'],
    [1, 'scale-offset and deflate'],
    [2, 'no filters'],
    [3, 'deflate and Fletcher-32'],
  ])('decodes the chunks of setup %i (%s)', async (setup) => {
    const { file } = await openFixture('tiny.h5')

    // Timepoint 2 has no setup 3.
    const later = setup === 3 ? 0 : 2

    for (const [timepoint, level, coords] of [
      [later, 0, [1, 2, 8]],
      [0, 1, [2, 1, 4]],
      [later, 1, [0, 0, 0]],
    ] as const) {
      const dataset = await requireDataset(
        file,
        `t${timepoint.toString().padStart(5, '0')}/s0${setup.toString()}/${level.toString()}/cells`,
      )
      expectChunk(await chunkValues(file, dataset, coords), dataset, coords, (z, y, x) =>
        bdvFixtureValue(setup, timepoint, level, z, y, x),
      )
    }
  })

  it('leaves chunks that were never written out', async () => {
    const { file } = await openFixture('tiny.h5')
    const dataset = await requireDataset(file, 't00000/s02/0/cells')
    const locations = await file.chunkLocations(dataset, [
      [0, 0, 0],
      [0, 2, 3],
      [0, 0, 4],
      [1, 0, 0],
    ])

    expect(locations.map((location) => location !== undefined)).toEqual([
      true,
      true,
      false,
      false,
    ])
  })

  it('reads a root group whose symbol table spans several nodes', async () => {
    const { file } = await openFixture('many-timepoints.h5')

    for (const timepoint of [0, 17, 39]) {
      const path = `t${timepoint.toString().padStart(5, '0')}/s00/0/cells`
      const dataset = await requireDataset(file, path)
      expectChunk(
        await chunkValues(file, dataset, [0, 0, 0]),
        dataset,
        [0, 0, 0],
        (z, y, x) => bdvFixtureValue(0, timepoint, 0, z, y, x),
      )
    }

    expect(await file.resolve('t00005')).toBeTypeOf('number')
    expect(await file.resolve('t00005/s00')).toBeUndefined()
    expect(await file.resolve('t00040')).toBeUndefined()

    const names = (await file.members('/')) ?? []

    expect(names.filter((name) => name.startsWith('t'))).toEqual(
      Array.from(
        { length: 40 },
        (_value, index) => `t${index.toString().padStart(5, '0')}`,
      ),
    )
    expect(names).toContain('s00')
  })
})

describe('Hdf5File metadata reads', () => {
  it('reads B-tree nodes asked for together in one request', async () => {
    const { file, source } = await openFixture('spread-btree.h5')
    const dataset = await requireDataset(file, 'data')
    const before = source.reads.length
    const coords = Array.from({ length: 800 }, (_value, chunk) => [0, 0, chunk])
    const locations = await file.chunkLocations(dataset, coords)
    const metadataReads = source.reads.slice(before)

    expect(locations.every((location) => location !== undefined)).toBe(true)
    // The leaves past the first read: one request, not one per leaf.
    expect(metadataReads).toHaveLength(1)
    expect(metadataReads[0]?.end).toBeGreaterThan(256 * 1024)

    for (const chunk of [0, 511, 799]) {
      const [location] = await file.chunkLocations(dataset, [[0, 0, chunk]])
      const [stored] = await file.readChunks(location === undefined ? [] : [location])

      expect([...(stored ?? [])]).toEqual(
        Array.from({ length: 512 }, (_value, index) => (chunk * 512 + index) % 251),
      )
    }
  })
})

describe('Hdf5File on newer formats', () => {
  it('reads groups of link messages and variable-length string attributes (HDF5 1.8)', async () => {
    const { file } = await openFixture('uint8.h5')
    const dataset = await requireDataset(file, 't00000/s00/0/cells')

    expect(file.superblock.version).toBe(2)
    expect(await file.members('/')).toEqual(expect.arrayContaining(['s00', 't00000']))
    expect(await file.stringAttribute('s00', 'dataType')).toBe('uint8')
    expect(dataset.datatype).toMatchObject({ kind: 'integer', size: 1, signed: false })
    expect(
      await file.chunkLocations(dataset, [
        [0, 0, 0],
        [0, 0, 1],
      ]),
    ).toEqual([
      expect.objectContaining({ filterMask: 0 }),
      expect.objectContaining({ filterMask: 0 }),
    ])
  })

  it('reads fixed array, single chunk and implicit indexes (HDF5 1.10)', async () => {
    const { file } = await openFixture('latest.h5')

    expect(file.superblock.version).toBe(3)
    expect(await file.stringAttribute('s00', 'dataType')).toBe('uint16')

    const level0 = await requireDataset(file, 't00000/s00/0/cells')
    const level1 = await requireDataset(file, 't00000/s00/1/cells')
    const level2 = await requireDataset(file, 't00000/s00/2/cells')

    expect(level0.layout).toMatchObject({ index: { kind: 'fixed-array' } })
    expect(level1.layout).toMatchObject({ index: { kind: 'single' } })
    expect(level2.layout).toMatchObject({ index: { kind: 'implicit' } })

    for (const [dataset, level, coords] of [
      [level0, 0, [0, 1, 2]],
      [level1, 1, [0, 0, 0]],
      [level2, 2, [0, 1, 2]],
    ] as const) {
      expectChunk(await chunkValues(file, dataset, coords), dataset, coords, (z, y, x) =>
        bdvFixtureValue(0, 0, level, z, y, x),
      )
    }
  })

  it('reads entries from the pages of a paged fixed array', async () => {
    const { file } = await openFixture('paged-fixed-array.h5')
    const dataset = await requireDataset(file, 'data')

    for (const chunk of [0, 1, 1023, 1024, 1099]) {
      const values = await chunkValues(file, dataset, [0, 0, chunk])
      const [location] = await file.chunkLocations(dataset, [[0, 0, chunk]])
      const [stored] = await file.readChunks(location === undefined ? [] : [location])

      expect(values).toBeDefined()
      expect([...(stored ?? [])]).toEqual(
        Array.from({ length: 8 }, (_value, index) => (chunk * 8 + index) % 256),
      )
    }
  })
})

describe('Hdf5File on chunks compressed with Zstandard', () => {
  it.each([
    [0, 'Zstandard', [32015]],
    [1, 'shuffle and Zstandard', [2, 32015]],
  ])('decodes the chunks of setup %i (%s)', async (setup, _filters, ids) => {
    const { file } = await openFixture('zstd.h5')
    const dataset = await requireDataset(file, `t00000/s0${setup.toString()}/0/cells`)

    expect(dataset.filters.map((filter) => filter.id)).toEqual(ids)

    // Each chunk is 160 KiB, two Zstandard blocks.
    for (const coords of [
      [0, 0, 0],
      [0, 0, 1],
    ]) {
      expectChunk(await chunkValues(file, dataset, coords), dataset, coords, (z, y, x) =>
        bdvFixtureValue(setup, 0, 0, z, y, x),
      )
    }
  })
})
