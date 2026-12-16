import type { BBox, DataPoint, ImagePixelFrame } from '../../data/coords'
import type { ImagePyramidChannelInfo, ImagePyramidPlane } from '../../data/imagePyramid'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { SpatialElement } from '../../datasets/spatialDataset'
import {
  boundaryElementsToLayerData,
  type CellBoundaryDatum,
} from '../../rendering/deckLayers'
import type {
  CellposeExport,
  ScriptImageReader,
  SegmentExportImage,
} from '../../segmentation/cellposeScript'
import {
  CELLPOSE_INPUT_COUNT,
  DEFAULT_CELLPOSE_MASK_SETTINGS,
  REGION_ASK_PIXELS,
  REGION_MAX_PIXELS,
  type CellposeMaskSettings,
  type ChannelNormalisation,
} from '../../segmentation/cellposeSettings'
import {
  dataRingToImagePixels,
  imageRingToData,
  rectHeight,
  rectWidth,
  ringToImagePixels,
  type PixelRect,
  type RegionLevel,
} from '../../segmentation/regionGeometry'
import type { RegionChannel } from '../../segmentation/regionPixels'
import {
  SEGMENT_MODELS,
  type SegmentMaskSettings,
  type SegmentModelId,
} from '../../segmentation/segmentModels'
import type { StardistExport } from '../../segmentation/stardistScript'
import {
  DEFAULT_STARDIST_MASK_SETTINGS,
  type StardistMaskSettings,
} from '../../segmentation/stardistSettings'
import type { PreviewOutlines } from '../../workers/segmentationMessages'
import type { GeometricAnnotationFeature } from '../annotations/geometricAnnotationModel'
import { isNetworkFailure, readErrorMessage } from '../errors/loadErrorModel'
import { formatMicrometersPerPixel } from '../query/cellQueryModel'
import type { SegmentRunStatus } from './useSegmentRegion'
import type {
  SegmentInputSpec,
  SegmentNetworkSettings,
} from '../../segmentation/segmentModels'

// Segment Region (plan 45; plan 46): what the group offers and shows, apart
// from its state, so it can be tested.

// The preview's layer, as hovering an outline names it (plan 45, D12).
export function previewLabel(model: SegmentModelId): string {
  return `${SEGMENT_MODELS[model].name} preview`
}

export const SEGMENT_MODEL_OPTIONS: readonly {
  readonly value: SegmentModelId
  readonly label: string
}[] = Object.values(SEGMENT_MODELS).map((info) => ({ value: info.id, label: info.label }))
// Cyan: seen on H&E (pink was eosin's colour) and on fluorescence, and apart
// from the imported segmentation's green for red-green colour blindness
// (plan 45, D19).
export const DEFAULT_PREVIEW_COLOR = '#22d3ee'
export const VIEW_REGION = 'view'

// A channel Cellpose can take, or one sample of an RGB channel.
export interface SegmentChannelOption {
  readonly key: string
  readonly label: string
  readonly channel: MorphologyImageChannel
  // 0 red, 1 green, 2 blue for an RGB channel; 0 otherwise.
  readonly sample: number
  readonly rgb: boolean
}

const RGB_NAMES = ['red', 'green', 'blue'] as const

function isRgb(info: ImagePyramidChannelInfo): boolean {
  return (info.samplesPerPixel ?? 1) >= 3
}

export function segmentChannelOptions(
  channels: readonly MorphologyImageChannel[],
): readonly SegmentChannelOption[] {
  return channels.flatMap((channel): SegmentChannelOption[] =>
    isRgb(channel.info)
      ? RGB_NAMES.map((name, sample) => ({
          key: `${channel.info.id}:${sample.toString()}`,
          label: `${channel.info.name} ${name}`,
          channel,
          sample,
          rgb: true,
        }))
      : [
          {
            key: channel.info.id,
            label: channel.info.name,
            channel,
            sample: 0,
            rgb: false,
          },
        ],
  )
}

