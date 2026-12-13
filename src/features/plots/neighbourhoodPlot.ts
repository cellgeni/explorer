import { formatCsv } from '../../utils/csv'
import type { EnrichmentResult } from '../neighbourhood/neighbourhoodEnrichment'
import {
  formatPlotNumber,
  shortenedLabelsSentence,
  truncateLabel,
  type PlotPaint,
  type PlotTable,
} from './plotModel'
import type { PlotGroup } from './plotsPanelModel'
import { svgNode, type SvgChild, type SvgNode } from './svgMarkup'

// The neighbourhood enrichment matrix (plan 33-D5): classes down and
// across, each tile the pair's z-score, or log2 of observed over expected
// neighbour pairs, on a diverging scale centred on 0 (33-D10). The panel
// draws it on a canvas as the heatmap does; its file is an SVG grid.

export type NeighbourhoodValue = 'z-score' | 'log2-ratio'

export interface NeighbourhoodCell {
  // The class down, and the class across.
  readonly rowIndex: number
  readonly columnIndex: number
  readonly observed: number
  readonly expected: number
  readonly deviation: number
  // NaN where the count cannot vary.
  readonly zScore: number
  readonly log2Ratio: number
  // The value shown, or null for a blank tile; -1 to 1 on the colour scale.
  readonly value: number | null
  readonly position: number | null
}

export interface NeighbourhoodPlotModel {
  readonly groups: readonly Pick<PlotGroup, 'id' | 'label' | 'color'>[]
  readonly setLabel: string | null
  readonly value: NeighbourhoodValue
  readonly radius: number
  readonly unit: string
  readonly result: EnrichmentResult
  readonly cells: readonly NeighbourhoodCell[]
  // The colour scale runs from -range to range.
  readonly range: number
  readonly summary: string
  readonly description: string
}

export interface NeighbourhoodPlotInput {
  readonly groups: readonly Pick<PlotGroup, 'id' | 'label' | 'color'>[]
  readonly setLabel: string | null
  readonly value: NeighbourhoodValue
  readonly unit: string
  readonly result: EnrichmentResult
}

export const NEIGHBOURHOOD_VALUE_LABELS: Readonly<Record<NeighbourhoodValue, string>> = {
  'z-score': 'Z-score',
  'log2-ratio': 'log2(observed / expected)',
}

export function neighbourhoodPlotModel(
  input: NeighbourhoodPlotInput,
): NeighbourhoodPlotModel {
  const { result } = input
  const count = result.classCount
  const raw: Omit<NeighbourhoodCell, 'position'>[] = []

  for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
    for (let columnIndex = 0; columnIndex < count; columnIndex += 1) {
      const cell = rowIndex * count + columnIndex
      const observed = result.observed[cell] ?? 0
      const expected = result.expected[cell] ?? Number.NaN
      const zScore = result.zScore[cell] ?? Number.NaN
      // One pair added to each, so a pair never seen still has a ratio.
      const log2Ratio = Math.log2((observed + 1) / (expected + 1))
      const value = input.value === 'z-score' ? zScore : log2Ratio
      raw.push({
        rowIndex,
        columnIndex,
        observed,
        expected,
        deviation: result.deviation[cell] ?? Number.NaN,
        zScore,
        log2Ratio,
        value: Number.isFinite(value) ? value : null,
      })
    }
  }

  let range = 0
  for (const cell of raw) {
    if (cell.value !== null) range = Math.max(range, Math.abs(cell.value))
  }
  const cells = raw.map((cell) => ({
    ...cell,
    position:
      cell.value === null
        ? null
        : range > 0
          ? Math.max(-1, Math.min(1, cell.value / range))
          : 0,
  }))
  const within = `${formatPlotNumber(result.radius)} ${input.unit}`
  // Centres, or the edges of discs of the cells' areas (33-D13).
  const part = result.measure === 'edges' ? 'edges' : 'centres'
  const exact = result.basis === 'exact'
  const shuffles = `${result.permutations.toLocaleString()} ${result.permutations === 1 ? 'shuffle' : 'shuffles'}`
  // The exact values (33-D12), or the shuffles'.
  const against = exact
    ? 'their expected count with the classes dealt out among the cells at random, over its standard deviation, both worked out exactly from the class sizes and the pairs'
    : `their mean over ${shuffles} of the classes among the cells, over the shuffles' standard deviation`
  const ratioAgainst = exact
    ? 'their expected count with the classes dealt out among the cells at random, worked out exactly'
    : `their mean in ${shuffles} of the classes among the cells`

  return {
    ...input,
    radius: result.radius,
    cells,
    range,
    summary: `Neighbourhood enrichment of ${count.toLocaleString()} ${count === 1 ? 'class' : 'classes'}${input.setLabel === null ? '' : ` of ${input.setLabel}`}: cells with ${part} within ${within}, ${exact ? 'exact values' : shuffles}`,
    description:
      (input.value === 'z-score'
        ? `Colour is each pair of classes' z-score: the neighbour pairs (${part} within ${within}) seen, less ${against}. Red pairs are neighbours more often than by chance, blue less often.`
        : `Colour is log2 of the neighbour pairs (${part} within ${within}) seen over ${ratioAgainst}, one pair added to each. Red pairs are neighbours more often than by chance, blue less often.`) +
      shortenedLabelsSentence(
        input.groups.map((group) => group.label),
        LABEL_MAX_CHARS,
      ),
  }
}

