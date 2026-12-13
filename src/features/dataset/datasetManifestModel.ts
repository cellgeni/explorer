import type { ShareableState, ShareableViewState } from '../../data/shareableState'
import type {
  DatasetManifest,
  DatasetManifestDefaults,
} from '../../datasets/datasetManifest'
import {
  normalizeCustomMorphologyLayerUrl,
  type MorphologyImageChannel,
} from '../../data/morphologyImage'
import { normalizeCellPointScale } from '../../rendering/cellPointStyle'
import {
  channelMatchesSelector,
  defaultEnabledChannelIds,
} from '../morphology/morphologyChannels'
import { formatChannelSetsLink, manifestChannelSets } from '../morphology/channelSets'
import {
  formatSegmentSettings,
  manifestSegmentSettings,
} from '../../segmentation/segmentSettings'
import {
  manifestObservationColorMode,
  parseObservationColorMode,
} from '../app-shell/appShellModel'
import {
  parseGeneExpressionColorScale,
  parseGeneExpressionScoreMode,
} from '../genes/geneControlsModel'
import {
  formatGeneScaleRange,
  parseGeneScalePercentile,
  type GeneScaleRange,
} from '../genes/geneScaleRange'
import { parseCellView } from '../sections/cellsSectionModel'
import { parseImageView } from '../sections/imageSectionModel'
import { parseVolumeRenderMode } from '../../components/volumeViewerModel'

// What the info drawer shows about a dataset described by a manifest.
export type DatasetManifestAbout = Pick<
  DatasetManifest,
  'name' | 'description' | 'source'
>

export function datasetManifestAbout(
  manifest: DatasetManifest | undefined,
): DatasetManifestAbout | null {
  if (manifest === undefined) {
    return null
  }

  const { name, description, source } = manifest
  const hasSource = source !== undefined && Object.keys(source).length > 0

  if (name === undefined && description === undefined && !hasSource) {
    return null
  }

  return {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(hasSource ? { source } : {}),
  }
}

export interface ManifestDefaultsState {
  // The manifest defaults as the share-URL fields the lifecycle restores.
  readonly state: ShareableState
  // Defaults that were dropped because the value is not one the control has.
  readonly ignored: readonly string[]
}

// Maps a manifest's `defaults` onto share-URL fields, so they follow the same
// restore path as a shared link (which takes precedence over them). The colour
// mode is the one the manifest opens in, so genes without `colorCellsBy` give
// gene expression: a link compares its colour mode with it, and one that names
// another mode keeps it.
export function manifestDefaultsToShareableState(
  defaults: DatasetManifestDefaults | undefined,
): ManifestDefaultsState {
  if (defaults === undefined) {
    return { state: {}, ignored: [] }
  }

  const ignored: string[] = []
  const enumValue = <Value extends string>(
    key: keyof DatasetManifestDefaults,
    value: string | undefined,
    parse: (value: string | undefined) => Value | undefined,
  ): Value | undefined => {
    if (value === undefined) {
      return undefined
    }

    const parsed = parse(value)

    if (parsed === undefined) {
      ignored.push(`defaults.${key} "${value}" is not a known value`)
    }

    return parsed
  }

  // An annotation set without genes or a colour mode colours cells by it, as
  // a hand-written link's set does.
  const observationColorMode =
    manifestObservationColorMode({
      observationColorMode: enumValue(
        'colorCellsBy',
        defaults.colorCellsBy,
        parseObservationColorMode,
      ),
      selectedGenes: defaults.genes,
    }) ?? (defaults.annotationSet === undefined ? undefined : 'annotations')
  const geneExpressionColorScale = enumValue(
    'geneColorScale',
    defaults.geneColorScale,
    parseGeneExpressionColorScale,
  )
  const geneExpressionScoreMode = enumValue(
    'geneScoreMode',
    defaults.geneScoreMode,
    parseGeneExpressionScoreMode,
  )
  const imageView = enumValue('imageView', defaults.imageView, parseImageView)
  const imageRendering = enumValue(
    'imageRendering',
    defaults.imageRendering,
    parseVolumeRenderMode,
  )
  const cellView = enumValue('cellView', defaults.cellView, parseCellView)
  const customImages = manifestCustomImages(defaults.customImages, ignored)

  const fields: {
    readonly [Key in keyof ShareableState]: ShareableState[Key] | undefined
  } = {
    selectedGenes: defaults.genes,
    observationColorMode,
    geneExpressionColorScale,
    geneExpressionScaleRange:
      defaults.geneRange === undefined
        ? undefined
        : formatGeneScaleRange(manifestGeneScaleRange(defaults.geneRange)),
    geneExpressionScoreMode,
    showCellBoundaries: defaults.cellBoundaries,
    showNucleusBoundaries: defaults.nucleusBoundaries,
    morphologyEnabledChannelIds: defaults.channels,
    channelSets:
      defaults.channelSets === undefined
        ? undefined
        : formatChannelSetsLink(manifestChannelSets(defaults.channelSets)),
    segment:
      defaults.segment === undefined
        ? undefined
        : formatSegmentSettings(manifestSegmentSettings(defaults.segment)),
    imageOpacity: defaults.imageOpacity,
    cellFillOpacity: defaults.cellFillOpacity,
    cellBoundaryOpacity: defaults.cellBoundaryOpacity,
    cellPointScale:
      defaults.cellPointScale === undefined
        ? undefined
        : normalizeCellPointScale(defaults.cellPointScale),
    transcriptOverlay: defaults.transcripts,
    imageView,
    imageRendering,
    cellView,
    provisionalContrast: defaults.provisionalContrast,
    ...customImages,
    annotationGroupIds:
      defaults.annotationSet === undefined ? undefined : [defaults.annotationSet],
    // A link's view is the 2D view's target, whose y is the data's negated.
    viewState:
      defaults.view === undefined
        ? undefined
        : {
            target: [defaults.view.center[0], -defaults.view.center[1], 0],
            zoom: defaults.view.zoom,
          },
  }
  const state = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as ShareableState

  return { state, ignored }
}

