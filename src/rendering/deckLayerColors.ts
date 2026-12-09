import type { Color } from '@deck.gl/core'
import { normalizeLayerOpacity } from './layerOpacity'
import type {
  ColorStop,
  GeneExpressionColorScale,
  GeneExpressionColorScaleOption,
  GeneExpressionScoreMode,
  GeneExpressionScoreModeOption,
  TranscriptDensityColorScale,
  TranscriptDensityColorScaleOption,
  TranscriptDensityRampScale,
  TranscriptPointColorMode,
  TranscriptPointColorModeOption,
} from './deckLayerTypes'

export const DEFAULT_GENE_EXPRESSION_COLOR_SCALE: GeneExpressionColorScale = 'plasma'
export const DEFAULT_GENE_EXPRESSION_SCORE_MODE: GeneExpressionScoreMode = 'sum'
export const DEFAULT_TRANSCRIPT_DENSITY_COLOR_SCALE: TranscriptDensityColorScale =
  'thermal'
const TRANSCRIPT_GENE_MARKER_FALLBACK_RAMP: TranscriptDensityRampScale = 'thermal'
export const DEFAULT_TRANSCRIPT_POINT_COLOR_MODE: TranscriptPointColorMode = 'feature'

export const GENE_EXPRESSION_COLOR_SCALE_OPTIONS: readonly GeneExpressionColorScaleOption[] =
  [
    { id: 'gold', label: 'Gold' },
    { id: 'magma', label: 'Magma' },
    { id: 'viridis', label: 'Viridis' },
    { id: 'plasma', label: 'Plasma' },
    { id: 'cividis', label: 'Cividis' },
    { id: 'teal', label: 'Teal' },
    { id: 'rose', label: 'Rose' },
  ]

export const GENE_EXPRESSION_SCORE_MODE_OPTIONS: readonly GeneExpressionScoreModeOption[] =
  [
    { id: 'sum', label: 'Sum' },
    { id: 'mean', label: 'Mean' },
    { id: 'z-score', label: 'Z-score' },
  ]

export const TRANSCRIPT_DENSITY_COLOR_SCALE_OPTIONS: readonly TranscriptDensityColorScaleOption[] =
  [
    { id: 'thermal', label: 'Thermal' },
    { id: 'magma', label: 'Magma' },
    { id: 'viridis', label: 'Viridis' },
    { id: 'cividis', label: 'Cividis' },
    { id: 'teal', label: 'Teal' },
    { id: 'gene', label: 'Gene markers' },
  ]

export const TRANSCRIPT_POINT_COLOR_MODE_OPTIONS: readonly TranscriptPointColorModeOption[] =
  [
    { id: 'feature', label: 'Feature' },
    { id: 'gene-set', label: 'Gene set' },
    { id: 'quality', label: 'QV' },
  ]

export const DEFAULT_OVERVIEW_CELL_FILL_RGB = [72, 68, 58] as const
export const GENE_EXPRESSION_ZERO_FILL_COLOR: Color = [
  ...DEFAULT_OVERVIEW_CELL_FILL_RGB,
  84,
]
export const GENE_EXPRESSION_OVERLAY_MIN_FILL_OPACITY = 0.5
export const DEFAULT_CELL_BOUNDARY_FILL_COLOR: Color = [96, 96, 96, 34]
export const DEFAULT_CELL_BOUNDARY_LINE_COLOR: Color = [176, 176, 176, 200]
export const CELL_BOUNDARY_LINE_WIDTH_PIXELS = 1.35
// A dark line under each outline in the main view, so the light outline
// still reads over a bright image channel, as the selection outlines do
// (a11y-ui review ISS-110): --overlay-shade, 70 % black.
export const CELL_BOUNDARY_CASING_COLOR: Color = [0, 0, 0, 179]
export const CELL_BOUNDARY_CASING_WIDTH_PIXELS = 3
export const CELL_BOUNDARY_HIT_AREA_OPACITY = 0.01

// Each map starts where it reaches 3:1 against the dark surfaces it is drawn
// on (3.1:1 on the legend's #161614, 3.4:1 on the Plots panel, 3.6:1 on the
// canvas's black) and runs on to the map's top colour (a11y-ui review
// ISS-079, ISS-115, ISS-116): the part of the map darker than that is left
// out, and the rest spread over the scale. Lightness still rises from low to
// high in every map.
const GENE_EXPRESSION_COLOR_STOPS: Record<
  GeneExpressionColorScale,
  readonly [ColorStop, ColorStop, ColorStop]