// The inputs a run starts from (plan 45, D6; plan 46, D6): an RGB image's
// red, green and blue; otherwise the channels that are on, in their order,
// up to the model's inputs (three, or StarDist's one), or the first channel
// when none is. No channel is picked by its name.
export function defaultSegmentInputs(
  options: readonly SegmentChannelOption[],
  enabledChannelIds: ReadonlySet<string>,
  inputCount: number = CELLPOSE_INPUT_COUNT,
): readonly SegmentInputSpec[] {
  const rgb = options.filter((option) => option.rgb)

  if (rgb.length > 0 && rgb.length === options.length) {
    return rgb.slice(0, inputCount).map((option) => single(option.key))
  }

  const on = options.filter(
    (option) => !option.rgb && enabledChannelIds.has(option.channel.info.id),
  )
  const picked = on.length > 0 ? on : options.slice(0, 1)

  return picked.slice(0, inputCount).map((option) => single(option.key))
}

function single(key: string): SegmentInputSpec {
  return { channels: [key], merge: 'max' }
}

// Where a region can come from: the view, or a drawn shape (newest first).
export function segmentRegionOptions(
  shapes: readonly GeometricAnnotationFeature[],
): readonly { readonly value: string; readonly label: string }[] {
  return [
    { value: VIEW_REGION, label: 'Current view' },
    ...shapes.map((shape, index) => ({
      value: shape.id,
      label:
        shape.label.trim() === ''
          ? `Shape ${(shapes.length - index).toString()}`
          : shape.label,
    })),
  ]
}

export interface SegmentRegionArea {
  readonly points: readonly DataPoint[]
  // A shape's outer rings, for keeping only the cells inside it; null for the
  // view.
  readonly rings: readonly (readonly DataPoint[])[] | null
}

export function segmentRegionArea(
  choice: string,
  shapes: readonly GeometricAnnotationFeature[],
  viewport: BBox | null,
): SegmentRegionArea | null {
  if (choice === VIEW_REGION) {
    if (viewport === null) return null

    return {
      points: [
        { x: viewport.minX, y: viewport.minY },
        { x: viewport.maxX, y: viewport.maxY },
      ],
      rings: null,
    }
  }

  const shape = shapes.find((candidate) => candidate.id === choice)

  if (shape === undefined) return null

  const rings =
    shape.geometry.type === 'Polygon'
      ? shape.geometry.coordinates.slice(0, 1)
      : shape.geometry.coordinates.flatMap((polygon) => polygon.slice(0, 1))

  return { points: rings.flat(), rings }
}

// A shape's rings in the region's level pixels, for the worker.
export function regionShapeRings(
  area: SegmentRegionArea,
  frame: ImagePixelFrame,
  rect: PixelRect,
  level: RegionLevel,
): readonly Float64Array[] | null {
  if (area.rings === null) return null

  return area.rings.map((ring) => {
    const image = dataRingToImagePixels(ring, frame)

    for (let index = 0; index + 1 < image.length; index += 2) {
      image[index] = (image[index] ?? 0) / level.scaleX - rect.x0
      image[index + 1] = (image[index + 1] ?? 0) / level.scaleY - rect.y0
    }

    return image
  })
}

export function segmentLevelOptions(
  levels: readonly RegionLevel[],
): readonly { readonly value: number; readonly label: string }[] {
  return levels.map((level) => ({
    value: level.level,
    label: `Level ${level.level.toString()} · ${formatMicrometersPerPixel(level.micrometersPerPixelX)} µm/px`,
  }))
}

export type RegionSizeDecision = 'run' | 'ask' | 'refuse'

export function regionSizeDecision(rect: PixelRect): RegionSizeDecision {
  const pixels = rectWidth(rect) * rectHeight(rect)

  if (pixels > REGION_MAX_PIXELS) return 'refuse'
  if (pixels > REGION_ASK_PIXELS) return 'ask'
  return 'run'
}