// `customImages` as a link lists custom image layers: URLs as the layers keep
// them, and opacities only when one is not 1.
function manifestCustomImages(
  images: DatasetManifestDefaults['customImages'],
  ignored: string[],
): Pick<ShareableState, 'customImageUrls' | 'customImageOpacities'> {
  if (images === undefined) {
    return {}
  }

  const opened = images.flatMap((image) => {
    try {
      return [
        { url: normalizeCustomMorphologyLayerUrl(image.url), opacity: image.opacity },
      ]
    } catch {
      ignored.push(`defaults.customImages entry "${image.path}" is not an http(s) URL`)
      return []
    }
  })
  const opacities = opened.map((image) => image.opacity ?? 1)

  return {
    customImageUrls: opened.map((image) => image.url),
    ...(opacities.some((opacity) => opacity !== 1)
      ? { customImageOpacities: opacities }
      : {}),
  }
}

// `[null, "p95"]` as the range the Gene scale keeps. The parser has checked
// the percentile.
function manifestGeneScaleRange([min, max]: NonNullable<
  DatasetManifestDefaults['geneRange']
>): GeneScaleRange {
  return {
    min,
    max: typeof max === 'string' ? (parseGeneScalePercentile(max) ?? null) : max,
  }
}

// What a manifest opens its dataset with beyond the controls: the camera and
// the annotation set to load, from the defaults a link for the dataset does
// not set; null for neither.
export interface ManifestOpening {
  readonly datasetUrl: string
  readonly view?: ShareableViewState
  // A set's ID or name (annotationGroupIdNamed).
  readonly annotationSet?: string
}

export function manifestOpening(
  datasetUrl: string,
  defaults: ShareableState,
): ManifestOpening | null {
  const annotationSet = defaults.annotationGroupIds?.[0]

  return defaults.viewState === undefined && annotationSet === undefined
    ? null
    : {
        datasetUrl,
        ...(defaults.viewState === undefined ? {} : { view: defaults.viewState }),
        ...(annotationSet === undefined ? {} : { annotationSet }),
      }
}

// Fields of `defaults` that a shared link for the same dataset does not set.
export function manifestDefaultsNotShared(
  defaults: ShareableState,
  shared: ShareableState | null,
): ShareableState {
  if (shared === null) {
    return defaults
  }

  return Object.fromEntries(
    Object.entries(defaults).filter(
      ([key]) => shared[key as keyof ShareableState] === undefined,
    ),
  )
}

// The channels an image-only dataset opens with: those a link or manifest
// lists, else the first few, as the form opens it, link or not.
export function imageDatasetChannelIds(
  channels: readonly MorphologyImageChannel[],
  selection: readonly string[] | undefined,
): readonly string[] | undefined {
  const defaultIds = defaultEnabledChannelIds(channels)

  return selection === undefined
    ? defaultIds
    : resolveMorphologyChannelSelection(channels, selection, defaultIds)
}

// Channel IDs to enable for a selection of IDs (share URLs) or names
// (manifests; case-insensitive). A non-empty selection that matches nothing
// falls back to `fallbackIds`; an empty one turns every channel off.
export function resolveMorphologyChannelSelection(
  channels: readonly MorphologyImageChannel[],
  selection: readonly string[],
  fallbackIds: readonly string[] | undefined,
): readonly string[] | undefined {
  if (selection.length === 0) {
    return []
  }

  const ids = channels
    .filter((channel) =>
      selection.some((selector) => channelMatchesSelector(channel, selector)),
    )
    .map((channel) => channel.info.id)

  return ids.length === 0 ? fallbackIds : ids
}