> = {
  gold: [
    [148, 85, 60, 130],
    [227, 143, 79, 196],
    [255, 221, 99, 245],
  ],
  magma: [
    [177, 55, 101, 130],
    [220, 132, 110, 205],
    [252, 223, 116, 245],
  ],
  viridis: [
    [42, 110, 126, 130],
    [116, 177, 101, 205],
    [253, 231, 37, 245],
  ],
  plasma: [
    [169, 60, 122, 130],
    [218, 144, 84, 205],
    [240, 249, 33, 245],
  ],
  cividis: [
    [99, 104, 85, 130],
    [177, 167, 81, 205],
    [255, 233, 69, 245],
  ],
  teal: [
    [24, 113, 112, 130],
    [78, 174, 140, 205],
    [193, 230, 143, 245],
  ],
  rose: [
    [175, 57, 105, 130],
    [228, 114, 117, 205],
    [255, 188, 121, 245],
  ],
}

// As the gene maps: each starts where it reaches 3:1 against the legend.
const TRANSCRIPT_DENSITY_COLOR_STOPS: Record<
  TranscriptDensityRampScale,
  readonly [ColorStop, ColorStop, ColorStop]
> = {
  thermal: [
    [109, 100, 84, 96],
    [242, 153, 82, 180],
    [255, 223, 91, 246],
  ],
  magma: [
    [176, 53, 116, 96],
    [216, 150, 155, 180],
    [252, 253, 191, 246],
  ],
  viridis: [
    [41, 110, 127, 96],
    [116, 177, 101, 180],
    [253, 231, 37, 246],
  ],
  cividis: [
    [97, 104, 81, 96],
    [175, 166, 77, 180],
    [255, 233, 69, 246],
  ],
  teal: [
    [24, 112, 117, 96],
    [74, 191, 179, 180],
    [198, 255, 221, 246],
  ],
}

export function isGeneExpressionColorScale(
  value: string,
): value is GeneExpressionColorScale {
  return GENE_EXPRESSION_COLOR_SCALE_OPTIONS.some((option) => option.id === value)
}

export function isGeneExpressionScoreMode(
  value: string,
): value is GeneExpressionScoreMode {
  return GENE_EXPRESSION_SCORE_MODE_OPTIONS.some((option) => option.id === value)
}

export function isTranscriptDensityColorScale(
  value: string,
): value is TranscriptDensityColorScale {
  return TRANSCRIPT_DENSITY_COLOR_SCALE_OPTIONS.some((option) => option.id === value)
}

export function isTranscriptPointColorMode(
  value: string,
): value is TranscriptPointColorMode {
  return TRANSCRIPT_POINT_COLOR_MODE_OPTIONS.some((option) => option.id === value)
}

export function geneExpressionColor(
  colorScale: GeneExpressionColorScale,
  intensity: number,
): Color {
  const [lowStop, middleStop, highStop] = GENE_EXPRESSION_COLOR_STOPS[colorScale]
  return interpolateColorStops(lowStop, middleStop, highStop, intensity)
}

// Position of a gene score on the Gene scale, 0 to 1: square root of its share
// of the range, so low counts stay visible. Scores outside clamp to the ends.
export function geneExpressionIntensity(
  score: number,
  scaleMin: number,
  scaleMax: number,
): number {
  // A stored NaN or infinity draws as no expression.
  if (!Number.isFinite(score)) {
    return 0
  }

  const span = scaleMax - scaleMin

  if (!(span > 0)) {
    return score > scaleMin ? 1 : 0
  }

  return Math.sqrt(Math.min(1, Math.max(0, (score - scaleMin) / span)))
}

export function transcriptDensityColor(
  colorScale: TranscriptDensityColorScale,
  intensity: number,
): Color {
  const [lowStop, middleStop, highStop] =
    TRANSCRIPT_DENSITY_COLOR_STOPS[transcriptDensityRamp(colorScale)]
  return interpolateColorStops(lowStop, middleStop, highStop, intensity)
}

// The ramp squares use: gene markers fall back to the default for squares
// that count all transcripts.
export function transcriptDensityRamp(
  colorScale: TranscriptDensityColorScale,
): TranscriptDensityRampScale {
  return colorScale === 'gene' ? TRANSCRIPT_GENE_MARKER_FALLBACK_RAMP : colorScale
}

// CSS gradients for the scale previews and legends, low on the left, in the
// map's colours drawn opaque, as the Plots figures draw them.
export function geneExpressionScaleGradient(
  colorScale: GeneExpressionColorScale,
): string {
  return colorStopsGradient(GENE_EXPRESSION_COLOR_STOPS[colorScale])
}

