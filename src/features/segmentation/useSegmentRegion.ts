import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BBox } from '../../data/coords'
import { imagePixelFrame } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { SegmentationSource } from '../../datasets/segmentationSource'
import type { CellBoundaryDatum } from '../../rendering/deckLayers'
import {
  cellposePythonScript,
  cellposeSettingsJson,
} from '../../segmentation/cellposeScript'
import type {
  CellposeSegmenter,
  CellposeSegmenterFactory,
} from '../../segmentation/cellposeSegmenter'
import {
  CELLPOSE_HIGH_PERCENTILE,
  CELLPOSE_LOW_PERCENTILE,
  CELLPOSE_SAM_MODEL,
  type CellposeInputSpec,
  type CellposeMaskSettings,
  type CellposeNetworkSettings,
  type ChannelNormalisation,
  type InputMerge,
} from '../../segmentation/cellposeSettings'
import {
  levelRect,
  rectHeight,
  rectWidth,
  regionImageRect,
  type PixelRect,
  type RegionLevel,
} from '../../segmentation/regionGeometry'
import { regionLevels } from '../../segmentation/regionLevels'
import { inputChannels } from '../../segmentation/segmentationInputs'
import {
  formatSegmentSettings,
  parseSegmentSettings,
} from '../../segmentation/segmentSettings'
import {
  createSegmentationWorkerClient,
  type SegmentationWorkerClient,
} from '../../segmentation/segmentationWorkerClient'
import { npyUint32Bytes } from '../../numpy/npyFormat'
import { isAbortError } from '../../utils/abort'
import type { PreviewOutlines } from '../../workers/segmentationMessages'
import type { GeometricAnnotationFeature } from '../annotations/geometricAnnotationModel'
import { downloadBlob, type AppendDebugEvent } from '../app-shell/appRuntimeModel'
import { readErrorMessage } from '../errors/loadErrorModel'
import { morphologyImagePlane } from '../morphology/morphologyFrame'
import {
  comparisonError,
  referenceOutlinesFor,
  regionDataBox,
  RUN_OUTLINE_LABELS,
  type RunOutlineKind,
  type RunSegmentation,
  type SegmentComparison,
} from './segmentComparisonModel'
import { resolveSegmentSettings, segmentSettingsForLink } from './segmentLinkModel'
import {
  buildCellposeExport,
  defaultSegmentInputs,
  DEFAULT_PREVIEW_COLOR,
  missingNormalisation,
  previewBoundaryData,
  previewGeoJson,
  previewSummary,
  regionChannelsFor,
  regionShapeRings,
  regionSizeDecision,
  segmentChannelOptions,
  segmentRunErrorMessage,
  segmentLevelOptions,
  segmentRegionArea,
  segmentRegionOptions,
  sameMaskSettings,
  sameNetworkSettings,
  VIEW_REGION,
  type RegionSizeDecision,
  type SegmentChannelOption,
  type SegmentRun,
  type SegmentRunStage,
} from './segmentRegionModel'

// Segment Region (plan 45): Cellpose-SAM on a region of the open image, its
// cells drawn as a preview beside an imported segmentation or matched with a
// run's own cells (M3), its settings exported for the whole image.

export type SegmentRunStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'confirm-download' }
  | { readonly kind: 'confirm-size'; readonly width: number; readonly height: number }
  | {
      readonly kind: 'running'
      // What is being done, for the announcement ("Reading the region"); the
      // detail adds the counts, which change too often to announce
      // (a11y-ui review ISS-186).
      readonly step: string
      readonly detail: string
      readonly progress?: number
    }
  | { readonly kind: 'error'; readonly message: string }

export interface SegmentRegionResult {
  readonly cellCount: number
  readonly summary: string
  // The settings the network ran with differ from those now set.
  readonly stale: boolean
  // Masks are being computed for new thresholds.
  readonly updating: boolean
}

