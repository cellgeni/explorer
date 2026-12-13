import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CellQueryCondition } from './cellQuery'
import {
  cellQueryColumns,
  cellQueryImageColumns,
  defaultCellQueryCondition,
  defaultQueryClassName,
  formatCellQueryLink,
  formatCellQueryNumber,
  geneColumn,
  geneColumnId,
  imageColumn,
  imageColumnId,
  isConditionComplete,
  neighbourhoodColumnId,
  neighbourhoodColumnLabel,
  overviewCellColumns,
  overviewFieldsWithValues,
  overviewNumberColumn,
  overviewSegmentationColumn,
  parseCellQueryLink,
  parseGeneColumnId,
  parseImageColumnId,
  parseNeighbourhoodColumnId,
  queryClassId,
  conditionRange,
  storedBoundsText,
  withNumberOperator,
  withNumberScale,
  type CellQueryImageChannelOption,
  type CellQueryImageColumnSpec,
} from './cellQueryModel'

const CELLS = [
  { transcriptCount: 12, cellArea: 40.5, segmentationMethod: 'Interior' },
  { transcriptCount: 0, cellArea: 10, segmentationMethod: 'Boundary' },
  { transcriptCount: 7, segmentationMethod: 'Interior' },
]

describe('cell query columns (plan 23-D2)', () => {
  it('finds the number fields cells have values for, as overviewCellColumns fills them', () => {
    const fields = ['transcriptCount', 'cellArea'] as const

    expect([...overviewFieldsWithValues(CELLS, fields)].sort()).toEqual(
      Object.keys(overviewCellColumns(CELLS).numbers).sort(),
    )
    expect(
      overviewFieldsWithValues([{ transcriptCount: 0 }, { transcriptCount: 0 }], fields),
    ).toEqual(new Set())
    // It stops once each is found: a later cell is not read.
    const cells = [{ transcriptCount: 3, cellArea: 5 }]
    Object.defineProperty(cells, 1, {
      get: () => {
        throw new Error('read past the cells that answered')
      },
    })
    Object.defineProperty(cells, 'length', { value: 2 })
    expect(overviewFieldsWithValues(cells, fields)).toEqual(new Set(fields))
  })

  it('offers the overview columns a platform fills, with their ranges', () => {
    const columns = overviewCellColumns(CELLS)

    expect(columns).toEqual({
      numbers: {
        transcriptCount: { min: 0, max: 12 },
        cellArea: { min: 10, max: 40.5 },
      },
      segmentationMethods: ['Interior', 'Boundary'],
    })
    // H5AD cells all carry a count of 0, which says nothing.
    expect(overviewCellColumns([{ transcriptCount: 0 }, { transcriptCount: 0 }])).toEqual(
      {
        numbers: {},
        segmentationMethods: [],
      },
    )
  })

  it('builds a column per cell, NaN or -1 where a cell has no value', () => {
    expect(Array.from(overviewNumberColumn(CELLS, 'cellArea'))).toEqual([
      40.5,
      10,
      Number.NaN,
    ])
    expect(
      Array.from(overviewSegmentationColumn([...CELLS, {}], ['Interior', 'Boundary'])),
    ).toEqual([0, 1, 0, -1])
  })

  it('lists the cell, class and metadata columns in that order', () => {
    const columns = cellQueryColumns({
      cellColumns: overviewCellColumns(CELLS),
      setOptions: [
        { id: 'analysis:leiden', label: 'leiden', classCount: 8, kind: 'loaded' },
        {
          id: 'saved-selections',
          label: 'Selections',
          classCount: 2,
          kind: 'selections',
        },
      ],
      tracks: [
        { id: 'h5ad:score', label: 'score', values: null, cellCount: 3, min: -1, max: 2 },
      ],
    })

    expect(columns.map((column) => [column.id, column.group, column.kind])).toEqual([
      ['cell:transcripts', 'Cell', 'number'],
      ['cell:area', 'Cell', 'number'],
      ['cell:segmentation', 'Cell', 'category'],
      ['set:analysis:leiden', 'Classes', 'category'],
      ['set:saved-selections', 'Classes', 'category'],
      ['track:h5ad:score', 'Metadata', 'number'],
    ])
    expect(columns[1]).toMatchObject({ label: 'Cell area', unit: 'µm²' })
    expect(columns[5]).toMatchObject({ range: { min: -1, max: 2 } })
  })
})

