import { act, render } from '@testing-library/react'
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asCellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'
import { NO_ANNOTATION_GROUP_ID } from '../../data/datasetAnnotations'
import type { ObservationColorMode } from '../../rendering/cellStyling'
import type { DatasetLoadState } from '../dataset/datasetLoadModel'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import type { RoiState } from '../roi/roiModel'
import type { AnnotationState } from './annotationModel'
import { useAnnotationWorkflow } from './useAnnotationWorkflow'
import type { Annotation } from '../../data/annotation'

interface Snapshot {
  readonly annotationColors: Readonly<Record<string, string>>
  readonly annotationState: AnnotationState<StructuredLoadError>
  readonly cellMetadataTracks: readonly ContinuousCellMetadataTrack[]
  readonly debugMessages: readonly string[]
  readonly hiddenAnnotationIds: readonly string[]
  readonly observationColorMode: ObservationColorMode
  readonly roiName: string
  readonly selectedAnnotationGroupId: string
}

let api: ReturnType<typeof useAnnotationWorkflow>
let snapshot: Snapshot

const NO_DATASET_CELL_IDS: ReadonlySet<string> = new Set()

function Probe({
  colorModeBeforeAnnotations = null,
  datasetCellIds = NO_DATASET_CELL_IDS,
  initialAnnotationState = { status: 'idle' },
  initialColorMode = 'transcript-count',
  initialHiddenAnnotationIds = [],
  loadAnnotations,
  onReady,
  roiState = { status: 'idle' },
  selectedAnnotationGroupId = 'cluster-a',
}: {
  readonly colorModeBeforeAnnotations?: ObservationColorMode | null
  readonly datasetCellIds?: ReadonlySet<string>
  readonly initialAnnotationState?: AnnotationState<StructuredLoadError>
  readonly initialColorMode?: ObservationColorMode
  readonly initialHiddenAnnotationIds?: readonly string[]
  readonly loadAnnotations: Parameters<
    typeof useAnnotationWorkflow
  >[0]['loaders']['loadAnnotations']
  readonly onReady: (
    nextApi: ReturnType<typeof useAnnotationWorkflow>,
    nextSnapshot: Snapshot,
  ) => void
  readonly roiState?: RoiState<StructuredLoadError>
  readonly selectedAnnotationGroupId?: string
}) {
  const [annotationColors, setAnnotationColors] = React.useState<
    Readonly<Record<string, string>>
  >({})
  const [annotationState, setAnnotationState] =
    React.useState<AnnotationState<StructuredLoadError>>(initialAnnotationState)
  const [hiddenAnnotationIds, setHiddenAnnotationIds] = React.useState<readonly string[]>(
    initialHiddenAnnotationIds,
  )
  const [, setHiddenAnnotationSetIds] = React.useState<readonly string[]>([])
  const [cellMetadataTracks, setCellMetadataTracks] = React.useState<
    readonly ContinuousCellMetadataTrack[]
  >([])
  const [, setSelectedCellMetadataTrackId] = React.useState<string | null>(null)
  const [observationColorMode, setObservationColorMode] =
    React.useState<ObservationColorMode>(initialColorMode)
  const [roiName] = React.useState('Marker ROI')
  const [groupId, setSelectedAnnotationGroupId] = React.useState(
    selectedAnnotationGroupId,
  )
  const debugMessagesRef = React.useRef<string[]>([])
  const datasetAbortRef = React.useRef<AbortController | null>(new AbortController())
  const loadRequestIdRef = React.useRef(7)
  const roiIdRef = React.useRef(0)
  const loadState: DatasetLoadState<StructuredLoadError> = {
    status: 'ready',
    url: 'https://example.test/output',
    cellCount: 2,
  }

  const nextApi = useAnnotationWorkflow({
    callbacks: {
      appendDebugEvent: (message) => {
        debugMessagesRef.current.push(message)
      },
    },
    data: {
      annotationState,
      cellMetadataTracks,
      colorModeBeforeAnnotations: () => colorModeBeforeAnnotations,
      datasetCellIds,
      datasetUrl: 'https://example.test/output',
      loadState,
      roiName,
      roiState,
      selectedAnnotationGroupId: groupId,
    },
    loaders: { loadAnnotations },
    refs: {
      datasetAbortRef,
      loadRequestIdRef,
      roiIdRef,
    },
    setters: {
      setAnnotationColors,
      setAnnotationState,
      setCellMetadataTracks,
      setHiddenAnnotationIds,
      setHiddenAnnotationSetIds,
      setObservationColorMode,
      setSelectedAnnotationGroupId,
      setSelectedCellMetadataTrackId,
    },
  })

  React.useEffect(() => {
    onReady(nextApi, {
      annotationColors,
      annotationState,
      cellMetadataTracks,
      debugMessages: debugMessagesRef.current,
      hiddenAnnotationIds,
      observationColorMode,
      roiName,
      selectedAnnotationGroupId: groupId,
    })
  })

  return null
}