export interface SegmentRegionModel {
  readonly unsupported: string | null
  readonly channelOptions: readonly { readonly key: string; readonly label: string }[]
  readonly inputs: readonly CellposeInputSpec[]
  readonly onAddInputChannel: (input: number, key: string) => void
  readonly onRemoveInputChannel: (input: number, key: string) => void
  readonly onInputMergeChange: (input: number, merge: InputMerge) => void
  readonly onAddInput: () => void
  readonly regionOptions: readonly { readonly value: string; readonly label: string }[]
  readonly region: string
  readonly onRegionChange: (value: string) => void
  readonly levelOptions: readonly { readonly value: number; readonly label: string }[]
  readonly level: number
  readonly onLevelChange: (level: number) => void
  // The region at the level, or null when it misses the image.
  readonly regionSize: { readonly width: number; readonly height: number } | null
  readonly sizeDecision: RegionSizeDecision | null
  // Each picked channel's normalisation, once computed.
  readonly normalisation: readonly {
    readonly key: string
    readonly label: string
    readonly low: number
    readonly high: number
  }[]
  readonly onNormalisationChange: (
    key: string,
    bound: 'low' | 'high',
    value: number,
  ) => void
  readonly diameter: number | null
  readonly onDiameterChange: (diameter: number | null) => void
  readonly masks: CellposeMaskSettings
  readonly onMasksChange: (masks: Partial<CellposeMaskSettings>) => void
  readonly status: SegmentRunStatus
  readonly onRun: () => void
  readonly onConfirm: () => void
  readonly onCancel: () => void
  readonly result: SegmentRegionResult | null
  readonly previewShown: boolean
  readonly onPreviewShownChange: (shown: boolean) => void
  readonly previewColor: string
  readonly onPreviewColorChange: (color: string) => void
  readonly onClearPreview: () => void
  // Null where the image has no imported segmentation to replace (a run's
  // image, plan 45, D20).
  readonly onUseAsSegmentation: (() => void) | null
  readonly confirmingReplace: boolean
  readonly onConfirmReplace: () => void
  readonly onCancelReplace: () => void
  readonly modelKept: boolean | null
  readonly onRemoveModel: () => void
  // What the preview can be matched with (plan 45, D21); none on an image
  // source.
  readonly compareOptions: readonly {
    readonly value: RunOutlineKind
    readonly label: string
  }[]
  readonly compare: RunOutlineKind | null
  readonly onCompareChange: (kind: RunOutlineKind) => void
  // The match for the current preview; null without a preview or anything
  // to match it with.
  readonly comparison: SegmentComparison | null
  // The boundary limit, for a region holding more outlines.
  readonly compareLimit: number
  readonly onCopyScript: () => void
  readonly onDownloadScript: () => void
  readonly onDownloadSettings: () => void
  // The preview's label mask as a .npy file.
  readonly onDownloadMask: () => void
  // A word on the last export, a kept model, or a cache failure.
  readonly notice: string | null
  // What the link or manifest names that the image lacks, shown at the top of
  // the group by the inputs it names (a11y-ui review ISS-188).
  readonly linkNotice: string | null
}

export interface SegmentRegionController {
  // Null without an image with channels.
  readonly model: SegmentRegionModel | null
  readonly previewBoundaries: readonly CellBoundaryDatum[]
  // The group's settings for the link (`segment=`, plan 45, M2): the open
  // dataset's as they came until the user changes one, and empty at the
  // group's defaults. Null without an image or settings.
  readonly link: string | null
}

export interface UseSegmentRegionInput {
  // The open image of an image source, or of a Xenium or Atera run (plan 45,
  // D20); null otherwise.
  readonly image: MorphologyImage | null
  readonly enabledChannelIds: ReadonlySet<string>
  readonly shapes: readonly GeometricAnnotationFeature[]
  readonly viewport: BBox | null
  readonly hasImportedSegmentation: boolean
  // Makes the preview the image's imported segmentation; null where the
  // platform imports none.
  readonly onUseAsSegmentation: ((source: SegmentationSource) => void) | null
  // The run's own segmentation to match the preview with (D21); null on an
  // image source.
  readonly runSegmentation?: RunSegmentation | null
  readonly createSegmenter: CellposeSegmenterFactory
  // Why this browser cannot run the model, or null when it can.
  readonly unsupportedReason: () => string | null
  readonly appendDebugEvent: AppendDebugEvent
  readonly createWorkerClient?: () => SegmentationWorkerClient
  readonly copyText?: (text: string) => Promise<void>
  readonly downloadFile?: (fileName: string, file: Blob) => void
  // The open dataset's settings from its link, manifest or collection
  // (`segment=`, plan 45, M2): the group starts from them and the user's
  // changes go over them. Null when there are none.
  readonly linkSettings?: string | null
}

const NO_BOUNDARIES: readonly CellBoundaryDatum[] = []
// Shared, so that resetting a group already reset renders nothing.
const IDLE: SegmentRunStatus = { kind: 'idle' }
const NO_NORMALISATION: Readonly<Record<string, ChannelNormalisation>> = {}
const NO_CHANGES: Partial<CellposeMaskSettings> = {}
const NO_KINDS: readonly RunOutlineKind[] = []
const READING: SegmentComparison = { kind: 'reading' }
// Thresholds settle before the masks are computed again.
const MASK_DEBOUNCE_MS = 250

interface PreviewResult {
  readonly run: SegmentRun
  // Counts the runs, naming the run's outlines in the worker (D21).
  readonly serial: number
  readonly outlines: PreviewOutlines
  readonly masks: CellposeMaskSettings
}

// The match of a run's preview with outlines read for it, under the key
// `${serial}:${kind}`.
interface KeyedComparison {
  readonly key: string
  readonly comparison: Exclude<SegmentComparison, { kind: 'reading' }>
}