describe('cell query conditions (plan 23-B, 23-D3)', () => {
  it('starts a number condition at the whole range and a class condition empty', () => {
    const [transcripts, , segmentation] = cellQueryColumns({
      cellColumns: overviewCellColumns(CELLS),
      setOptions: [],
      tracks: [],
    })

    expect(transcripts && defaultCellQueryCondition(transcripts)).toEqual({
      kind: 'number',
      columnId: 'cell:transcripts',
      operator: 'between',
      min: 0,
      max: 12,
    })
    const classes = segmentation && defaultCellQueryCondition(segmentation)
    expect(classes).toEqual({
      kind: 'category',
      columnId: 'cell:segmentation',
      operator: 'in',
      classIds: [],
    })
    expect(classes && isConditionComplete(classes)).toBe(false)
  })

  it('keeps a shared bound when the operator changes, filling the other from the range', () => {
    const atLeast: CellQueryCondition = {
      kind: 'number',
      columnId: 'cell:area',
      operator: 'at-least',
      min: 20,
      max: Infinity,
    }

    expect(
      atLeast.kind === 'number' &&
        withNumberOperator(atLeast, 'between', { min: 0, max: 50 }),
    ).toMatchObject({ operator: 'between', min: 20, max: 50 })
    expect(isConditionComplete(atLeast)).toBe(true)
  })
})

describe('log1p gene conditions (plan 35)', () => {
  const atLeast = {
    kind: 'number',
    columnId: 'gene:EPCAM',
    operator: 'at-least',
    min: 1,
    max: Infinity,
  } as const

  it('keeps the bounds typed and says what they are as stored values', () => {
    const log1p = withNumberScale(atLeast, 'log1p')

    expect(log1p).toEqual({ ...atLeast, scale: 'log1p' })
    expect(log1p.kind === 'number' && storedBoundsText(log1p)).toBe(
      'Stored values at least 1.718',
    )
    expect(log1p.kind === 'number' && withNumberScale(log1p, 'stored')).toEqual(atLeast)
    expect(storedBoundsText(atLeast)).toBeNull()
    expect(
      storedBoundsText({ ...atLeast, operator: 'between', max: 2, scale: 'log1p' }),
    ).toBe('Stored values from 1.718 to 6.389')
  })

  it('gives the range in log1p, or none where log1p of it is not a number', () => {
    const range = { min: 0, max: 99 }

    expect(conditionRange(atLeast, range)).toBe(range)
    expect(conditionRange({ ...atLeast, scale: 'log1p' }, range)).toEqual({
      min: 0,
      max: Math.log1p(99),
    })
    expect(
      conditionRange({ ...atLeast, scale: 'log1p' }, { min: -2, max: 3 }),
    ).toBeUndefined()
  })
})

describe('query= (plan 23-D9)', () => {
  it('writes and reads conditions, escaping the separators in IDs', () => {
    const conditions: readonly CellQueryCondition[] = [
      {
        kind: 'category',
        columnId: 'set:custom:my-file:set',
        operator: 'not-in',
        classIds: ['a,b', 'c;d', 'e|f', '50%'],
      },
      { kind: 'number', columnId: 'cell:area', operator: 'between', min: 1.5, max: 20 },
      {
        kind: 'number',
        columnId: 'track:x',
        operator: 'at-least',
        min: -3,
        max: Infinity,
      },
      {
        kind: 'number',
        columnId: 'track:y',
        operator: 'at-most',
        min: -Infinity,
        max: 0.1,
      },
    ]
    const link = formatCellQueryLink(conditions)

    expect(link).toBe(
      'set:custom:my-file:set|not-in|a%2Cb,c%3Bd,e%7Cf,50%25;cell:area|between|1.5,20;track:x|at-least|-3;track:y|at-most|0.1',
    )
    expect(parseCellQueryLink(link)).toEqual(conditions)
    expect(formatCellQueryLink([])).toBeUndefined()
  })

  it('writes a gene condition in log1p as a fourth part, and reads it only for genes', () => {
    const conditions: readonly CellQueryCondition[] = [
      {
        kind: 'number',
        columnId: 'gene:EPCAM',
        operator: 'at-least',
        min: 0.5,
        max: Infinity,
        scale: 'log1p',
      },
      { kind: 'number', columnId: 'gene:CD3E', operator: 'between', min: 1, max: 4 },
    ]
    const link = formatCellQueryLink(conditions)

    expect(link).toBe('gene:EPCAM|at-least|0.5|log1p;gene:CD3E|between|1,4')
    expect(parseCellQueryLink(link)).toEqual(conditions)
    expect(parseCellQueryLink('cell:area|at-most|3|log1p')).toEqual([
      {
        kind: 'number',
        columnId: 'cell:area',
        operator: 'at-most',
        min: -Infinity,
        max: 3,
      },
    ])
  })

  it('drops conditions that do not parse', () => {
    expect(
      parseCellQueryLink(
        'cell:area|between|1;|in|a;x|nope|1;track:t|at-least|abc;set:s|in|',
      ),
    ).toEqual([{ kind: 'category', columnId: 'set:s', operator: 'in', classIds: [] }])
  })

  it('round-trips any number', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (value) => {
        const [condition] = parseCellQueryLink(
          formatCellQueryLink([
            {
              kind: 'number',
              columnId: 'n',
              operator: 'between',
              min: value,
              max: value,
            },
          ]),
        )
        // -0 reads back as 0, which compares the same.
        const expected = value === 0 ? 0 : value
        expect(condition).toMatchObject({ min: expected, max: expected })
      }),
    )
  })
})