// "T cells next to B cells: 1,234 pairs seen, 800 expected, z-score 12.3".
export function neighbourhoodCellTitle(
  model: NeighbourhoodPlotModel,
  cell: NeighbourhoodCell,
): string {
  const row = model.groups[cell.rowIndex]?.label ?? ''
  const column = model.groups[cell.columnIndex]?.label ?? ''
  return `${row} next to ${column}: ${cell.observed.toLocaleString()} pairs seen, ${formatNumber(cell.expected)} expected; z-score ${formatNumber(cell.zScore)}, log2 ratio ${formatNumber(cell.log2Ratio)}`
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? formatPlotNumber(value) : '–'
}

// The numbers, one row per pair of classes.
export function neighbourhoodTable(model: NeighbourhoodPlotModel): PlotTable {
  return {
    caption: model.summary,
    columns: ['Next to', 'Pairs seen', 'Expected', 'Std. dev.', 'Z-score', 'log2 ratio'],
    rows: model.cells.map((cell) => ({
      key: `${cell.rowIndex}:${cell.columnIndex}`,
      group: model.groups[cell.rowIndex]?.label ?? '',
      values: [
        model.groups[cell.columnIndex]?.label ?? '',
        cell.observed.toLocaleString(),
        formatNumber(cell.expected),
        formatNumber(cell.deviation),
        formatNumber(cell.zScore),
        formatNumber(cell.log2Ratio),
      ],
    })),
  }
}

export function neighbourhoodCsv(model: NeighbourhoodPlotModel): string {
  const number = (value: number) =>
    Number.isFinite(value) ? String(Number(value.toPrecision(6))) : ''
  const rows: string[][] = [
    [
      'set',
      'class',
      'neighbour_class',
      'radius',
      'unit',
      // centres or edges (33-D13); 0 permutations for the exact values (D12).
      'measured_from',
      'permutations',
      'cells',
      'neighbour_cells',
      'observed_pairs',
      'expected_pairs',
      'std_pairs',
      'z_score',
      'log2_ratio',
    ],
  ]
  for (const cell of model.cells) {
    rows.push([
      model.setLabel ?? '',
      model.groups[cell.rowIndex]?.label ?? '',
      model.groups[cell.columnIndex]?.label ?? '',
      number(model.radius),
      model.unit,
      model.result.measure,
      model.result.permutations.toString(),
      (model.result.classSizes[cell.rowIndex] ?? 0).toString(),
      (model.result.classSizes[cell.columnIndex] ?? 0).toString(),
      cell.observed.toString(),
      number(cell.expected),
      number(cell.deviation),
      number(cell.zScore),
      number(cell.log2Ratio),
    ])
  }
  return formatCsv(rows)
}

// Blue for below 0, red above, through a grey that suits the background
// (33-D10): the light and dark midpoints and poles of the plots' diverging
// pair.
// The two ends differ in lightness by 3:1 or more, blue the darker, so the
// sign reads in grey and in print, not by hue alone (a11y-ui review ISS-126).
const DIVERGING = {
  light: { low: [20, 50, 120], middle: [240, 239, 236], high: [227, 73, 72] },
  dark: { low: [50, 115, 215], middle: [56, 56, 53], high: [255, 195, 185] },
} as const