// The channels to read for the inputs' keys, one entry per channel.
export function regionChannelsFor(
  options: readonly SegmentChannelOption[],
  keys: readonly string[],
): readonly RegionChannel[] {
  const byChannel = new Map<
    string,
    { channel: MorphologyImageChannel; samples: { key: string; sample: number }[] }
  >()

  for (const key of keys) {
    const option = options.find((candidate) => candidate.key === key)

    if (option === undefined) {
      throw new Error(`The image has no channel ${key}.`)
    }

    const id = option.channel.info.id
    const entry = byChannel.get(id) ?? { channel: option.channel, samples: [] }
    entry.samples.push({ key, sample: option.sample })
    byChannel.set(id, entry)
  }

  return [...byChannel.values()].map(({ channel, samples }) => ({
    loader: channel.loader,
    samples,
  }))
}

// What a run read and found, kept with its result.
export interface SegmentRun {
  readonly network: SegmentNetworkSettings
  readonly level: RegionLevel
  readonly rect: PixelRect
  readonly plane: ImagePyramidPlane
  readonly regionChoice: string
  // The shape's rings in the region's level pixels; null for the view.
  readonly shapes: readonly Float64Array[] | null
  readonly tiles: number
  readonly networkMs: number
}

export function sameNetworkSettings(
  left: SegmentNetworkSettings,
  right: SegmentNetworkSettings,
): boolean {
  return (
    left.model === right.model &&
    left.diameter === right.diameter &&
    JSON.stringify(left.inputs) === JSON.stringify(right.inputs) &&
    JSON.stringify(left.normalisation) === JSON.stringify(right.normalisation)
  )
}

export function sameMaskSettings(
  left: SegmentMaskSettings,
  right: SegmentMaskSettings,
): boolean {
  if (left.model === 'stardist' || right.model === 'stardist') {
    return (
      left.model === right.model &&
      left.model === 'stardist' &&
      right.model === 'stardist' &&
      left.probThreshold === right.probThreshold &&
      left.nmsThreshold === right.nmsThreshold
    )
  }

  return (
    left.flowThreshold === right.flowThreshold &&
    left.cellprobThreshold === right.cellprobThreshold &&
    left.minSize === right.minSize &&
    left.niter === right.niter
  )
}

// A preview's cells as outlines for the canvas, in the dataset's
// coordinates, in the preview's colour and named as the preview.
export function previewBoundaryData(
  outlines: PreviewOutlines,
  rect: PixelRect,
  level: RegionLevel,
  frame: ImagePixelFrame,
  color: string,
  label: string,
): readonly CellBoundaryDatum[] {
  const elements: SpatialElement[] = []

  for (let cell = 0; cell < outlines.count; cell += 1) {
    const ring = outlines.rings.subarray(
      outlines.ringOffsets[cell],
      outlines.ringOffsets[cell + 1],
    )
    elements.push({
      id: (outlines.labels[cell] ?? 0).toString(),
      geometry: {
        kind: 'polygon',
        rings: [[...imageRingToData(ringToImagePixels(ring, rect, level), frame)]],
      },
      metadata: {
        segmentation: {
          kind: 'cell',
          annotation: { label, lineColor: color },
        },
      },
    })
  }

  return boundaryElementsToLayerData(elements)
}