describe('image columns (plan 26-D1, D9)', () => {
  const DAPI: CellQueryImageChannelOption = {
    id: 'Channel:0',
    name: 'DAPI',
    levels: [0.2125, 0.425, 0.8500331, 1.7],
    defaultLevel: 2,
    threshold: 2176,
  }

  it('writes the statistic, level, plane, threshold and radius before the channel', () => {
    expect(imageColumnId({ stat: 'mean', level: 2, channelId: 'Channel:0' })).toBe(
      'image:mean:2:Channel:0',
    )
    expect(
      imageColumnId({
        stat: 'above',
        level: 1,
        z: 3,
        threshold: 2176,
        radius: 5,
        channelId: 'layer:Channel:1',
      }),
    ).toBe('image:above:1:z3:t2176:r5:layer:Channel:1')
    // A time point follows the plane (plan 28).
    expect(
      imageColumnId({
        stat: 'above',
        level: 1,
        z: 3,
        timePoint: 21,
        threshold: 2176,
        channelId: 'Channel:1',
      }),
    ).toBe('image:above:1:z3:time21:t2176:Channel:1')
    // The mean has no threshold.
    expect(
      imageColumnId({ stat: 'mean', level: 2, threshold: 9, channelId: 'Channel:0' }),
    ).toBe('image:mean:2:Channel:0')
  })

  it('reads the IDs back, channels with colons included', () => {
    fc.assert(
      fc.property(
        fc.record(
          {
            stat: fc.constantFrom('mean' as const, 'above' as const),
            level: fc.nat(12),
            z: fc.nat(200),
            timePoint: fc.nat(1000),
            // A link writes -0 as 0.
            threshold: fc
              .double({ min: -1e6, max: 1e6, noNaN: true })
              .map((value) => value + 0),
            radius: fc.double({ min: 0.01, max: 100, noNaN: true }),
            channelId: fc.constantFrom('Channel:0', 'layer:Channel:12', 'DAPI'),
          },
          { requiredKeys: ['stat', 'level', 'channelId'] },
        ),
        (spec) => {
          const { threshold, ...rest } = spec
          const expected: CellQueryImageColumnSpec =
            spec.stat === 'above' && threshold !== undefined ? spec : rest
          expect(parseImageColumnId(imageColumnId(spec))).toEqual(expected)
        },
      ),
    )
  })

  it('reads nothing from IDs that are not image columns', () => {
    for (const id of [
      'cell:area',
      'image:max:2:Channel:0',
      'image:mean:two:Channel:0',
      'image:mean:2',
      'image:mean:2:r0:Channel:0',
    ]) {
      expect(parseImageColumnId(id)).toBeNull()
    }
  })

  it('names the channel, statistic and level in the label', () => {
    expect(
      imageColumn({ stat: 'mean', level: 2, channelId: 'Channel:0' }, DAPI),
    ).toMatchObject({
      label: 'DAPI mean (0.85 µm/px)',
      kind: 'number',
      group: 'Image',
    })
    expect(
      imageColumn(
        {
          stat: 'above',
          level: 1,
          z: 4,
          threshold: 2176,
          radius: 5,
          channelId: 'Channel:0',
        },
        DAPI,
      ).label,
    ).toBe('DAPI % above 2,176 (z 4, 0.42 µm/px, radius 5 µm)')
  })

  it('lists each channel at its default level, waiting for a threshold where needed', () => {
    const columns = cellQueryImageColumns({
      channels: [DAPI, { ...DAPI, id: 'Channel:1', name: '18S', threshold: 'finding' }],
      z: undefined,
      radius: undefined,
      channelsInUse: [],
    })

    expect(columns.map((column) => [column.id, column.disabled])).toEqual([
      ['image:mean:2:Channel:0', undefined],
      ['image:above:2:t2176:Channel:0', undefined],
      ['image:mean:2:Channel:1', undefined],
      ['image:above:2:Channel:1', 'Finding a threshold…'],
    ])
  })

  it('lists a fourth channel but cannot add it while three are in use', () => {
    const channels = ['A', 'B', 'C', 'D'].map((name, index) => ({
      ...DAPI,
      id: `Channel:${index.toString()}`,
      name,
    }))
    const columns = cellQueryImageColumns({
      channels,
      z: 2,
      radius: 5,
      channelsInUse: ['Channel:0', 'Channel:1', 'Channel:2'],
    })

    expect(
      columns.find((column) => column.id === 'image:mean:2:z2:r5:Channel:0')?.disabled,
    ).toBeUndefined()
    expect(
      columns.find((column) => column.id === 'image:mean:2:z2:r5:Channel:3')?.disabled,
    ).toBe('Up to 3 channels are measured at a time: A, B and C are in use.')
  })

  it('starts a condition at half the pixels above, or a mean at the threshold', () => {
    const above = imageColumn(
      { stat: 'above', level: 2, threshold: 2176, channelId: 'Channel:0' },
      DAPI,
    )
    const mean = imageColumn({ stat: 'mean', level: 2, channelId: 'Channel:0' }, DAPI)

    expect(defaultCellQueryCondition(above, 2176)).toMatchObject({
      operator: 'at-least',
      min: 50,
    })
    expect(defaultCellQueryCondition(mean, 2176)).toMatchObject({
      operator: 'at-least',
      min: 2176,
    })
  })

  it('keeps image conditions in the link', () => {
    const conditions: CellQueryCondition[] = [
      {
        kind: 'number',
        columnId: 'image:above:2:t2176:Channel:0',
        operator: 'at-least',
        min: 40,
        max: Infinity,
      },
      {
        kind: 'number',
        columnId: 'image:mean:2:r5:Channel:0',
        operator: 'at-least',
        min: 300,
        max: Infinity,
      },
    ]
    const link = formatCellQueryLink(conditions)

    expect(link).toBe(
      'image:above:2:t2176:Channel:0|at-least|40;image:mean:2:r5:Channel:0|at-least|300',
    )
    expect(parseCellQueryLink(link)).toEqual(conditions)
  })
})