export function divergingColour(position: number, dark: boolean): string {
  const stops = dark ? DIVERGING.dark : DIVERGING.light
  const pole = position < 0 ? stops.low : stops.high
  const t = Math.min(1, Math.abs(position))
  const channel = (index: 0 | 1 | 2) =>
    Math.round(stops.middle[index] + (pole[index] - stops.middle[index]) * t)
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`
}

// Whether a CSS colour (#rgb, #rrggbb or rgb()) is dark, for the midpoint.
export function isDarkColour(colour: string): boolean {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim())
  let channels: number[] | null = null
  if (hex !== null) {
    const digits = hex[1] ?? ''
    const full =
      digits.length === 3
        ? digits
            .split('')
            .map((digit) => digit + digit)
            .join('')
        : digits
    channels = [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16))
  } else {
    const rgb = /rgba?\(([^)]+)\)/i.exec(colour)
    if (rgb !== null)
      channels = (rgb[1] ?? '')
        .split(/[ ,/]+/)
        .slice(0, 3)
        .map(Number)
  }
  if (channels === null || channels.some((value) => !Number.isFinite(value))) return true
  const [red = 0, green = 0, blue = 0] = channels
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 128
}

const TILE = 18
const SMALL_TILE = 12
const CHAR_WIDTH = 6.4
const LABEL_MAX_CHARS = 24
const SWATCH = 10
const PAD = 8
const COLOUR_BAR_WIDTH = 160

// Tiles shrink past 40 classes, so a hundred still fit.
export function neighbourhoodTileSize(classCount: number): number {
  return classCount > 40 ? SMALL_TILE : TILE
}

export function neighbourhoodSvg(
  model: NeighbourhoodPlotModel,
  paint: PlotPaint,
  idPrefix: string,
): SvgNode {
  const count = model.groups.length
  const tile = neighbourhoodTileSize(count)
  const labels = model.groups.map((group) => truncateLabel(group.label, LABEL_MAX_CHARS))
  const labelWidth = Math.max(4, ...labels.map((label) => label.length)) * CHAR_WIDTH
  const left = PAD + labelWidth + 6 + SWATCH + 6
  const top = PAD + labelWidth + 8 + SWATCH + 6
  const grid = count * tile
  const legendTop = top + grid + 18
  const width = Math.ceil(Math.max(left + grid + PAD, COLOUR_BAR_WIDTH + 2 * PAD))
  const height = Math.ceil(legendTop + 58 + PAD)
  const swatch = Math.min(SWATCH, tile - 2)
  const labelSize = tile < 16 ? 10 : 11
  const titleId = `${idPrefix}-title`
  const descId = `${idPrefix}-desc`
  const gradientId = `${idPrefix}-gradient`
  const { dark } = paint

  const rows: SvgChild[] = model.groups.map((group, index) => {
    const y = top + index * tile + tile / 2
    return svgNode('g', {}, [
      svgNode('title', {}, [group.label]),
      svgNode('rect', {
        x: left - 6 - SWATCH,
        y: y - swatch / 2,
        width: swatch,
        height: swatch,
        rx: 2,
        fill: group.color,
      }),
      svgNode(
        'text',
        {
          ...paint.text,
          x: left - 12 - SWATCH,
          y: y + labelSize * 0.36,
          'text-anchor': 'end',
          ...(labelSize === 11 ? {} : { 'font-size': labelSize }),
        },
        [labels[index] ?? ''],
      ),
    ])
  })

  const columns: SvgChild[] = model.groups.map((group, index) => {
    const x = left + index * tile + tile / 2
    return svgNode('g', {}, [
      svgNode('title', {}, [group.label]),
      svgNode('rect', {
        x: x - swatch / 2,
        y: top - 6 - SWATCH,
        width: swatch,
        height: swatch,
        rx: 2,
        fill: group.color,
      }),
      svgNode(
        'text',
        {
          ...paint.text,
          transform: `translate(${x + labelSize * 0.36} ${top - 12 - SWATCH}) rotate(-90)`,
          ...(labelSize === 11 ? {} : { 'font-size': labelSize }),
        },
        [labels[index] ?? ''],
      ),
    ])
  })

  const marks: SvgChild[] = model.cells.flatMap((cell) =>
    cell.position === null
      ? []
      : [
          svgNode('g', {}, [
            svgNode('title', {}, [neighbourhoodCellTitle(model, cell)]),
            svgNode('rect', {
              x: left + cell.columnIndex * tile,
              y: top + cell.rowIndex * tile,
              width: tile,
              height: tile,
              fill: divergingColour(cell.position, dark),
            }),
          ]),
        ],
  )

  const range = formatPlotNumber(model.range)
  const legend = svgNode('g', {}, [
    svgNode('defs', {}, [
      svgNode(
        'linearGradient',
        { id: gradientId, x1: 0, x2: 1, y1: 0, y2: 0 },
        [-1, -0.5, 0, 0.5, 1].map((position) =>
          svgNode('stop', {
            offset: (position + 1) / 2,
            'stop-color': divergingColour(position, dark),
          }),
        ),
      ),
    ]),
    svgNode('text', { ...paint.muted, x: PAD, y: legendTop + 8, 'font-size': 11 }, [
      NEIGHBOURHOOD_VALUE_LABELS[model.value],
    ]),
    svgNode('rect', {
      x: PAD,
      y: legendTop + 20,
      width: COLOUR_BAR_WIDTH,
      height: 10,
      fill: `url(#${gradientId})`,
    }),
    ...(
      [
        [0, 'start', model.range > 0 ? `−${range}` : ''],
        [COLOUR_BAR_WIDTH / 2, 'middle', '0'],
        [COLOUR_BAR_WIDTH, 'end', model.range > 0 ? range : ''],
      ] as const
    ).map(([offset, anchor, text]) =>
      svgNode(
        'text',
        {
          ...paint.muted,
          x: PAD + offset,
          y: legendTop + 50,
          'text-anchor': anchor,
          'font-size': 11,
        },
        [text],
      ),
    ),
  ])

  return svgNode(
    'svg',
    {
      ...paint.root,
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-labelledby': `${titleId} ${descId}`,
      'font-size': 11,
    },
    [
      svgNode('title', { id: titleId }, [model.summary]),
      svgNode('desc', { id: descId }, [model.description]),
      ...(paint.background === null
        ? []
        : [svgNode('rect', { x: 0, y: 0, width, height, fill: paint.background })]),
      svgNode('g', {}, rows),
      svgNode('g', {}, columns),
      svgNode('g', {}, marks),
      legend,
    ],
  )
}