export function transcriptDensityScaleGradient(
  colorScale: TranscriptDensityColorScale,
): string {
  return colorStopsGradient(
    TRANSCRIPT_DENSITY_COLOR_STOPS[transcriptDensityRamp(colorScale)],
  )
}

function colorStopsGradient(stops: readonly [ColorStop, ColorStop, ColorStop]): string {
  return colorsGradient(stops)
}

// A left-to-right CSS gradient through evenly spaced colours, drawn opaque:
// a key shows a map's colours, not its opacity on the canvas (a11y-ui review
// ISS-117).
export function colorsGradient(colors: readonly Color[]): string {
  const last = Math.max(1, colors.length - 1)
  const stops = colors.map(
    (color, index) => `${cssRgb(color)} ${Math.round((index / last) * 100)}%`,
  )
  return `linear-gradient(90deg, ${stops.join(', ')})`
}

function cssRgb(color: Color): string {
  const [red = 0, green = 0, blue = 0] = color
  return `rgb(${red}, ${green}, ${blue})`
}

// Cells faded back, such as those of hidden classes while cells are coloured
// by class, carry an alpha at or below FADED_CELL_ALPHA. Their fill and
// outline keep FADED_CELL_OPACITY of the opacity other cells get, so the
// tissue still shows but the shown cells stand out.
export const FADED_CELL_ALPHA = 16
export const FADED_CELL_OPACITY = 0.15

export function isFadedCellColor(color: Color): boolean {
  return (color[3] ?? 255) <= FADED_CELL_ALPHA
}

// A cell colour's alpha clamped to [min, max], or a share of min when faded.
export function clampedCellAlpha(
  color: Color,
  min: number,
  max: number,
  fallback: number,
): number {
  return isFadedCellColor(color)
    ? Math.round(min * FADED_CELL_OPACITY)
    : Math.min(max, Math.max(min, color[3] ?? fallback))
}

export function boundaryFillColor(color: Color): Color {
  return [
    color[0] ?? 0,
    color[1] ?? 0,
    color[2] ?? 0,
    clampedCellAlpha(color, 28, 88, 64),
  ]
}

export function boundaryLineColor(color: Color): Color {
  return [
    color[0] ?? 0,
    color[1] ?? 0,
    color[2] ?? 0,
    clampedCellAlpha(color, 160, 235, 210),
  ]
}

export function cellPointOutlineColor(color: Color): Color {
  return [
    color[0] ?? 0,
    color[1] ?? 0,
    color[2] ?? 0,
    clampedCellAlpha(color, 160, 245, 210),
  ]
}

export function colorWithOpacity(color: Color, opacity: number): Color {
  const normalizedOpacity = normalizeLayerOpacity(opacity)

  return [
    color[0] ?? 0,
    color[1] ?? 0,
    color[2] ?? 0,
    Math.round((color[3] ?? 255) * normalizedOpacity),
  ]
}

export function colorWithFillOpacity(color: Color, opacity: number): Color {
  const normalizedOpacity = normalizeLayerOpacity(opacity)

  return [
    color[0] ?? 0,
    color[1] ?? 0,
    color[2] ?? 0,
    Math.round(
      255 * normalizedOpacity * (isFadedCellColor(color) ? FADED_CELL_OPACITY : 1),
    ),
  ]
}

export function cellAreaToRadiusMicrometers(
  cellArea: number | undefined,
): number | undefined {
  if (cellArea === undefined || !Number.isFinite(cellArea) || cellArea <= 0) {
    return undefined
  }

  return Math.sqrt(cellArea / Math.PI)
}

function interpolateColorStops(
  lowStop: ColorStop,
  middleStop: ColorStop,
  highStop: ColorStop,
  intensity: number,
): Color {
  const normalizedIntensity = Math.min(1, Math.max(0, intensity))
  const startStop = normalizedIntensity <= 0.5 ? lowStop : middleStop
  const endStop = normalizedIntensity <= 0.5 ? middleStop : highStop
  const t =
    normalizedIntensity <= 0.5 ? normalizedIntensity * 2 : (normalizedIntensity - 0.5) * 2

  return [
    interpolateColorChannel(startStop[0], endStop[0], t),
    interpolateColorChannel(startStop[1], endStop[1], t),
    interpolateColorChannel(startStop[2], endStop[2], t),
    interpolateColorChannel(startStop[3], endStop[3], t),
  ]
}

function interpolateColorChannel(start: number, end: number, t: number): number {
  return Math.round(start + (end - start) * t)
}