describe('cell query text', () => {
  it('formats whole numbers, decimals and very small values', () => {
    expect(formatCellQueryNumber(1234)).toBe('1,234')
    expect(formatCellQueryNumber(12.3456)).toBe('12.35')
    expect(formatCellQueryNumber(3.932982e-14)).toBe('3.93e-14')
    expect(formatCellQueryNumber(Number.NaN)).toBe('')
  })

  it('numbers saved classes after the highest kept', () => {
    const annotations = [
      { id: 'query:2:t-cells', label: 'T cells', cellIds: [] },
      { id: 'roi:5:roi-5', label: 'ROI 5', cellIds: [] },
    ]

    expect(queryClassId(annotations, 'Tumour edge')).toEqual({
      id: 'query:3:tumour-edge',
      number: 3,
    })
    expect(defaultQueryClassName(annotations)).toBe('Query 3')
    expect(defaultQueryClassName([])).toBe('Query 1')
  })
})

describe('distance columns (plan 33-D3)', () => {
  const setOptions = [
    { id: 'analysis:leiden', label: 'leiden', classCount: 8, kind: 'loaded' as const },
  ]

  it('offers a distance to each class set where cells are placed in space', () => {
    const columns = (unit: string | null) =>
      cellQueryColumns({
        cellColumns: overviewCellColumns([]),
        setOptions,
        tracks: [],
        neighbourhoodUnit: unit,
      })

    expect(columns(null).map((column) => column.id)).toEqual(['set:analysis:leiden'])
    expect(columns('µm')[1]).toMatchObject({
      id: 'near:analysis%3Aleiden:',
      label: 'Distance to a leiden class',
      group: 'Neighbourhood',
      kind: 'number',
      unit: 'µm',
      classCount: 8,
      source: {
        kind: 'neighbourhood',
        setKind: 'loaded',
        setId: 'analysis:leiden',
        classIds: [],
        measure: 'centres',
      },
    })
  })

  it('reads the set, classes and measure back from the ID, with separators in them', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.array(fc.string({ minLength: 1 }), { maxLength: 4 }),
        fc.constantFrom('centres' as const, 'edges' as const),
        (setId, classIds, measure) => {
          expect(
            parseNeighbourhoodColumnId(neighbourhoodColumnId(setId, classIds, measure)),
          ).toEqual({
            setId,
            classIds,
            measure,
          })
        },
      ),
    )
    expect(neighbourhoodColumnId('leiden', ['T'], 'edges')).toBe('nearEdges:leiden:T')
    expect(parseNeighbourhoodColumnId('set:leiden')).toBeNull()
    expect(parseNeighbourhoodColumnId('near::a')).toBeNull()
    expect(parseNeighbourhoodColumnId('nearEdges::a')).toBeNull()
  })

  it('names one or two classes, and counts more', () => {
    expect(neighbourhoodColumnLabel('leiden', ['T cells'])).toBe(
      'Distance to T cells (leiden)',
    )
    expect(neighbourhoodColumnLabel('leiden', ['T cells', 'B cells'])).toBe(
      'Distance to T cells or B cells (leiden)',
    )
    expect(neighbourhoodColumnLabel('leiden', ['a', 'b', 'c'])).toBe(
      'Distance to 3 classes of leiden',
    )
    // Between edges (33-D13).
    expect(neighbourhoodColumnLabel('leiden', ['T cells'], 'edges')).toBe(
      'Edge distance to T cells (leiden)',
    )
  })

  it('starts within 20 and waits for a class', () => {
    const column = cellQueryColumns({
      cellColumns: overviewCellColumns([]),
      setOptions,
      tracks: [],
      neighbourhoodUnit: 'µm',
    })[1]
    if (column === undefined) throw new Error('No distance column')
    const condition = defaultCellQueryCondition(column)

    expect(condition).toEqual({
      kind: 'number',
      columnId: 'near:analysis%3Aleiden:',
      operator: 'at-most',
      min: -Infinity,
      max: 20,
    })
    expect(isConditionComplete(condition)).toBe(false)
    const chosen = {
      ...condition,
      columnId: neighbourhoodColumnId('analysis:leiden', ['analysis:leiden:T, NK']),
    }
    expect(isConditionComplete(chosen)).toBe(true)
    // The link keeps the classes, commas and colons in them included.
    expect(parseCellQueryLink(formatCellQueryLink([chosen]))).toEqual([chosen])
  })
})