function copyToClipboard(text: string): Promise<void> {
  return navigator.clipboard.writeText(text)
}

export function useSegmentRegion({
  image,
  enabledChannelIds,
  shapes,
  viewport,
  hasImportedSegmentation,
  onUseAsSegmentation,
  runSegmentation = null,
  createSegmenter,
  unsupportedReason,
  appendDebugEvent,
  createWorkerClient = createSegmentationWorkerClient,
  copyText = copyToClipboard,
  downloadFile = downloadBlob,
  linkSettings = null,
}: UseSegmentRegionInput): SegmentRegionController {
  const channelOptions = useMemo(
    () => (image === null ? [] : segmentChannelOptions(image.channelLoaders)),
    [image],
  )
  const firstLoader = channelOptions[0]?.channel.loader ?? null
  // An image whose levels cannot be read is said so in the group, not run.
  const { levels, levelsError } = useMemo(() => {
    if (firstLoader === null) return { levels: [], levelsError: null }

    try {
      return { levels: regionLevels(firstLoader), levelsError: null }
    } catch (cause) {
      return {
        levels: [],
        levelsError: `This image's levels cannot be read for Cellpose-SAM: ${readErrorMessage(cause)}`,
      }
    }
  }, [firstLoader])
  // What the link, manifest or collection sets, for this image. Nothing is
  // downloaded or run for them.
  const linked = useMemo(
    () =>
      resolveSegmentSettings(
        parseSegmentSettings(linkSettings ?? ''),
        channelOptions,
        Math.max(levels.length, 1),
      ),
    [channelOptions, levels.length, linkSettings],
  )
  // The user's changes; null (undefined for the diameter, which can be
  // cleared) where the group keeps the linked or starting value.
  const [chosenInputs, setChosenInputs] = useState<readonly CellposeInputSpec[] | null>(
    null,
  )
  const explicitInputs = chosenInputs ?? linked.inputs
  const linkNotice =
    linked.missing.length > 0
      ? `The link or manifest names what this image does not have: ${linked.missing.join(', ')}.`
      : null
  const inputs = useMemo(
    () => explicitInputs ?? defaultSegmentInputs(channelOptions, enabledChannelIds),
    [channelOptions, explicitInputs, enabledChannelIds],
  )
  const [chosenRegion, setChosenRegion] = useState<string | null>(null)
  const newestShape = shapes[0]?.id ?? null
  const region =
    chosenRegion !== null &&
    (chosenRegion === VIEW_REGION || shapes.some((s) => s.id === chosenRegion))
      ? chosenRegion
      : (newestShape ?? VIEW_REGION)
  const [chosenLevel, setChosenLevel] = useState<number | null>(null)
  const level = chosenLevel ?? linked.level
  const [chosenDiameter, setChosenDiameter] = useState<number | null | undefined>(
    undefined,
  )
  const diameter = chosenDiameter === undefined ? linked.diameter : chosenDiameter
  // Computed by a run or edited, over the linked values.
  const [chosenNormalisation, setChosenNormalisation] =
    useState<Readonly<Record<string, ChannelNormalisation>>>(NO_NORMALISATION)
  const normalisation = useMemo(
    () =>
      chosenNormalisation === NO_NORMALISATION
        ? linked.normalisation
        : { ...linked.normalisation, ...chosenNormalisation },
    [chosenNormalisation, linked.normalisation],
  )
  const [maskChanges, setMaskChanges] =
    useState<Partial<CellposeMaskSettings>>(NO_CHANGES)
  const masks = useMemo(
    () =>
      maskChanges === NO_CHANGES ? linked.masks : { ...linked.masks, ...maskChanges },
    [linked.masks, maskChanges],
  )
  const [status, setStatus] = useState<SegmentRunStatus>(IDLE)
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [updating, setUpdating] = useState(false)
  const [previewShown, setPreviewShown] = useState(true)
  const [previewColor, setPreviewColor] = useState(DEFAULT_PREVIEW_COLOR)
  const [modelKept, setModelKept] = useState<boolean | null>(null)
  // WebGPU without an adapter, found before the download is offered.
  const [adapterProblem, setAdapterProblem] = useState<string | null>(null)
  const [downloadConfirmed, setDownloadConfirmed] = useState(false)
  const [sizeConfirmed, setSizeConfirmed] = useState<string | null>(null)
  const [confirmingReplace, setConfirmingReplace] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [chosenCompare, setChosenCompare] = useState<RunOutlineKind | null>(null)
  const compareKinds = runSegmentation?.kinds ?? NO_KINDS
  const compare =
    chosenCompare !== null && compareKinds.includes(chosenCompare)
      ? chosenCompare
      : (compareKinds[0] ?? null)
  const [keyedComparison, setKeyedComparison] = useState<KeyedComparison | null>(null)
  const runSerialRef = useRef(0)
  const runAbortRef = useRef<AbortController | null>(null)
  const workerRef = useRef<SegmentationWorkerClient | null>(null)
  const segmenterRef = useRef<CellposeSegmenter | null>(null)
  const maskRequestRef = useRef(0)

  const segmenter = useCallback((): CellposeSegmenter => {
    segmenterRef.current ??= createSegmenter()
    return segmenterRef.current
  }, [createSegmenter])
  const worker = useCallback((): SegmentationWorkerClient => {
    workerRef.current ??= createWorkerClient()
    return workerRef.current
  }, [createWorkerClient])

  // Another image drops the preview and the settings.
  const reset = useCallback(() => {
    runAbortRef.current?.abort()
    runAbortRef.current = null
    workerRef.current?.terminate()
    workerRef.current = null
    segmenterRef.current?.dispose()
    segmenterRef.current = null
    maskRequestRef.current += 1
    setChosenInputs(null)
    setChosenRegion(null)
    setChosenLevel(null)
    setChosenDiameter(undefined)
    setChosenNormalisation(NO_NORMALISATION)
    setMaskChanges(NO_CHANGES)
    setStatus(IDLE)
    setResult(null)
    setUpdating(false)
    setConfirmingReplace(false)
    setSizeConfirmed(null)
    setNotice(null)
    setChosenCompare(null)
    setKeyedComparison(null)
  }, [])
  const imageUrl = image?.url ?? null
  useEffect(() => reset, [reset, imageUrl])

  const unsupported = useMemo(
    () =>
      image === null ? null : (levelsError ?? unsupportedReason() ?? adapterProblem),
    [adapterProblem, image, levelsError, unsupportedReason],
  )

  // Whether the model is kept and WebGPU has an adapter, once there is an
  // image to segment.
  useEffect(() => {
    if (image === null || unsupported !== null) return

    let current = true
    segmenter()
      .adapterProblem()
      .then(
        (problem) => {
          if (current && problem !== null) setAdapterProblem(problem)
        },
        (cause: unknown) => {
          if (current) setAdapterProblem(readErrorMessage(cause))
        },
      )
    segmenter()
      .isModelKept()
      .then(
        (kept) => {
          if (current) setModelKept(kept)
        },
        (cause: unknown) => {
          if (current)
            setNotice(
              `Could not tell whether the model is kept: ${readErrorMessage(cause)}`,
            )
        },
      )

    return () => {
      current = false
    }
  }, [image, segmenter, unsupported])

  const levelInfo: RegionLevel | undefined = levels[level] ?? levels[0]
  const area = useMemo(
    () => segmentRegionArea(region, shapes, viewport),
    [region, shapes, viewport],
  )
  const frame = useMemo(
    () =>
      firstLoader === null || levels.length === 0 ? null : imagePixelFrame(firstLoader),
    [firstLoader, levels],
  )
  const rect: PixelRect | null = useMemo(() => {
    if (
      area === null ||
      frame === null ||
      firstLoader === null ||
      levelInfo === undefined
    ) {
      return null
    }

    const imageRect = regionImageRect(
      frame,
      area.points,
      firstLoader.imageWidth,
      firstLoader.imageHeight,
    )
    return imageRect === null ? null : levelRect(imageRect, levelInfo)
  }, [area, firstLoader, frame, levelInfo])
  const sizeDecision = rect === null ? null : regionSizeDecision(rect)
  const rectKey =
    rect === null ? null : `${level}:${rect.x0},${rect.y0},${rect.x1},${rect.y1}`
  const plane = useMemo(
    () => (image === null ? {} : morphologyImagePlane(image)),
    [image],
  )
  const pickedKeys = useMemo(() => inputChannels(inputs), [inputs])
  const network: CellposeNetworkSettings = useMemo(
    () => ({
      inputs,
      normalisation: Object.fromEntries(
        pickedKeys.flatMap((key) => {
          const values = normalisation[key]
          return values === undefined ? [] : [[key, values]]
        }),
      ),
      diameter,
    }),
    [diameter, inputs, normalisation, pickedKeys],
  )

  const runMasks = useCallback(
    (run: SegmentRun, settings: CellposeMaskSettings, client: SegmentationWorkerClient) =>
      client.masks(settings, run.shapes),
    [],
  )

  const startRun = useCallback(() => {
    if (
      image === null ||
      rect === null ||
      area === null ||
      levelInfo === undefined ||
      frame === null ||
      pickedKeys.length === 0
    ) {
      return
    }

    runAbortRef.current?.abort()
    const controller = new AbortController()
    runAbortRef.current = controller
    const signal = controller.signal
    const width = rectWidth(rect)
    const height = rectHeight(rect)
    const runRect = rect
    const runLevel = levelInfo
    const runRegion = region
    const runShapes = regionShapeRings(area, frame, rect, levelInfo)
    const runPlane = plane
    const settings = masks
    const client = worker()
    const model = segmenter()
    const stillCurrent = () => runAbortRef.current === controller
    runSerialRef.current += 1
    const serial = runSerialRef.current
    // Where the run is, and whether it downloads the model, for what a
    // failure says (a11y-ui review ISS-189).
    let stage: SegmentRunStage = 'image'
    const downloading = modelKept !== true

    const run = async () => {
      let currentNormalisation = network.normalisation
      const missing = missingNormalisation(pickedKeys, currentNormalisation)

      if (missing.length > 0) {
        setStatus({
          kind: 'running',
          step: 'Reading the whole image for normalisation',
          detail: 'Reading the whole image for normalisation',
        })
        const { readLevelSamples } = await import('../../segmentation/regionPixels')
        const samples = await readLevelSamples(
          regionChannelsFor(channelOptions, missing),
          levels,
          {
            signal,
          },
        )
        const computed = await client.normalise(
          samples,
          CELLPOSE_LOW_PERCENTILE,
          CELLPOSE_HIGH_PERCENTILE,
        )
        const found: Record<string, ChannelNormalisation> = {}

        for (const key of missing) {
          const values = computed[key]

          if (values === null || values === undefined) {
            throw new Error(
              `No pixels to normalise ${channelLabel(channelOptions, key)} by.`,
            )
          }

          found[key] = values
        }

        currentNormalisation = { ...currentNormalisation, ...found }

        if (!stillCurrent()) return
        setChosenNormalisation((current) => ({ ...current, ...found }))
      }

      setStatus({
        kind: 'running',
        step: 'Reading the region',
        detail: 'Reading the region',
        progress: 0,
      })
      const { readRegionPixels } = await import('../../segmentation/regionPixels')
      const pixels = await readRegionPixels(
        regionChannelsFor(channelOptions, pickedKeys),
        runLevel,
        runRect,
        {
          signal,
          onProgress: (done, total) => {
            if (stillCurrent()) {
              setStatus({
                kind: 'running',
                step: 'Reading the region',
                detail: 'Reading the region',
                progress: done / total,
              })
            }
          },
        },
      )
      const input = await client.buildInputs(
        pixels,
        inputs,
        currentNormalisation,
        width * height,
      )
      const runNetwork: CellposeNetworkSettings = {
        inputs,
        normalisation: currentNormalisation,
        diameter,
      }
      setStatus({
        kind: 'running',
        step: `Loading ${CELLPOSE_SAM_MODEL.name}`,
        detail: `Loading ${CELLPOSE_SAM_MODEL.name}`,
      })
      stage = 'model'
      const flows = await model.predictFlows(input, width, height, {
        diameter,
        signal,
        onDownload: (loaded, total) => {
          if (stillCurrent()) {
            setStatus({
              kind: 'running',
              step: `Downloading ${CELLPOSE_SAM_MODEL.name}`,
              detail: `Downloading ${CELLPOSE_SAM_MODEL.name}: ${formatMegabytes(loaded)} of ${formatMegabytes(total ?? CELLPOSE_SAM_MODEL.bytes)}`,
              progress: loaded / (total ?? CELLPOSE_SAM_MODEL.bytes),
            })
          }
        },
        onTile: (done, total) => {
          if (stillCurrent()) {
            setStatus({
              kind: 'running',
              step: `Running ${CELLPOSE_SAM_MODEL.name}`,
              detail: `Running ${CELLPOSE_SAM_MODEL.name}: tile ${done.toLocaleString()} of ${total.toLocaleString()}`,
              progress: done / total,
            })
          }
        },
        onCacheError: (message) => {
          setNotice(
            `The model could not be kept in this browser, so it downloads again next time: ${message}`,
          )
        },
      })

      if (!stillCurrent()) return
      stage = 'masks'
      setModelKept(true)
      setStatus({ kind: 'running', step: 'Computing masks', detail: 'Computing masks' })
      await client.keepFlows(flows.flows, flows.width, flows.height, flows.niter)
      const segmentRun: SegmentRun = {
        network: runNetwork,
        level: runLevel,
        rect: runRect,
        plane: runPlane,
        regionChoice: runRegion,
        shapes: runShapes,
        tiles: flows.tiles,
        networkMs: flows.totalMs,
      }
      const outlines = await runMasks(segmentRun, settings, client)

      if (!stillCurrent()) return
      runAbortRef.current = null
      setResult({ run: segmentRun, serial, outlines, masks: settings })
      setStatus(IDLE)
      setPreviewShown(true)
      appendDebugEvent(`Segment Region: ${previewSummary(outlines, segmentRun)}`, {
        coalesceKey: 'segment-region',
      })
    }

    run().catch((cause: unknown) => {
      if (!stillCurrent() || isAbortError(cause)) return

      runAbortRef.current = null
      const message = segmentRunErrorMessage(stage, cause, downloading)
      setStatus({ kind: 'error', message })
      appendDebugEvent(`Segment Region failed: ${message}`, {
        coalesceKey: 'segment-region',
      })
    })
  }, [
    appendDebugEvent,
    area,
    channelOptions,
    diameter,
    frame,
    image,
    inputs,
    levelInfo,
    levels,
    masks,
    modelKept,
    network,
    pickedKeys,
    plane,
    rect,
    region,
    runMasks,
    segmenter,
    worker,
  ])

  const onRun = useCallback(() => {
    if (
      rect === null ||
      sizeDecision === 'refuse' ||
      unsupported !== null ||
      pickedKeys.length === 0
    ) {
      return
    }

    if (sizeDecision === 'ask' && sizeConfirmed !== rectKey) {
      setStatus({
        kind: 'confirm-size',
        width: rectWidth(rect),
        height: rectHeight(rect),
      })
      return
    }

    if (modelKept !== true && !downloadConfirmed) {
      setStatus({ kind: 'confirm-download' })
      return
    }

    startRun()
  }, [
    downloadConfirmed,
    modelKept,
    pickedKeys.length,
    rect,
    rectKey,
    sizeConfirmed,
    sizeDecision,
    startRun,
    unsupported,
  ])

  const onConfirm = useCallback(() => {
    if (unsupported !== null) {
      setStatus(IDLE)
      return
    }

    if (status.kind === 'confirm-size') {
      setSizeConfirmed(rectKey)

      if (modelKept !== true && !downloadConfirmed) {
        setStatus({ kind: 'confirm-download' })
        return
      }
    } else if (status.kind === 'confirm-download') {
      setDownloadConfirmed(true)
    }

    startRun()
  }, [downloadConfirmed, modelKept, rectKey, startRun, status.kind, unsupported])

  const onCancel = useCallback(() => {
    runAbortRef.current?.abort()
    runAbortRef.current = null
    setStatus(IDLE)
  }, [])

  // New thresholds recompute the masks from the kept flows (plan 45, D11).
  useEffect(() => {
    if (result === null || sameMaskSettings(result.masks, masks)) return

    const request = maskRequestRef.current + 1
    maskRequestRef.current = request
    const client = workerRef.current

    if (client === null) return

    const timer = setTimeout(() => {
      setUpdating(true)
      runMasks(result.run, masks, client).then(
        (outlines) => {
          if (maskRequestRef.current !== request) return
          setUpdating(false)
          setResult({ run: result.run, serial: result.serial, outlines, masks })

          if (outlines.agreement !== undefined) {
            setKeyedComparison({
              key: outlines.agreement.key,
              comparison: { kind: 'ready', agreement: outlines.agreement.agreement },
            })
          }
        },
        (cause: unknown) => {
          if (maskRequestRef.current !== request || isAbortError(cause)) return
          setUpdating(false)
          setStatus({ kind: 'error', message: readErrorMessage(cause) })
        },
      )
    }, MASK_DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [masks, result, runMasks])

  // The run's outlines in the run's region, read once for each run and
  // `Compare with`; the worker matches every mask with them (D21).
  const resultRun = result?.run ?? null
  const resultSerial = result?.serial ?? null
  const comparisonKey =
    resultSerial === null || compare === null ? null : `${resultSerial}:${compare}`
  useEffect(() => {
    const client = workerRef.current

    if (
      resultRun === null ||
      comparisonKey === null ||
      compare === null ||
      runSegmentation === null ||
      frame === null ||
      client === null
    ) {
      return
    }

    const controller = new AbortController()
    const key = comparisonKey
    const settle = (comparison: KeyedComparison['comparison']) => {
      if (!controller.signal.aborted) setKeyedComparison({ key, comparison })
    }

    runSegmentation
      .load(
        compare,
        regionDataBox(resultRun.rect, resultRun.level, frame),
        controller.signal,
      )
      .then(async (batch) => {
        if (controller.signal.aborted) return

        if (batch.overLimit !== undefined) {
          settle({
            kind: 'over-limit',
            ...(batch.overLimit.count === undefined
              ? {}
              : { count: batch.overLimit.count }),
          })
          return
        }

        const keyed = await client.reference(
          key,
          referenceOutlinesFor(batch.elements, resultRun.rect, resultRun.level, frame),
          resultRun.shapes,
        )

        if (keyed !== null) settle({ kind: 'ready', agreement: keyed.agreement })
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || isAbortError(cause)) return
        settle({ kind: 'error', ...comparisonError(compare, cause) })
      })

    return () => {
      controller.abort()
    }
  }, [compare, comparisonKey, frame, resultRun, runSegmentation])
  const comparison: SegmentComparison | null =
    comparisonKey === null
      ? null
      : keyedComparison?.key === comparisonKey
        ? keyedComparison.comparison
        : READING

  const previewBoundaries = useMemo(
    () =>
      result === null || !previewShown || frame === null
        ? NO_BOUNDARIES
        : previewBoundaryData(
            result.outlines,
            result.run.rect,
            result.run.level,
            frame,
            previewColor,
          ),
    [frame, previewColor, previewShown, result],
  )

  const clearPreview = useCallback(() => {
    maskRequestRef.current += 1
    setResult(null)
    setUpdating(false)
    setConfirmingReplace(false)
  }, [])

  const applyPreviewAsSegmentation = useCallback(() => {
    if (result === null || onUseAsSegmentation === null) return

    const text = previewGeoJson(result.outlines, result.run.rect, result.run.level)
    const name = 'cellpose-sam-preview.geojson'
    onUseAsSegmentation({
      url: name,
      file: new Blob([text], { type: 'application/geo+json' }),
      format: 'geojson',
      coordinates: 'pixels',
    })
    setConfirmingReplace(false)
    clearPreview()
    appendDebugEvent(
      `Segment Region: preview used as the segmentation (${result.outlines.count.toLocaleString()} outlines)`,
      {
        coalesceKey: 'segment-region',
      },
    )
  }, [appendDebugEvent, clearPreview, onUseAsSegmentation, result])

  const exportFor = useCallback(() => {
    if (result === null || image === null) return null
    return buildCellposeExport(image.url, result.run, channelOptions, result.masks)
  }, [channelOptions, image, result])

  const onCopyScript = useCallback(() => {
    const settings = exportFor()

    if (settings === null) return

    copyText(cellposePythonScript(settings)).then(
      () => {
        setNotice('Script copied.')
      },
      (cause: unknown) => {
        setNotice(`The script could not be copied: ${readErrorMessage(cause)}`)
      },
    )
  }, [copyText, exportFor])

  const onDownloadScript = useCallback(() => {
    const settings = exportFor()

    if (settings === null) return
    downloadFile(
      'segment_cellpose.py',
      new Blob([cellposePythonScript(settings)], { type: 'text/x-python;charset=utf-8' }),
    )
  }, [downloadFile, exportFor])

  const onDownloadSettings = useCallback(() => {
    const settings = exportFor()

    if (settings === null) return
    downloadFile(
      'cellpose_settings.json',
      new Blob([cellposeSettingsJson(settings)], { type: 'application/json' }),
    )
  }, [downloadFile, exportFor])

  const onDownloadMask = useCallback(() => {
    const client = workerRef.current

    if (result === null || client === null) return

    client.labelMask().then(
      ({ mask, width, height }) => {
        downloadFile(
          'cellpose_masks.npy',
          new Blob([npyUint32Bytes(mask, height, width)], {
            type: 'application/octet-stream',
          }),
        )
      },
      (cause: unknown) => {
        setNotice(`The mask could not be saved: ${readErrorMessage(cause)}`)
      },
    )
  }, [downloadFile, result])

  const onRemoveModel = useCallback(() => {
    segmenter()
      .removeModel()
      .then(
        () => {
          setModelKept(false)
          setDownloadConfirmed(false)
          setNotice(`${CELLPOSE_SAM_MODEL.name} removed from this browser.`)
        },
        (cause: unknown) => {
          setNotice(
            `${CELLPOSE_SAM_MODEL.name} could not be removed: ${readErrorMessage(cause)}`,
          )
        },
      )
  }, [segmenter])

  const editInputs = useCallback(
    (edit: (inputs: CellposeInputSpec[]) => CellposeInputSpec[]) => {
      setChosenInputs(edit([...inputs]).filter((input) => input.channels.length > 0))
    },
    [inputs],
  )

  const model: SegmentRegionModel | null = useMemo(() => {
    if (image === null || channelOptions.length === 0) return null

    return {
      unsupported,
      channelOptions: channelOptions.map(({ key, label }) => ({ key, label })),
      inputs,
      onAddInputChannel: (index, key) => {
        editInputs((current) =>
          current.map((input, at) =>
            at === index && !input.channels.includes(key)
              ? { ...input, channels: [...input.channels, key] }
              : input,
          ),
        )
      },
      onRemoveInputChannel: (index, key) => {
        editInputs((current) =>
          current.map((input, at) =>
            at === index
              ? {
                  ...input,
                  channels: input.channels.filter((channel) => channel !== key),
                }
              : input,
          ),
        )
      },
      onInputMergeChange: (index, merge) => {
        editInputs((current) =>
          current.map((input, at) => (at === index ? { ...input, merge } : input)),
        )
      },
      onAddInput: () => {
        const unused =
          channelOptions.find((option) => !pickedKeys.includes(option.key)) ??
          channelOptions[0]

        if (unused !== undefined) {
          editInputs((current) => [...current, { channels: [unused.key], merge: 'max' }])
        }
      },
      regionOptions: segmentRegionOptions(shapes),
      region,
      onRegionChange: setChosenRegion,
      levelOptions: segmentLevelOptions(levels),
      level: levelInfo?.level ?? 0,
      onLevelChange: setChosenLevel,
      regionSize:
        rect === null ? null : { width: rectWidth(rect), height: rectHeight(rect) },
      sizeDecision,
      normalisation: pickedKeys.flatMap((key) => {
        const values = normalisation[key]
        return values === undefined
          ? []
          : [{ key, label: channelLabel(channelOptions, key), ...values }]
      }),
      onNormalisationChange: (key, bound, value) => {
        const values = normalisation[key]

        if (values !== undefined) {
          setChosenNormalisation((current) => ({
            ...current,
            [key]: { ...(current[key] ?? values), [bound]: value },
          }))
        }
      },
      diameter,
      onDiameterChange: setChosenDiameter,
      masks,
      onMasksChange: (changes) => {
        setMaskChanges((current) => ({ ...current, ...changes }))
      },
      status,
      onRun,
      onConfirm,
      onCancel,
      result:
        result === null
          ? null
          : {
              cellCount: result.outlines.count,
              summary: previewSummary(result.outlines, result.run),
              stale:
                !sameNetworkSettings(result.run.network, network) ||
                result.run.level.level !== (levelInfo?.level ?? 0) ||
                result.run.regionChoice !== region ||
                rectKey !==
                  `${result.run.level.level}:${result.run.rect.x0},${result.run.rect.y0},${result.run.rect.x1},${result.run.rect.y1}`,
              updating,
            },
      previewShown,
      onPreviewShownChange: setPreviewShown,
      previewColor,
      onPreviewColorChange: setPreviewColor,
      onClearPreview: clearPreview,
      onUseAsSegmentation:
        onUseAsSegmentation === null
          ? null
          : () => {
              if (hasImportedSegmentation) {
                setConfirmingReplace(true)
              } else {
                applyPreviewAsSegmentation()
              }
            },
      confirmingReplace,
      onConfirmReplace: applyPreviewAsSegmentation,
      onCancelReplace: () => {
        setConfirmingReplace(false)
      },
      modelKept,
      onRemoveModel,
      compareOptions: compareKinds.map((kind) => ({
        value: kind,
        label: RUN_OUTLINE_LABELS[kind],
      })),
      compare,
      onCompareChange: setChosenCompare,
      comparison,
      compareLimit: runSegmentation?.limit ?? 0,
      onCopyScript,
      onDownloadScript,
      onDownloadSettings,
      onDownloadMask,
      notice,
      linkNotice,
    }
  }, [
    channelOptions,
    clearPreview,
    compare,
    compareKinds,
    comparison,
    confirmingReplace,
    diameter,
    editInputs,
    hasImportedSegmentation,
    image,
    inputs,
    levelInfo,
    levels,
    linkNotice,
    masks,
    modelKept,
    network,
    normalisation,
    notice,
    onCancel,
    onConfirm,
    onUseAsSegmentation,
    onCopyScript,
    onDownloadScript,
    onDownloadMask,
    onDownloadSettings,
    onRemoveModel,
    onRun,
    pickedKeys,
    previewColor,
    previewShown,
    rect,
    rectKey,
    region,
    result,
    runSegmentation,
    shapes,
    sizeDecision,
    status,
    unsupported,
    updating,
    applyPreviewAsSegmentation,
  ])

  // The link writes the linked settings as they came while nothing is
  // changed, so a manifest's stay out of it; otherwise the group's.
  const changed =
    chosenInputs !== null ||
    chosenLevel !== null ||
    chosenDiameter !== undefined ||
    chosenNormalisation !== NO_NORMALISATION ||
    maskChanges !== NO_CHANGES
  const link = useMemo(() => {
    if (image === null || channelOptions.length === 0) return linkSettings
    if (!changed) return linkSettings ?? ''

    return formatSegmentSettings(
      segmentSettingsForLink(
        {
          chosenInputs: explicitInputs,
          level: levelInfo?.level ?? 0,
          diameter,
          normalisation: network.normalisation,
          masks,
        },
        channelOptions,
      ),
    )
  }, [
    changed,
    channelOptions,
    diameter,
    explicitInputs,
    image,
    levelInfo,
    linkSettings,
    masks,
    network,
  ])

  return { model, previewBoundaries, link }
}

function channelLabel(options: readonly SegmentChannelOption[], key: string): string {
  return options.find((option) => option.key === key)?.label ?? key
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6).toLocaleString()} MB`
}
