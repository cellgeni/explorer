import type { ShareableState } from '../../data/shareableState'
import { TRANSCRIPT_EXACT_RENDER_LIMIT } from '../../data/transcriptOverlay'
import {
  DEFAULT_GENE_EXPRESSION_COLOR_SCALE,
  DEFAULT_GENE_EXPRESSION_SCORE_MODE,
  DEFAULT_TRANSCRIPT_DENSITY_COLOR_SCALE,
  DEFAULT_TRANSCRIPT_POINT_COLOR_MODE,
} from '../../rendering/deckLayers'
import { DEFAULT_CELL_POINT_SCALE } from '../../rendering/cellPointStyle'
import {
  DEFAULT_CELL_BOUNDARY_OPACITY,
  DEFAULT_CELL_FILL_OPACITY,
} from '../../rendering/layerOpacity'
import { DEFAULT_VOLUME_RENDER_MODE } from '../../components/volumeViewerModel'
import { AUTO_GENE_SCALE_RANGE, formatGeneScaleRange } from '../genes/geneScaleRange'

// The value of each shareable setting when neither the link nor the dataset
// manifest sets it. useAppDomainState starts from these, so share links can
// leave them out. Settings that depend on the dataset have no entry, and
// neither does the boundary limit, which comes from the device's performance
// budget. A measure unit that is not set follows the mouse coordinate unit.
export const DEFAULT_SHAREABLE_STATE = {
  tool: 'pan',
  plot: 'dot',
  hiddenLayers: [],
  selectedGenes: [],
  channelSets: '',
  segment: '',
  geneExpressionColorScale: DEFAULT_GENE_EXPRESSION_COLOR_SCALE,
  geneExpressionScaleRange: formatGeneScaleRange(AUTO_GENE_SCALE_RANGE),
  geneExpressionScoreMode: DEFAULT_GENE_EXPRESSION_SCORE_MODE,
  geneExpressionDetailMode: 'auto',
  observationColorMode: 'transcript-count',
  coordinateUnit: 'um',
  measurementUnit: 'um',
  shouldLoadMorphology: true,
  imageOpacity: 1,
  imageView: '2d',
  imagePlaneStride: 1,
  imageRendering: DEFAULT_VOLUME_RENDER_MODE,
  cellView: '2d',
  provisionalContrast: false,
  cellFillOpacity: DEFAULT_CELL_FILL_OPACITY,
  cellPointScale: DEFAULT_CELL_POINT_SCALE,
  showCellBoundaries: true,
  showNucleusBoundaries: true,
  showHoverTooltips: true,
  showMinimap: true,
  showAxes: false,
  showLegend: true,
  showNavigation: true,
  showScaleBar: true,
  cellBoundaryOpacity: DEFAULT_CELL_BOUNDARY_OPACITY,
  transcriptOverlay: false,
  transcriptDetailMode: 'auto',
  transcriptMinQv: 20,
  transcriptGeneOnly: true,
  transcriptFeatureFilterMode: 'selected',
  transcriptDensityColorScale: DEFAULT_TRANSCRIPT_DENSITY_COLOR_SCALE,
  transcriptPointColorMode: DEFAULT_TRANSCRIPT_POINT_COLOR_MODE,
  transcriptExactPointLimit: TRANSCRIPT_EXACT_RENDER_LIMIT,
  transcriptOpacity: 0.85,
  transcriptPointSize: 2,
  magicLensScope: 'cursor',
  magicLensActive: false,
  magicLensRadiusMicrometers: 80,
} as const satisfies ShareableState

// Written even at their default: a dataset load picks its own default for
// them when the link is silent (nucleus outlines off on Xenium, Atera and
// Visium HD; cell outlines off on Visium and Visium HD).
const PLATFORM_DEFAULT_KEYS: ReadonlySet<string> = new Set([
  'showCellBoundaries',
  'showNucleusBoundaries',
])

// The state with every default value left out, for a version 2 link
// (15.1-L). The dataset manifest's defaults replace the app's: a link leaves
// out the manifest's value and keeps the app default, because a load fills
// what the link leaves out from the manifest. A measure unit is kept when it
// differs from the mouse coordinate unit, because a link without one
// measures in that unit.
export function withoutShareableDefaults(
  state: ShareableState,
  datasetDefaults: ShareableState = {},
): ShareableState {
  const result: Record<string, unknown> = { ...state }
  const manifest: Record<string, unknown> = { ...datasetDefaults }

  for (const [key, appDefault] of Object.entries(DEFAULT_SHAREABLE_STATE)) {
    if (key === 'measurementUnit' || PLATFORM_DEFAULT_KEYS.has(key)) continue
    if (sameValue(result[key], manifest[key] ?? appDefault)) delete result[key]
  }

  const coordinateUnit = state.coordinateUnit ?? DEFAULT_SHAREABLE_STATE.coordinateUnit
  if (state.measurementUnit === coordinateUnit) delete result.measurementUnit

  // Custom image layers go as one list: a link without one opens the
  // manifest's, with the link's opacities if it has them; a link with one
  // opens only its own, so it keeps an empty list (`customImageUrl=`) when
  // the user removed the manifest's.
  const imageUrls = state.customImageUrls
  if (
    imageUrls !== undefined &&
    sameValue(imageUrls, datasetDefaults.customImageUrls ?? [])
  ) {
    delete result.customImageUrls
    const opacities = layerOpacities(state.customImageOpacities, imageUrls.length)
    if (
      sameValue(
        opacities,
        layerOpacities(datasetDefaults.customImageOpacities, imageUrls.length),
      )
    ) {
      delete result.customImageOpacities
    } else {
      result.customImageOpacities = opacities
    }
  }

  return result as ShareableState
}

// One opacity per layer: those left out are 1.
function layerOpacities(
  opacities: readonly number[] | undefined,
  count: number,
): readonly number[] {
  return Array.from({ length: count }, (_, index) => opacities?.[index] ?? 1)
}

function sameValue(value: unknown, defaultValue: unknown): boolean {
  if (Array.isArray(value) && Array.isArray(defaultValue)) {
    return (
      value.length === defaultValue.length &&
      value.every((item, index) => item === defaultValue[index])
    )
  }

  return value === defaultValue
}