describe('gene columns (plan 35-D1, D4)', () => {
  it('lists the chosen genes after the classes, by name', () => {
    const columns = cellQueryColumns({
      cellColumns: overviewCellColumns([]),
      setOptions: [
        { id: 'analysis:leiden', label: 'leiden', classCount: 8, kind: 'loaded' },
      ],
      genes: ['CD3E', 'HLA-DRA'],
      tracks: [
        { id: 'h5ad:score', label: 'score', values: null, cellCount: 3, min: -1, max: 2 },
      ],
    })

    expect(columns.map((column) => [column.id, column.group, column.label])).toEqual([
      ['set:analysis:leiden', 'Classes', 'leiden'],
      ['gene:CD3E', 'Genes', 'CD3E'],
      ['gene:HLA-DRA', 'Genes', 'HLA-DRA'],
      ['track:h5ad:score', 'Metadata', 'score'],
    ])
  })

  it('reads the gene back from the ID, colons and separators included', () => {
    for (const gene of ['CD3E', 'ENSG0001:CD3E', 'a|b;c,d%']) {
      expect(parseGeneColumnId(geneColumnId(gene))).toBe(gene)
    }
    expect(parseGeneColumnId('gene:')).toBeNull()
    expect(parseGeneColumnId('track:CD3E')).toBeNull()
  })

  it('says what the values of a gene condition are in, naming a chosen matrix (ISS-146)', () => {
    expect(geneColumn('Actb').note).toBe(
      'Values as stored in the matrix; the legend and Plots may show another scale.',
    )
    expect(geneColumn('Actb', undefined, '/layers/counts').note).toBe(
      'Values as stored in the matrix layers/counts; the legend and Plots may show another scale.',
    )
  })

  it('starts at least one count, and keeps the condition in the link', () => {
    const condition = defaultCellQueryCondition(geneColumn('a|b;c,d%'))

    expect(condition).toEqual({
      kind: 'number',
      columnId: 'gene:a|b;c,d%',
      operator: 'at-least',
      min: 1,
      max: Infinity,
    })
    expect(isConditionComplete(condition)).toBe(true)
    expect(parseCellQueryLink(formatCellQueryLink([condition]))).toEqual([condition])
  })
})