// A preview's cells as GeoJSON in full-resolution image pixels, as QuPath
// writes them, for `Use as Segmentation` (plan 45, D12).
export function previewGeoJson(
  outlines: PreviewOutlines,
  rect: PixelRect,
  level: RegionLevel,
): string {
  const features = []

  for (let cell = 0; cell < outlines.count; cell += 1) {
    const ring = ringToImagePixels(
      outlines.rings.subarray(outlines.ringOffsets[cell], outlines.ringOffsets[cell + 1]),
      rect,
      level,
    )
    const coordinates: [number, number][] = []

    for (let index = 0; index + 1 < ring.length; index += 2) {
      coordinates.push([round3(ring[index] ?? 0), round3(ring[index + 1] ?? 0)])
    }

    const first = coordinates[0]

    if (first !== undefined) coordinates.push(first)

    features.push({
      type: 'Feature',
      id: (outlines.labels[cell] ?? 0).toString(),
      geometry: { type: 'Polygon', coordinates: [coordinates] },
      properties: { objectType: 'detection' },
    })
  }

  return JSON.stringify({ type: 'FeatureCollection', features })
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

// The reader the exported script uses for the image (plan 45, D13).
export function scriptImageReader(url: string): ScriptImageReader {
  const path = url.split(/[?#]/)[0]?.toLowerCase() ?? ''
  const trimmed = path.replace(/\/+$/, '')

  if (/\.zarr$/.test(trimmed)) return 'zarr'
  if (/\.(tiff?|qptiff|ndpi|svs)$/.test(trimmed)) return 'tifffile'
  return 'other'
}

export function scriptImageFormat(url: string): string {
  const path = (url.split(/[?#]/)[0] ?? '').replace(/\/+$/, '')
  const name = path.slice(path.lastIndexOf('/') + 1)
  const match = /\.(ome\.zarr|ome\.tiff?|[a-z0-9]+)$/i.exec(name)

  return match?.[1]?.toUpperCase() ?? 'image'
}

// What a script reads, for any model: the image, its level and plane, the
// region and the inputs with their normalisation (plan 45, D13).
function exportImage(
  imageUrl: string,
  run: SegmentRun,
  options: readonly SegmentChannelOption[],
): SegmentExportImage {
  const channel = (key: string) => {
    const option = options.find((candidate) => candidate.key === key)

    if (option === undefined) throw new Error(`The image has no channel ${key}.`)

    return {
      key,
      name: option.label,
      index: option.channel.info.index,
      sample: option.rgb ? option.sample : null,
    }
  }

  const reader = scriptImageReader(imageUrl)
  const exportInputs = run.network.inputs.map((input) => ({
    merge: input.merge,
    channels: input.channels.map(channel),
  }))
  // Only tifffile reads a file's channels from its neighbours (plan 45, D22).
  const imageFile = urlFileName(imageUrl)
  const otherFiles =
    reader === 'tifffile'
      ? [
          ...new Set(
            exportInputs.flatMap((input) =>
              input.channels.flatMap((exported) => {
                const fileName = options.find((option) => option.key === exported.key)
                  ?.channel.info.fileName

                return fileName === undefined || fileName === imageFile ? [] : [fileName]
              }),
            ),
          ),
        ]
      : []

  return {
    // A fragment (an OME-Zarr's `#t=39`) is the viewer's, and breaks the
    // script's read of the address; the plane it picks is in `plane`. A
    // format the script cannot read keeps it, as it can name the file's image
    // (`#image=` of a LIF).
    imageUrl: reader === 'other' ? imageUrl : (imageUrl.split('#')[0] ?? imageUrl),
    imageFormat: scriptImageFormat(imageUrl),
    reader,
    level: run.level.level,
    plane: {
      ...(run.plane.z === undefined ? {} : { z: run.plane.z }),
      ...(run.plane.t === undefined ? {} : { t: run.plane.t }),
      ...(run.plane.p === undefined ? {} : { p: run.plane.p }),
    },
    region: run.rect,
    inputs: exportInputs,
    normalisation: run.network.normalisation,
    otherFiles,
  }
}

export function buildCellposeExport(
  imageUrl: string,
  run: SegmentRun,
  options: readonly SegmentChannelOption[],
  masks: CellposeMaskSettings,
): CellposeExport {
  return { ...exportImage(imageUrl, run, options), diameter: run.network.diameter, masks }
}

// StarDist's export (plan 46, D11); its script cuts the tiles by the
// preview's rule (D8).
export function buildStardistExport(
  imageUrl: string,
  run: SegmentRun,
  options: readonly SegmentChannelOption[],
  masks: StardistMaskSettings,
): StardistExport {
  return { ...exportImage(imageUrl, run, options), masks }
}

// The file an address names, as OME-XML names it beside it: the last part of
// its path, decoded.
function urlFileName(url: string): string {
  const path = url.split(/[?#]/)[0] ?? ''
  const name = path.slice(path.lastIndexOf('/') + 1)

  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

// "312 cells · 1,024 × 1,024 px at level 0 · Cellpose-SAM 6.4 s, 16 tiles".
// Where a run was when it failed.
export type SegmentRunStage = 'image' | 'model' | 'masks'

// What a failed run says (a11y-ui review ISS-189): a request that got no
// answer names what was being fetched and what to check.
export function segmentRunErrorMessage(
  stage: SegmentRunStage,
  cause: unknown,
  downloading: boolean,
  modelName: string,
): string {
  if (!isNetworkFailure(cause)) return readErrorMessage(cause)

  const message = readErrorMessage(cause).replace(/\.$/, '')

  if (stage === 'model' && downloading) {
    return `${modelName} could not be downloaded from Hugging Face (${message}). Check the network connection, and that it can reach huggingface.co and hf.co, then press Run again.`
  }

  if (stage === 'image') {
    return `The image could not be read (${message}). Check the network connection and that the image's host answers, then press Run again.`
  }

  return message
}

// What a closed part of the group holds, beside its name (a11y-ui review
// ISS-195): "Defaults", or the values set, "Diameter 24 px · normalisation
// of 2 channels".
export function scaleSummary(
  diameter: number | null,
  normalisedChannels: number,
): string {
  const parts = [
    ...(diameter === null ? [] : [`diameter ${diameter.toLocaleString()} px`]),
    ...(normalisedChannels === 0
      ? []
      : [
          `normalisation of ${normalisedChannels.toLocaleString()} ${normalisedChannels === 1 ? 'channel' : 'channels'}`,
        ]),
  ]

  return sentence(parts)
}

// "Defaults", or the thresholds changed from them, "Flow 0.6 · minimum size
// 30 px".
export function thresholdsSummary(masks: CellposeMaskSettings): string {
  const defaults = DEFAULT_CELLPOSE_MASK_SETTINGS
  const parts = [
    ...(masks.flowThreshold === defaults.flowThreshold
      ? []
      : [`flow ${masks.flowThreshold.toString()}`]),
    ...(masks.cellprobThreshold === defaults.cellprobThreshold
      ? []
      : [`cell probability ${masks.cellprobThreshold.toString()}`]),
    ...(masks.minSize === defaults.minSize
      ? []
      : [`minimum size ${masks.minSize.toLocaleString()} px`]),
    ...(masks.niter === defaults.niter || masks.niter === null
      ? []
      : [`${masks.niter.toLocaleString()} iterations`]),
  ]

  return sentence(parts)
}

// "Defaults", or StarDist's thresholds changed from them, "Probability 0.6 ·
// overlap 0.4".
export function stardistThresholdsSummary(settings: StardistMaskSettings): string {
  const defaults = DEFAULT_STARDIST_MASK_SETTINGS

  return sentence([
    ...(settings.probThreshold === defaults.probThreshold
      ? []
      : [`probability ${settings.probThreshold.toString()}`]),
    ...(settings.nmsThreshold === defaults.nmsThreshold
      ? []
      : [`overlap ${settings.nmsThreshold.toString()}`]),
  ])
}

function sentence(parts: readonly string[]): string {
  const text = parts.join(' · ')

  return text === '' ? 'Defaults' : `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}

// "Running Cellpose-SAM, 40%": a run's step and its progress in tens, for
// the announcement (a11y-ui review ISS-186); empty when nothing runs.
export function runAnnouncement(status: SegmentRunStatus): string {
  if (status.kind !== 'running') return ''

  return status.progress === undefined
    ? status.step
    : `${status.step}, ${(Math.floor(status.progress * 10) * 10).toString()}%`
}

export function previewSummary(outlines: PreviewOutlines, run: SegmentRun): string {
  const cells = `${outlines.count.toLocaleString()} ${outlines.count === 1 ? 'cell' : 'cells'}`
  const size = `${rectWidth(run.rect).toLocaleString()} × ${rectHeight(run.rect).toLocaleString()} px at level ${run.level.level.toString()}`
  const network = `${SEGMENT_MODELS[run.network.model].name} ${(run.networkMs / 1000).toFixed(1)} s, ${run.tiles.toLocaleString()} ${run.tiles === 1 ? 'tile' : 'tiles'}`

  return `${cells} · ${size} · ${network}`
}

// The keys whose normalisation a run still needs.
export function missingNormalisation(
  keys: readonly string[],
  normalisation: Readonly<Record<string, ChannelNormalisation>>,
): readonly string[] {
  return keys.filter((key) => normalisation[key] === undefined)
}
