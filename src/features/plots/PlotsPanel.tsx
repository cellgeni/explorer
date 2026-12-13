import { memo, useId, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { Button, NumberField, Select, Switch } from '../../components/ui'
import { HeatmapFigure } from './HeatmapFigure'
import { NeighbourhoodFigure } from './NeighbourhoodFigure'
import { ScatterFigure } from './ScatterFigure'
import type { NeighbourMeasure } from '../neighbourhood/neighbourhoodEnrichment'
import { NEIGHBOURHOOD_VALUE_LABELS, type NeighbourhoodValue } from './neighbourhoodPlot'
import { PLOT_EXPORT_BACKGROUNDS, PLOT_PNG_SCALES, type PlotPngScale } from './plotExport'
import {
  PANEL_PLOT_PAINT,
  type PlotColourMode,
  type PlotGeneOrder,
  type PlotKind,
} from './plotModel'
import type { PlotScale } from './plotStats'
import { PLOT_KINDS, type PlotSetKind } from './plotsPanelModel'
import { plotViewSvg, plotViewTable, type PlotView } from './plotViews'
import { SvgTree } from './SvgTree'
import type {
  PlotsModel,
  PlotsNeighbourhoodControls,
  PlotsScatterControls,
} from './usePlotsModel'

// The Plots panel's body (plan 22-D, 22-E to 22-G): Plot, Group by, Scale
// and the plot's own controls, the plot or a table of its numbers, notes,
// and the exports.
export function PlotsPanel({
  plots,
  onFitHeight,
}: {
  readonly plots: PlotsModel
  // Asked for the window height that shows the whole plot or table.
  readonly onFitHeight?: ((height: number) => void) | undefined
}) {
  const viewRef = useRef<HTMLDivElement>(null)
  const numbersNoteId = useId()
  const shown = plots.message === null && plots.plot !== null
  useFitHeight(
    viewRef,
    shown ? (onFitHeight ?? null) : null,
    plots.plot,
    plots.showNumbers,
  )

  return (
    <>
      <PlotsControls plots={plots} />
      {/* The plot scrolls when larger than the window, so the keyboard can
          reach it to scroll. */}
      <div
        ref={viewRef}
        className="plots-view"
        {...(plots.message === null && plots.plot !== null
          ? {
              tabIndex: 0,
              role: 'group',
              'aria-label': 'Plot',
              ...(plots.showNumbers ? {} : { 'aria-describedby': numbersNoteId }),
            }
          : {})}
      >
        {plots.message !== null || plots.plot === null ? (
          <p className="plots-message">
            {plots.message ?? 'Reading the selected genes…'}
          </p>
        ) : plots.showNumbers ? (
          <PlotTableView plot={plots.plot} />
        ) : plots.plot.kind === 'scatter' ? (
          <ScatterFigure
            plot={plots.plot.model}
            onGateChange={plots.scatter?.onGateChange ?? null}
          />
        ) : (
          <PlotFigure plot={plots.plot} />
        )}
        {/* A mark's numbers show as the pointer rests on it; the keyboard
            and touch have them all in the table (a11y-ui review ISS-118). */}
        {shown && !plots.showNumbers ? (
          <p id={numbersNoteId} className="visually-hidden">
            Show numbers lists the numbers behind every mark as a table.
          </p>
        ) : null}
      </div>
      <PlotsFooter plots={plots} />
    </>
  )
}

// The window height at which the plot box holds its plot or table: the
// window's own, plus what the box lacks (a11y-ui review ISS-059). Measured
// again as the box or what it shows changes size.
function useFitHeight(
  viewRef: RefObject<HTMLDivElement | null>,
  onFitHeight: ((height: number) => void) | null,
  plot: unknown,
  showNumbers: boolean,
) {
  useLayoutEffect(() => {
    const view = viewRef.current
    const content = view?.firstElementChild
    const frame = view?.closest('.shell-floating')
    if (
      onFitHeight === null ||
      view === null ||
      !(content instanceof HTMLElement) ||
      !(frame instanceof HTMLElement)
    ) {
      return
    }

    const measure = () => {
      onFitHeight(frame.offsetHeight + content.offsetHeight - view.clientHeight)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    observer.observe(content)
    return () => {
      observer.disconnect()
    }
  }, [viewRef, onFitHeight, plot, showNumbers])
}

const SCALE_LABELS: Readonly<Record<PlotScale, string>> = {
  log1p: 'log1p',
  stored: 'As stored',
}

const COLOUR_OPTIONS: readonly {
  readonly value: PlotColourMode
  readonly label: string
}[] = [
  { value: 'shared', label: 'Shared across genes' },
  { value: 'per-gene', label: 'Per gene' },
]

const GENE_ORDER_OPTIONS: readonly {
  readonly value: PlotGeneOrder
  readonly label: string
}[] = [
  { value: 'listed', label: 'As listed' },
  { value: 'diagonal', label: 'Diagonal' },
]

// Definitions beside the controls' labels, from plots-panel.md (a11y-ui
// review ISS-149).
const SCALE_INFO =
  'log1p shows log(1 + value), the usual scale for counts, so a few high values do not flatten the rest. As stored shows the values as the matrix holds them.'
const COLOUR_INFO =
  "Shared across genes: one colour range for every gene's means, so genes can be compared. Per gene: each gene from its lowest to its highest mean, so a gene with the same mean in every group takes the lowest colour."
const GENE_ORDER_INFO =
  "As listed: the gene chips' order. Diagonal: each gene moves to the group where its mean is highest, so marker genes read as a diagonal."
const SHUFFLES_INFO =
  'How often the classes are shuffled among the cells to count the neighbour pairs expected by chance. More shuffles give steadier values and take longer. None (exact) works the expected pairs and their spread out from the class sizes, at once, where each cell is in one class; those values also show while the shuffles run.'
const VALUE_INFO =
  'Z-score: the pairs seen less those expected by chance, over their standard deviation. log2(observed / expected): 0 is as many pairs as by chance, 1 twice as many, −1 half. Blue is fewer pairs than by chance, red more.'
const MEASURE_INFO =
  "Centres: cells are neighbours when their centres are within the radius. Edges: each cell is taken as a disc of its area, and cells are neighbours when the discs' edges are within the radius, so large cells that touch are neighbours at any radius."
const MEASURE_OPTIONS = [
  { value: 'centres', label: 'Centres' },
  { value: 'edges', label: 'Edges' },
] as const

const PLOT_KIND_OPTIONS = PLOT_KINDS.map(({ value, label }) => ({ value, label }))

// Group by's headings: sets Clusters has loaded, the dataset's others,
// which Plots reads for the plot alone, and the open collection's datasets.
const SET_GROUPS: Readonly<Record<PlotSetKind, string | undefined>> = {
  loaded: 'Loaded',
  dataset: 'In the dataset',
  selections: undefined,
  collection: 'Collection',
}

function PlotsControls({ plots }: { readonly plots: PlotsModel }) {
  return (
    <div className="plots-controls">
      <Select<PlotKind>
        title="The plot: dot plot, violin, group-mean heatmap, which classes sit next to which, or one gene against another"
        label="Plot"
        value={plots.plotKind}
        options={PLOT_KIND_OPTIONS}
        onChange={plots.onPlotKindChange}
      />
      <Select
        title="The annotation set whose classes group the cells, or the collection's datasets"
        label="Group by"
        value={plots.setId ?? ''}
        options={
          plots.setOptions.length === 0
            ? [{ value: '', label: 'No set loaded', disabled: true }]
            : plots.setOptions.map((option) => ({
                value: option.id,
                label: `${option.label} (${option.classCount.toLocaleString()})`,
                group: SET_GROUPS[option.kind],
              }))
        }
        disabled={plots.setOptions.length === 0}
        onChange={plots.onSetChange}
      />
      {plots.plotKind === 'neighbourhood' ? (
        plots.neighbourhood === null ? null : (
          <NeighbourhoodControls controls={plots.neighbourhood} />
        )
      ) : plots.plotKind === 'scatter' ? (
        plots.scatter === null ? null : (
          <ScatterControls plots={plots} controls={plots.scatter} />
        )
      ) : (
        <GeneControls plots={plots} />
      )}
      <Switch
        title="Show the plot's numbers as a table"
        label="Show numbers"
        checked={plots.showNumbers}
        onChange={plots.onShowNumbersChange}
      />
    </div>
  )
}

function ScaleSelect({ plots }: { readonly plots: PlotsModel }) {
  return (
    <Select<PlotScale>
      title={
        plots.log1pAvailable
          ? 'How values are shown: log1p(value), or as the matrix stores them'
          : 'The matrix holds negative values, so log1p is off'
      }
      label="Scale"
      info={SCALE_INFO}
      value={plots.scale}
      options={[
        { value: 'log1p', label: SCALE_LABELS.log1p, disabled: !plots.log1pAvailable },
        { value: 'stored', label: SCALE_LABELS.stored },
      ]}
      onChange={plots.onScaleChange}
    />
  )
}

// Gene against gene's genes, from the selected ones, and its scale (plan
// 35-D6).
function ScatterControls({
  plots,
  controls,
}: {
  readonly plots: PlotsModel
  readonly controls: PlotsScatterControls
}) {
  const options =
    controls.genes.length === 0
      ? [{ value: '', label: 'No genes selected', disabled: true }]
      : controls.genes.map((gene) => ({ value: gene, label: gene }))
  return (
    <>
      <Select
        title="The gene along the bottom, from those selected in Cells › Genes"
        label="X gene"
        value={controls.xGene ?? ''}
        options={options}
        disabled={controls.genes.length === 0}
        onChange={controls.onXGeneChange}
      />
      <Select
        title="The gene up the side, from those selected in Cells › Genes"
        label="Y gene"
        value={controls.yGene ?? ''}
        options={options}
        disabled={controls.genes.length === 0}
        onChange={controls.onYGeneChange}
      />
      <ScaleSelect plots={plots} />
    </>
  )
}

// Scale, the colours and the genes' order, for the plots of genes.
function GeneControls({ plots }: { readonly plots: PlotsModel }) {
  return (
    <>
      <ScaleSelect plots={plots} />
      {plots.plotKind === 'violin' ? (
        <Switch
          title="Show every cell, with the cells at 0, or only the cells expressing the gene"
          label="Include zeros"
          checked={plots.includeZeros}
          onChange={plots.onIncludeZerosChange}
        />
      ) : (
        <Select<PlotColourMode>
          title="Colour means on one range for every gene, or from each gene's lowest to highest mean"
          label="Colour"
          info={COLOUR_INFO}
          value={plots.colour}
          options={COLOUR_OPTIONS}
          onChange={plots.onColourChange}
        />
      )}
      <Select<PlotGeneOrder>
        title="The genes in the gene chips' order, or each under the group where its mean is highest, so markers read as a diagonal"
        label="Gene order"
        info={GENE_ORDER_INFO}
        value={plots.geneOrder}
        options={GENE_ORDER_OPTIONS}
        onChange={plots.onGeneOrderChange}
      />
    </>
  )
}

const VALUE_OPTIONS = (['z-score', 'log2-ratio'] as const).map((value) => ({
  value,
  label: NEIGHBOURHOOD_VALUE_LABELS[value],
}))

// The neighbourhood matrix's radius, measure, shuffles and value (plan 33-D6,
// D7, D12, D13).
function NeighbourhoodControls({
  controls,
}: {
  readonly controls: PlotsNeighbourhoodControls
}) {
  const edges = controls.measure === 'edges'
  return (
    <>
      <NumberField
        title={`Cells whose ${edges ? 'edges' : 'centres'} are this close or closer are neighbours`}
        label="Radius"
        className="plots-radius"
        value={controls.radius}
        min={0.1}
        unit={controls.unit}
        onChange={controls.onRadiusChange}
      />
      {controls.edgesAvailable ? (
        <Select<NeighbourMeasure>
          title="Measure the radius between cells' centres, or between the edges of discs of their areas"
          label="Measure from"
          info={MEASURE_INFO}
          value={controls.measure}
          options={MEASURE_OPTIONS}
          onChange={controls.onMeasureChange}
        />
      ) : null}
      <Select
        title="How often the classes are shuffled among the cells to find the pairs expected by chance: more is steadier and slower; None works them out exactly"
        label="Shuffles"
        info={SHUFFLES_INFO}
        value={controls.permutations.toString()}
        options={controls.permutationOptions.map((count) => ({
          value: count.toString(),
          label: count === 0 ? 'None (exact)' : count.toLocaleString(),
        }))}
        onChange={(value) => {
          controls.onPermutationsChange(Number(value))
        }}
      />
      <Select<NeighbourhoodValue>
        title="Colour each pair by its z-score against the shuffles, or by log2 of the pairs seen over those expected"
        label="Value"
        info={VALUE_INFO}
        value={controls.value}
        options={VALUE_OPTIONS}
        onChange={controls.onValueChange}
      />
    </>
  )
}

// The figure and the table are drawn once per plot: App renders the panel
// on every hover and view change, and a large violin's tree or a heatmap's
// table takes tenths of a second to build.
const PlotFigure = memo(function PlotFigure({ plot }: { readonly plot: PlotView }) {
  const idPrefix = useId().replaceAll(':', '')
  const node = useMemo(
    () =>
      plot.kind === 'heatmap' || plot.kind === 'neighbourhood'
        ? null
        : plotViewSvg(plot, PANEL_PLOT_PAINT, `${plot.kind}-plot-${idPrefix}`),
    [idPrefix, plot],
  )

  if (plot.kind === 'heatmap') return <HeatmapFigure plot={plot.model} />
  if (plot.kind === 'neighbourhood') return <NeighbourhoodFigure plot={plot.model} />

  return (
    <div className="plots-figure">{node === null ? null : <SvgTree node={node} />}</div>
  )
})

// The plot's numbers, which is also its text alternative (22-D9).
const PlotTableView = memo(function PlotTableView({ plot }: { readonly plot: PlotView }) {
  const table = useMemo(() => plotViewTable(plot), [plot])
  return (
    <div className="plots-table-scroll">
      <table className="plots-table">
        <caption>{table.caption}</caption>
        <thead>
          <tr>
            <th scope="col">Group</th>
            {table.columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.group}</th>
              {row.values.map((value, index) => (
                <td key={table.columns[index] ?? index}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
})

// The gate's bounds on the genes' stored values, its count, and saving it
// as a class or as Cell Query conditions (plan 35-D8, D9).
function ScatterGate({ controls }: { readonly controls: PlotsScatterControls }) {
  const nameId = useId()
  const summaryId = useId()
  const { gate, xGene, yGene, storedLabel, axisLabel, noun } = controls
  if (xGene === null || yGene === null) return null
  const bounds = gate ?? {
    xMin: -Infinity,
    xMax: Infinity,
    yMin: -Infinity,
    yMax: Infinity,
  }
  // A side typed past the other is kept, so the bounds can be set in either
  // order, but the gate line says so and both fields point to it (a11y-ui
  // review ISS-069).
  const crossedX = bounds.xMin > bounds.xMax
  const crossedY = bounds.yMin > bounds.yMax
  const crossedGene = crossedX ? xGene : crossedY ? yGene : null
  const field = (
    key: keyof typeof bounds,
    gene: string,
    label: string,
    open: number,
    side: string,
  ) => (
    <NumberField
      title={`The gate's ${side} ${gene} value, in ${storedLabel}, included; empty leaves the side open`}
      label={label}
      value={bounds[key]}
      emptyValue={open}
      placeholder={open < 0 ? 'Lowest' : 'Highest'}
      invalid={key.startsWith('x') ? crossedX : crossedY}
      describedBy={(key.startsWith('x') ? crossedX : crossedY) ? summaryId : undefined}
      onChange={(value) => {
        controls.onGateChange({ ...bounds, [key]: value })
      }}
    />
  )

  return (
    <div className="plots-gate" role="group" aria-label="Gate">
      <div className="plots-gate-bounds">
        {field('xMin', xGene, `${xGene} from`, -Infinity, 'lowest')}
        {field('xMax', xGene, `${xGene} to`, Infinity, 'highest')}
        {field('yMin', yGene, `${yGene} from`, -Infinity, 'lowest')}
        {field('yMax', yGene, `${yGene} to`, Infinity, 'highest')}
      </div>
      {/* Seen while a gate is set too, where the axes are on another scale
          (a11y-ui review ISS-122). */}
      <p className="plots-gate-unit">
        {axisLabel === storedLabel
          ? `Bounds in ${storedLabel}.`
          : `Bounds in ${storedLabel}; the axes show ${axisLabel}.`}
      </p>
      <p id={summaryId} className="plots-gate-summary" role="status">
        {crossedGene !== null
          ? `${crossedGene} from is above ${crossedGene} to, so no ${noun.replace(/s$/, '')} can be in the gate.`
          : (controls.gateSummary ??
            `Drag a box on the plot, or set bounds, to gate the ${noun}.`)}
      </p>
      {gate === null ? null : (
        <div className="plots-gate-actions">
          <div className="cell-query-name">
            <label htmlFor={nameId} className="visually-hidden">
              Class name
            </label>
            <input
              id={nameId}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={controls.gateName}
              placeholder={controls.gatePlaceholder}
              title="The name of the class Save As Class adds"
              onChange={(event) => {
                controls.onGateNameChange(event.currentTarget.value)
              }}
            />
          </div>
          <Button
            title={`Add the ${noun} in the gate as a class and colour them on the canvas`}
            disabled={!controls.canSaveGate}
            onClick={controls.onSaveGate}
          >
            {controls.savingGate ? 'Saving…' : 'Save As Class'}
          </Button>
          {controls.onQueryGate === null ? null : (
            <Button
              title="Add the gate's bounds to Cell Query as conditions on the two genes"
              onClick={controls.onQueryGate}
            >
              Add To Query
            </Button>
          )}
          <Button
            title="Clear the gate"
            onClick={() => {
              controls.onGateChange(null)
            }}
          >
            Clear
          </Button>
        </div>
      )}
    </div>
  )
}

function PlotsFooter({ plots }: { readonly plots: PlotsModel }) {
  const notes = [...plots.notes, ...plots.geneErrors]

  return (
    <div className="plots-footer">
      {plots.scatter === null || plots.plot?.kind !== 'scatter' ? null : (
        <ScatterGate controls={plots.scatter} />
      )}
      {notes.length === 0 ? null : (
        <ul className="plots-notes" aria-live="polite">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <div className="plots-actions">
        {plots.confirmReadTitle === null ? null : (
          <Button
            variant="primary"
            title={plots.confirmReadTitle}
            onClick={plots.onConfirmRead}
          >
            Read
          </Button>
        )}
        {plots.reading ? (
          <Button
            title={
              plots.plotKind === 'neighbourhood'
                ? 'Stop finding the neighbourhoods'
                : 'Stop reading the selected genes'
            }
            onClick={plots.onCancel}
          >
            Cancel
          </Button>
        ) : null}
        {plots.canRetry && !plots.reading ? (
          <Button
            title={
              plots.plotKind === 'neighbourhood'
                ? 'Find the neighbourhoods again'
                : 'Read the genes that failed or were cancelled'
            }
            onClick={plots.onRetry}
          >
            Try again
          </Button>
        ) : null}
        {/* The files' background and the PNG's size, as Screenshot offers
            (a11y-ui review ISS-094, ISS-129). */}
        <div className="plots-export-options">
          <Select
            title="The background of the exported SVG and PNG"
            label="Background"
            value={plots.exportBackground}
            options={PLOT_EXPORT_BACKGROUNDS}
            onChange={plots.onExportBackgroundChange}
          />
          <Select<`${PlotPngScale}`>
            title="The exported PNG's size, in times the plot's, at 300 dpi"
            label="PNG size"
            value={`${plots.pngScale}`}
            options={PLOT_PNG_SCALES.map((scale) => ({
              value: `${scale}`,
              label: `${scale}×`,
            }))}
            onChange={(value) => {
              plots.onPngScaleChange(Number(value) as PlotPngScale)
            }}
          />
        </div>
        <Button
          title="Download the plot as an SVG file"
          disabled={plots.plot === null}
          onClick={plots.onExportSvg}
        >
          Export SVG
        </Button>
        <Button
          title={`Download the plot as a PNG image, at ${plots.pngScale}× its size and 300 dpi`}
          disabled={plots.plot === null}
          onClick={plots.onExportPng}
        >
          Export PNG
        </Button>
        <Button
          title={
            plots.plotKind === 'neighbourhood'
              ? "Download each pair of classes' numbers as CSV"
              : plots.plotKind === 'scatter'
                ? "Download each class's cells, means and cells in the gate as CSV"
                : "Download each group's numbers for each gene as CSV"
          }
          disabled={plots.plot === null}
          onClick={plots.onExportCsv}
        >
          Export CSV
        </Button>
      </div>
    </div>
  )
}