describe('useAnnotationWorkflow', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('loads annotation groups and activates annotation coloring', async () => {
    const annotations: readonly Annotation[] = [
      { id: 'a', label: 'Astrocytes', cellIds: [asCellId('aaaaaaaa-1')] },
    ]
    const loadAnnotations = vi.fn(async () => annotations)

    render(
      <Probe
        initialHiddenAnnotationIds={['a']}
        loadAnnotations={loadAnnotations}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    act(() => {
      api.handleLoadAnnotations()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(loadAnnotations).toHaveBeenCalledWith(
      'https://example.test/output',
      expect.objectContaining({
        groupId: 'cluster-a',
        signal: expect.any(AbortSignal),
      }),
    )
    // The loaded set is recorded for share links (groups=).
    expect(snapshot.annotationState).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      annotations,
      groupId: 'cluster-a',
    })
    expect(snapshot.observationColorMode).toBe('annotations')
    expect(snapshot.annotationColors.a).toBe('#0072b2')
    expect(snapshot.hiddenAnnotationIds).toEqual([])
    expect(snapshot.debugMessages).toContain('Annotations loaded: 1 labels')
  })

  it('does not load annotations when no annotation group is selected', () => {
    const loadAnnotations = vi.fn(async () => [])

    render(
      <Probe
        loadAnnotations={loadAnnotations}
        selectedAnnotationGroupId={NO_ANNOTATION_GROUP_ID}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    act(() => {
      api.handleLoadAnnotations()
    })

    expect(loadAnnotations).not.toHaveBeenCalled()
    expect(snapshot.annotationState).toEqual({ status: 'idle' })
  })

  it('removes annotations without leaving stale hidden visibility ids', () => {
    const removableAnnotations: readonly Annotation[] = [
      { id: 'a', label: 'Astrocytes', cellIds: [asCellId('aaaaaaaa-1')] },
      { id: 'b', label: 'Neurons', cellIds: [asCellId('bbbbbbbb-2')] },
    ]

    render(
      <Probe
        initialAnnotationState={{
          status: 'ready',
          url: 'https://example.test/output',
          annotations: removableAnnotations,
        }}
        initialHiddenAnnotationIds={['a', 'b']}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    act(() => {
      api.handleRemoveAnnotation('a')
    })

    expect(
      snapshot.annotationState.status === 'ready'
        ? snapshot.annotationState.annotations.map((annotation) => annotation.id)
        : [],
    ).toEqual(['b'])
    expect(snapshot.hiddenAnnotationIds).toEqual(['b'])

    act(() => {
      api.handleClearAnnotations()
    })

    expect(snapshot.annotationState).toEqual({ status: 'idle' })
    expect(snapshot.hiddenAnnotationIds).toEqual([])
  })

  it('keeps a colour mode that does not show the annotations', () => {
    let api!: ReturnType<typeof useAnnotationWorkflow>
    let snapshot!: Snapshot

    render(
      <Probe
        initialAnnotationState={{
          status: 'ready',
          url: 'https://example.test/output',
          annotations: [{ id: 'a', label: 'A', cellIds: [] }],
        }}
        initialColorMode="gene-expression"
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    // With SNAP25 selected, removing the last class leaves the genes on.
    act(() => {
      api.handleRemoveAnnotation('a')
    })
    expect(snapshot.observationColorMode).toBe('gene-expression')

    act(() => {
      api.handleClearAnnotations()
    })
    expect(snapshot.observationColorMode).toBe('gene-expression')
  })

  it('goes back to the colour mode used before the classes when the last goes (ISS-148)', () => {
    let api!: ReturnType<typeof useAnnotationWorkflow>
    let snapshot!: Snapshot

    render(
      <Probe
        initialAnnotationState={{
          status: 'ready',
          url: 'https://example.test/output',
          annotations: [{ id: 'a', label: 'A', cellIds: [] }],
        }}
        initialColorMode="annotations"
        colorModeBeforeAnnotations="gene-expression"
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    act(() => {
      api.handleRemoveAnnotation('a')
    })
    expect(snapshot.observationColorMode).toBe('gene-expression')
  })

  it('saves ready ROI cells as an annotation', () => {
    const selection = {
      kind: 'box' as const,
      bbox: {
        minX: micrometers(1),
        minY: micrometers(2),
        maxX: micrometers(3),
        maxY: micrometers(4),
      },
    }
    const roiState: RoiState<StructuredLoadError> = {
      status: 'ready',
      url: 'https://example.test/output',
      bbox: selection.bbox,
      selection,
      cells: [
        {
          id: asCellId('aaaaaaaa-1'),
          position: { x: micrometers(1), y: micrometers(2) },
        },
      ],
      hitCellLimit: false,
    }

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
        roiState={roiState}
      />,
    )

    act(() => {
      api.handleSaveRoiAnnotation()
    })

    expect(snapshot.annotationState.status).toBe('ready')
    expect(
      snapshot.annotationState.status === 'ready'
        ? snapshot.annotationState.annotations[0]?.id
        : '',
    ).toBe('roi:1:marker-roi')
    expect(snapshot.observationColorMode).toBe('annotations')
    // The selection keeps its name (15.4-A).
    expect(snapshot.roiName).toBe('Marker ROI')
  })

  it('names a class saved from a selection cut at the cell limit for what it holds', () => {
    const selection = {
      kind: 'box' as const,
      bbox: {
        minX: micrometers(1),
        minY: micrometers(2),
        maxX: micrometers(3),
        maxY: micrometers(4),
      },
    }
    const roiState: RoiState<StructuredLoadError> = {
      status: 'ready',
      url: 'https://example.test/output',
      bbox: selection.bbox,
      selection,
      cells: Array.from({ length: 3 }, (_, index) => ({
        id: asCellId(`aaaaaaaa-${index + 1}`),
        position: { x: micrometers(index), y: micrometers(index) },
      })),
      hitCellLimit: true,
    }

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
        roiState={roiState}
      />,
    )

    act(() => {
      api.handleSaveRoiAnnotation()
    })

    expect(
      snapshot.annotationState.status === 'ready'
        ? snapshot.annotationState.annotations[0]?.label
        : '',
    ).toBe('Marker ROI (first 3 cells)')
  })

  it('shows an import notice only while that import’s labels are loaded', async () => {
    const selection = {
      kind: 'box' as const,
      bbox: {
        minX: micrometers(1),
        minY: micrometers(2),
        maxX: micrometers(3),
        maxY: micrometers(4),
      },
    }
    const roiState: RoiState<StructuredLoadError> = {
      status: 'ready',
      url: 'https://example.test/output',
      bbox: selection.bbox,
      selection,
      cells: [
        {
          id: asCellId('aaaaaaaa-1'),
          position: { x: micrometers(1), y: micrometers(1) },
        },
      ],
      hitCellLimit: false,
    }

    render(
      <Probe
        datasetCellIds={new Set(['aaaaaaaa-1'])}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
        roiState={roiState}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(
        new File(['cell_id,label\naaaaaaaa-1,Tumour\nother-1,Stroma'], 'labels.csv', {
          type: 'text/csv',
        }),
      )
    })
    expect(api.annotationImportNotice).toBe('1 of 2 imported cells are not on the map.')

    // The imported classes go; a class saved from a selection is not imported.
    const importedIds =
      snapshot.annotationState.status === 'ready'
        ? snapshot.annotationState.annotations.map((annotation) => annotation.id)
        : []
    act(() => {
      for (const id of importedIds) {
        api.handleRemoveAnnotation(id)
      }
    })
    act(() => {
      api.handleSaveRoiAnnotation()
    })

    expect(snapshot.annotationState.status).toBe('ready')
    expect(api.annotationImportNotice).toBeNull()
  })

  it('exports ready annotations as CSV', async () => {
    const downloads: string[] = []
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download)
      })
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    const revokeObjectUrl = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)

    render(
      <Probe
        initialAnnotationState={{
          status: 'ready',
          url: 'https://example.test/output',
          annotations: [
            {
              id: 'roi:1:marker-roi',
              label: 'Marker ROI',
              cellIds: [asCellId('aaaaaaaa-1')],
            },
          ],
        }}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    act(() => {
      api.handleExportAnnotations()
    })

    expect(createObjectUrl).toHaveBeenCalledWith(expect.any(Blob))
    const blob = createObjectUrl.mock.calls[0]?.[0]

    expect(click).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:test')
    expect(snapshot.debugMessages).toContain('Exported annotations: 1 labels')

    if (blob instanceof Blob) {
      await expect(blob.text()).resolves.toBe(
        'annotation_id,label,cell_id\nroi:1:marker-roi,Marker ROI,aaaaaaaa-1\n',
      )
    }
    // Named after the dataset (a11y-ui review ISS-096).
    expect(downloads).toEqual(['output-annotations.csv'])
  })

  it('fetches a GitHub file whose path has a space or accent at its raw address', async () => {
    const fetcher = vi.fn(async () => new Response('cell_id,label\naaaaaaaa-1,A'))
    vi.stubGlobal('fetch', fetcher)

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotationUrl(
        'https://github.com/o/r/blob/main/labels/my labels é.csv',
      )
    })

    expect(fetcher).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/o/r/main/labels/my%20labels%20%C3%A9.csv',
      expect.anything(),
    )
  })

  it('names a file it cannot read as labels, not the address', async () => {
    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(
        new File(['barcode,label\nx,A'], 'wrong.csv', { type: 'text/csv' }),
      )
    })

    expect(snapshot.annotationState).toEqual({ status: 'idle' })
    expect(api.annotationImportError).toMatchObject({
      code: 'unsupported',
      title: 'Annotation file not read',
      message:
        'CSV annotations need a cell_id, cellid or cell column; wrong.csv has "barcode", "label".',
    })
  })

  it('imports custom annotations from a URL', async () => {
    const cellId = asCellId('aaaaaaaa-1')
    const fetcher = vi.fn(async () => new Response(`cell_id,label\n${cellId},Remote ROI`))
    vi.stubGlobal('fetch', fetcher)

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      const imported = await api.handleImportAnnotationUrl(
        'https://github.com/cellgeni/example/blob/main/annotations/manual.csv?plain=1',
      )
      expect(imported).toBe(true)
    })

    expect(fetcher).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/cellgeni/example/main/annotations/manual.csv',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(snapshot.annotationState).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      annotations: [
        {
          id: 'custom:manual-csv:remote-roi',
          label: 'Remote ROI',
          cellIds: [cellId],
        },
      ],
    })
    expect(snapshot.annotationColors['custom:manual-csv:remote-roi']).toBe('#0072b2')
    expect(snapshot.observationColorMode).toBe('annotations')
    expect(snapshot.debugMessages).toContain('Imported URL annotations: 1 labels')
  })

  it('links an imported URL only while its labels are shown', async () => {
    const cellId = asCellId('aaaaaaaa-1')
    const url = 'https://example.test/labels/manual.csv'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) =>
        input === url
          ? new Response(`cell_id,label\n${cellId},Remote ROI`)
          : new Response('', { status: 404 }),
      ),
    )
    const loadAnnotations = vi.fn(async () => [
      { id: 'analysis:cluster-a:1', label: 'cluster-a: 1', cellIds: [cellId] },
    ])

    render(
      <Probe
        loadAnnotations={loadAnnotations}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )
    expect(api.linkedAnnotationUrl).toBeNull()

    // A URL that fails to import is never linked.
    await act(async () => {
      await api.handleImportAnnotationUrl('https://example.test/labels/missing.csv')
    })
    expect(api.linkedAnnotationUrl).toBeNull()

    await act(async () => {
      await api.handleImportAnnotationUrl(url)
    })
    expect(api.linkedAnnotationUrl).toBe(url)

    act(() => {
      api.handleClearAnnotations()
    })
    expect(api.linkedAnnotationUrl).toBeNull()

    // A set loaded after the import replaces its labels.
    await act(async () => {
      await api.handleImportAnnotationUrl(url)
    })
    expect(api.linkedAnnotationUrl).toBe(url)
    await act(async () => {
      await api.loadAnnotationGroup('cluster-a')
    })
    expect(snapshot.annotationState.status).toBe('ready')
    expect(api.linkedAnnotationUrl).toBeNull()
  })

  it('refuses an annotation URL over the size limit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('cell_id,label\n', {
            headers: { 'content-length': String(Math.round(250.5 * 1024 * 1024)) },
          }),
      ),
    )

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      const imported = await api.handleImportAnnotationUrl(
        'https://example.test/labels/all-cells.csv',
      )
      expect(imported).toBe(false)
    })

    expect(snapshot.annotationState).toEqual({ status: 'idle' })
    expect(api.annotationImportError).toEqual({
      source: 'Annotations',
      code: 'size-limit',
      title: 'Annotation file too large',
      message: 'all-cells.csv is 250.5 MiB, above the 100 MiB limit for annotation URLs.',
      action:
        'The file was not read. Use a file of 100 MiB or smaller, such as one with fewer columns, or split the labels into several files.',
    })
    expect(snapshot.debugMessages).toContain('Annotation URL import failed')
  })

  it('keeps a file import’s tracks when a URL import started earlier lands later', async () => {
    const cellId = asCellId('aaaaaaaa-1')
    let respond: (response: Response) => void = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve
          }),
      ),
    )

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    let urlImport: Promise<boolean> = Promise.resolve(false)
    act(() => {
      urlImport = api.handleImportAnnotationUrl('https://example.test/remote.csv')
    })
    await act(async () => {
      await api.handleImportAnnotations(
        new File([`cell_id,confidence\n${cellId},0.82`], 'scores.csv', {
          type: 'text/csv',
        }),
      )
    })
    await act(async () => {
      respond(new Response(`cell_id,depth\n${cellId},1.5`))
      await urlImport
    })

    expect(snapshot.cellMetadataTracks.map((track) => track.label)).toEqual([
      'confidence',
      'depth',
    ])
  })

  it('imports continuous CSV values as metadata tracks and activates metadata coloring', async () => {
    const cellId = asCellId('aaaaaaaa-1')
    const file = new File([`cell_id,confidence\n${cellId},0.82`], 'scores.csv', {
      type: 'text/csv',
    })

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(file)
    })

    expect(snapshot.annotationState).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      annotations: [],
    })
    expect(snapshot.cellMetadataTracks).toEqual([
      {
        id: 'metadata:scores-csv:confidence',
        label: 'confidence',
        values: [{ cellId, value: 0.82 }],
        cellCount: 1,
        min: 0.82,
        max: 0.82,
      },
    ])
    expect(snapshot.observationColorMode).toBe('metadata')
    expect(snapshot.debugMessages).toContain(
      'Imported annotations: 0 labels, 1 metadata tracks',
    )
  })

  it('says which table columns were left out for having too many classes', async () => {
    const rows = ['cell_id,barcode,cell_type']
    for (let index = 0; index < 600; index += 1) {
      rows.push(`aaaaaaaa-${index},BC${index},${index % 2 === 0 ? 'T' : 'B'}`)
    }

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(
        new File([rows.join('\n')], 'obs.csv', { type: 'text/csv' }),
      )
    })

    expect(snapshot.annotationState).toMatchObject({
      status: 'ready',
      annotations: [expect.anything(), expect.anything()],
    })
    expect(api.annotationImportNotice).toBe(
      'Left out barcode (600 classes): a column of more than 500 classes names cells rather than grouping them.',
    )
  })

  it('imports Visium barcodes and says how many cells are not on the map', async () => {
    const file = new File(
      [
        `cell_id,label
AAACAAGTATCTCCCA-1,Tumour
AAACACCAATAACTGC-1,Tumour
AAACAGAGCGACTCCT-1,Stroma`,
      ],
      'spots.csv',
      { type: 'text/csv' },
    )

    render(
      <Probe
        datasetCellIds={new Set(['AAACAAGTATCTCCCA-1', 'AAACACCAATAACTGC-1'])}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(file)
    })

    expect(
      snapshot.annotationState.status === 'ready'
        ? snapshot.annotationState.annotations.map((annotation) => annotation.cellIds)
        : [],
    ).toEqual([['AAACAAGTATCTCCCA-1', 'AAACACCAATAACTGC-1']])
    expect(api.annotationImportNotice).toBe('1 of 3 imported cells are not on the map.')

    act(() => {
      api.handleClearAnnotations()
    })

    expect(api.annotationImportNotice).toBeNull()
  })

  it('keeps only the cells on the map in imported tracks and their range', async () => {
    const file = new File(
      ['cell_id,score\nc1,1\nc2,2.5\nother-sample-1,1000\nother-sample-2,-50'],
      'scores.csv',
      { type: 'text/csv' },
    )

    render(
      <Probe
        datasetCellIds={new Set(['c1', 'c2'])}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(file)
    })

    expect(snapshot.cellMetadataTracks).toEqual([
      expect.objectContaining({
        label: 'score',
        cellCount: 2,
        min: 1,
        max: 2.5,
        values: [
          { cellId: 'c1', value: 1 },
          { cellId: 'c2', value: 2.5 },
        ],
      }),
    ])
    expect(api.annotationImportNotice).toBe('2 of 4 imported cells are not on the map.')
  })

  it('keeps the colour mode when asked to, as for a link', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('cell_id,label\naaaaaaaa-1,Tumour')),
    )

    render(
      <Probe
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )
    const before = snapshot.observationColorMode

    await act(async () => {
      await api.handleImportAnnotationUrl('https://example.test/labels.csv', {
        switchColorMode: false,
      })
    })

    expect(snapshot.annotationState).toMatchObject({ status: 'ready' })
    expect(snapshot.observationColorMode).toBe(before)
    expect(before).not.toBe('annotations')
  })

  it('fails an import when none of its cells are on the map', async () => {
    const file = new File([`cell_id,label\n0,T cell\n1,B cell`], 'instances.csv', {
      type: 'text/csv',
    })

    render(
      <Probe
        datasetCellIds={new Set(['aaaaaaaa-1'])}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(file)
    })

    expect(snapshot.annotationState).toEqual({ status: 'idle' })
    expect(api.annotationImportError).toEqual({
      source: 'Annotations',
      code: 'unknown',
      title: 'Imported cells not found',
      message: 'None of the 2 imported cells are on the map.',
      action: "Check that the file's cell IDs come from this dataset.",
    })
    expect(api.annotationImportNotice).toBeNull()
    expect(snapshot.debugMessages).toContain('Annotation import failed')
  })

  it('keeps the loaded labels when an import fails, and clears the error on the next', async () => {
    const cellId = asCellId('aaaaaaaa-1')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Not found', { status: 404 })),
    )

    render(
      <Probe
        datasetCellIds={new Set([cellId])}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotations(
        new File([`cell_id,label\n${cellId},Tumour`], 'saved.csv', { type: 'text/csv' }),
      )
    })
    const loaded = snapshot.annotationState
    expect(loaded).toMatchObject({ status: 'ready' })

    // A typo'd URL, then a file without a cell_id column.
    await act(async () => {
      await api.handleImportAnnotationUrl('https://example.test/labels/typo.csv')
    })
    expect(snapshot.annotationState).toBe(loaded)
    expect(api.annotationImportError?.message).toContain('HTTP 404')

    await act(async () => {
      await api.handleImportAnnotations(
        new File(['barcode,label\nx,A'], 'wrong.csv', { type: 'text/csv' }),
      )
    })
    expect(snapshot.annotationState).toBe(loaded)
    expect(api.annotationImportError?.message).toContain('cell_id')

    await act(async () => {
      await api.handleImportAnnotations(
        new File([`cell_id,label\n${cellId},Stroma`], 'more.csv', { type: 'text/csv' }),
      )
    })
    expect(api.annotationImportError).toBeNull()
    expect(snapshot.annotationState).toMatchObject({
      status: 'ready',
      annotations: expect.arrayContaining([
        expect.objectContaining({ label: 'Tumour' }),
        expect.objectContaining({ label: 'Stroma' }),
      ]),
    })
  })

  it('keeps both files’ labels when their names slug alike, and replaces a file imported again', async () => {
    const cellId = asCellId('aaaaaaaa-1')

    render(
      <Probe
        datasetCellIds={new Set([cellId])}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )
    const importFile = async (name: string, label: string) => {
      await act(async () => {
        await api.handleImportAnnotations(
          new File([`cell_id,label\n${cellId},${label}`], name, { type: 'text/csv' }),
        )
      })
    }
    const labels = () =>
      snapshot.annotationState.status === 'ready'
        ? snapshot.annotationState.annotations
            .map((annotation) => annotation.label)
            .sort()
        : []

    // Both slug to "my-labels-csv", and names in another script to "csv".
    await importFile('My Labels.csv', 'T cells')
    await importFile('my_labels.csv', 'B cells')
    await importFile('метки.csv', 'Stroma')
    await importFile('кластеры.csv', 'Tumour')
    expect(labels()).toEqual(['B cells', 'Stroma', 'T cells', 'Tumour'])

    // The first keeps the IDs it always had.
    expect(snapshot.annotationState).toMatchObject({
      annotations: expect.arrayContaining([
        expect.objectContaining({ id: 'custom:my-labels-csv:t-cells' }),
        expect.objectContaining({ id: 'custom:my-labels-csv-2:b-cells' }),
      ]),
    })

    // A file imported again replaces its own labels only.
    await importFile('my_labels.csv', 'NK cells')
    expect(labels()).toEqual(['NK cells', 'Stroma', 'T cells', 'Tumour'])
  })

  it('keeps the classes a link hides once its set loads, if the set has them', async () => {
    const annotations: readonly Annotation[] = [
      { id: 'a', label: 'Astrocytes', cellIds: [asCellId('aaaaaaaa-1')] },
      { id: 'b', label: 'Neurons', cellIds: [asCellId('bbbbbbbb-2')] },
    ]

    render(
      <Probe
        loadAnnotations={vi.fn(async () => annotations)}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    act(() => {
      void api.loadAnnotationGroup('cluster-a', { hiddenAnnotationIds: ['b', 'gone'] })
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(snapshot.annotationState.status).toBe('ready')
    expect(snapshot.hiddenAnnotationIds).toEqual(['b'])
  })

  it('hides the other classes of a set a link shows only some of', async () => {
    const annotations: readonly Annotation[] = [0, 1, 2, 3].map((index) => ({
      id: `analysis:leiden:${index}`,
      label: `leiden: ${index}`,
      cellIds: [asCellId(`aaaaaaaa-${index + 1}`)],
    }))

    render(
      <Probe
        loadAnnotations={vi.fn(async () => annotations)}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    act(() => {
      void api.loadAnnotationGroup('analysis:leiden', {
        shownAnnotationIds: ['analysis:leiden:2'],
      })
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(snapshot.hiddenAnnotationIds).toEqual([
      'analysis:leiden:0',
      'analysis:leiden:1',
      'analysis:leiden:3',
    ])
  })

  it('keeps the imported classes a link hides', async () => {
    const cellId = asCellId('aaaaaaaa-1')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(`cell_id,label\n${cellId},Remote ROI\n${cellId},Other`),
      ),
    )

    render(
      <Probe
        initialHiddenAnnotationIds={['analysis:0:1']}
        loadAnnotations={vi.fn(async () => [])}
        onReady={(nextApi, nextSnapshot) => {
          api = nextApi
          snapshot = nextSnapshot
        }}
      />,
    )

    await act(async () => {
      await api.handleImportAnnotationUrl('https://example.test/manual.csv', {
        hiddenAnnotationIds: ['custom:manual-csv:remote-roi', 'custom:manual-csv:gone'],
      })
    })

    expect(snapshot.hiddenAnnotationIds).toEqual([
      'analysis:0:1',
      'custom:manual-csv:remote-roi',
    ])
  })
})
