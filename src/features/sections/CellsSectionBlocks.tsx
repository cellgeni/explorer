import { useId, useRef } from 'react'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'
import {
  GENE_EXPRESSION_COLOR_SCALE_OPTIONS,
  GENE_EXPRESSION_SCORE_MODE_OPTIONS,
  geneExpressionScaleGradient,
  isGeneExpressionColorScale,
  isGeneExpressionScoreMode,
} from '../../rendering/deckLayers'
import {
  CELL_POINT_SCALE_STEPS,
  cellPointScaleStepIndex,
} from '../../rendering/cellPointStyle'
import { opacityToPercent } from '../../rendering/layerOpacity'
import { nthOrLast, useKeepFocus } from '../../components/ui/useKeepFocus'
import {
  Button,
  Chip,
  InfoTip,
  NumberField,
  Segmented,
  Select,
} from '../../components/ui'
import { COMBINE_GENES_HELP, EXPRESSION_DETAIL_HELP } from '../shell/helpText'
import { isObservationColorMode } from '../app-shell/appShellModel'
import { GeneOptionList } from '../genes/GeneOptionList'
import {
  formatGeneScaleValue,
  geneSearchColumnLabel,
  geneSearchEmptyMessage,
  genePanelMissingGenes,
  isGeneExpressionDetailMode,
  roundGeneScaleValue,
  type ExpressionMatrixState,
  type GeneSearchColumnState,
} from '../genes/geneControlsModel'
import {
  AUTO_GENE_SCALE_PERCENTILE,
  AUTO_GENE_SCALE_RANGE,
  formatPercentile,
  geneScaleMidpoint,
  geneScalePercentile,
  isAutoGeneScaleRange,
} from '../genes/geneScaleRange'
import { useGeneSetControls } from '../genes/useGeneSetControls'
import { metadataTrackRange } from '../annotations/annotationModel'
import type {
  CellAppearanceModel,
  CellColourModel,
  GeneSelectionModel,
} from './cellsSectionModel'
import { CELL_BOUNDARY_DRAW_OPTIONS, labelRasterStatusCopy } from './labelRasterModel'

// The cell and nucleus boundary checkboxes, without a wrapper, so the Layers
// tab can list them with Hover tooltips.
export function CellBoundaryToggles({
  appearance,
}: {
  readonly appearance: CellAppearanceModel
}) {
  const cellInputId = useId()
  const nucleusInputId = useId()

  if (!appearance.available) {
    return null
  }

  return (
    <>
      <label htmlFor={cellInputId}>
        <input
          id={cellInputId}
          type="checkbox"
          checked={appearance.showCellBoundaries}
          title="Toggle cell boundary layer"
          onChange={(event) => {
            appearance.onShowCellBoundariesChange(event.currentTarget.checked)
          }}
        />
        <span>Cell boundaries</span>
      </label>
      {appearance.nucleusBoundariesAvailable ? (
        <label htmlFor={nucleusInputId}>
          <input
            id={nucleusInputId}
            type="checkbox"
            checked={appearance.showNucleusBoundaries}
            title="Toggle nucleus boundary layer"
            onChange={(event) => {
              appearance.onShowNucleusBoundariesChange(event.currentTarget.checked)
            }}
          />
          <span>Nucleus boundaries</span>
        </label>
      ) : null}
    </>
  )
}

// Outlines, a raster or both, for cells outlined from a labels element and
// shown as boundaries. The raster takes the cell fill opacity.
export function CellBoundaryDrawControl({
  appearance,
}: {
  readonly appearance: CellAppearanceModel
}) {
  const raster = appearance.labelRaster

  if (
    !appearance.available ||
    raster === undefined ||
    raster === null ||
    !appearance.showCellBoundaries
  ) {
    return null
  }

  const note = labelRasterStatusCopy(raster.status)

  return (
    <>
      <div className="ui-field ui-field--inline cell-boundary-draw-control">
        <span className="ui-field-label">Draw as</span>
        <Segmented
          title="Draw each cell as an outline, or paint its label pixels in its colour"
          label="Cell boundaries drawn as"
          value={raster.draw}
          options={CELL_BOUNDARY_DRAW_OPTIONS}
          onChange={raster.onDrawChange}
        />
      </div>
      {note === undefined ? null : (
        <p className="gene-search-column-note" role="status">
          {note}
        </p>
      )}
    </>
  )
}

// The cell fill and boundary opacity and point size sliders, without a
// wrapper.
export function CellOpacityControls({
  appearance,
}: {
  readonly appearance: CellAppearanceModel
}) {
  const fillInputId = useId()
  const boundaryInputId = useId()
  const pointScaleInputId = useId()

  if (!appearance.available) {
    return null
  }

  const fillOpacityPercent = opacityToPercent(appearance.fillOpacity)
  const boundaryOpacityPercent = opacityToPercent(appearance.boundaryOpacity)

  return (
    <>
      <div className="layer-opacity-control">
        <div className="layer-opacity-header">
          <label htmlFor={fillInputId}>Cell fill opacity</label>
          <span>{fillOpacityPercent}%</span>
        </div>
        <input
          id={fillInputId}
          type="range"
          min="0"
          max="100"
          step="5"
          value={fillOpacityPercent}
          aria-valuetext={`${fillOpacityPercent}%`}
          title="Cell fill opacity"
          onChange={(event) => {
            appearance.onFillOpacityPercentChange(event.currentTarget.valueAsNumber)
          }}
        />
      </div>
      <div className="layer-opacity-control">
        <div className="layer-opacity-header">
          <label htmlFor={boundaryInputId}>Cell boundary opacity</label>
          <span>{boundaryOpacityPercent}%</span>
        </div>
        <input
          id={boundaryInputId}
          type="range"
          min="0"
          max="100"
          step="5"
          value={boundaryOpacityPercent}
          aria-valuetext={`${boundaryOpacityPercent}%`}
          title="Cell boundary opacity"
          onChange={(event) => {
            appearance.onBoundaryOpacityPercentChange(event.currentTarget.valueAsNumber)
          }}
        />
      </div>
      <div className="layer-opacity-control">
        <div className="layer-opacity-header">
          <label htmlFor={pointScaleInputId}>Cell point size</label>
          <span>{appearance.pointScale}×</span>
        </div>
        <input
          id={pointScaleInputId}
          type="range"
          min="0"
          max={CELL_POINT_SCALE_STEPS.length - 1}
          step="1"
          value={cellPointScaleStepIndex(appearance.pointScale)}
          aria-valuetext={`${appearance.pointScale} times`}
          title="Size of cells drawn as points"
          onChange={(event) => {
            const step = CELL_POINT_SCALE_STEPS[event.currentTarget.valueAsNumber]

            if (step !== undefined) {
              appearance.onPointScaleChange(step)
            }
          }}
        />
      </div>
    </>
  )
}

// 2D or 3D, for cells placed in 3D (a third spatial coordinate).
export function CellViewControl({
  appearance,
}: {
  readonly appearance: CellAppearanceModel
}) {
  const view = appearance.view

  if (!appearance.available || view === null) {
    return null
  }

  return (
    <div className="ui-field ui-field--inline cell-view-control">
      <span className="ui-field-label">View</span>
      <Segmented
        title="Show every cell in the plane, or the cells in 3D at their z"
        label="Cell view"
        value={view.open ? '3d' : '2d'}
        options={[
          { value: '2d', label: '2D', title: 'Show every cell in the plane' },
          { value: '3d', label: '3D', title: 'Show the cells in 3D at their z' },
        ]}
        onChange={(value) => {
          view.onOpenChange(value === '3d')
        }}
      />
    </div>
  )
}

// The var column the gene search, and typed symbols, match besides the gene
// names, for an AnnData table with text columns.
function GeneSearchColumnSelect({
  search,
  onChange,
}: {
  readonly search: GeneSearchColumnState
  readonly onChange: (column: string | null) => void
}) {
  const note =
    search.pending === undefined
      ? (search.error ?? null)
      : `Reading ${search.pending} from the gene table`

  return (
    <>
      <Select<string>
        className="ui-field--inline"
        label="Also search"
        title="A gene table (var) column the search matches besides the gene names"
        value={search.pending ?? search.column ?? ''}
        options={[
          { value: '', label: 'None' },
          ...search.columns.map((column) => ({
            value: column.key,
            label: geneSearchColumnLabel(column),
          })),
        ]}
        onChange={(value) => {
          onChange(value === '' ? null : value)
        }}
      />
      {note === null ? null : (
        <p
          className={
            search.error === undefined || search.pending !== undefined
              ? 'gene-search-column-note'
              : 'gene-set-symbols-notice'
          }
          role="status"
        >
          {note}
        </p>
      )}
    </>
  )
}

// The expression matrix the gene colours, Plots and gene numbers are read
// from, for an AnnData table with more than one: /X, each layer and raw/X,
// each named by its path, as files differ in what they hold.
function ExpressionMatrixSelect({
  matrices,
  onChange,
}: {
  readonly matrices: ExpressionMatrixState
  readonly onChange: (matrix: string) => void
}) {
  const note =
    matrices.pending === undefined
      ? (matrices.error ?? null)
      : `Reading ${matrices.pending}`

  return (
    <>
      <Select<string>
        className="ui-field--inline"
        label="Matrix"
        title="The expression matrix the gene colours, Plots and gene numbers are read from"
        value={matrices.pending ?? matrices.selected}
        options={matrices.options.map((matrix) => ({ value: matrix, label: matrix }))}
        onChange={onChange}
      />
      {note === null ? null : (
        <p
          className={
            matrices.error === undefined || matrices.pending !== undefined
              ? 'gene-search-column-note'
              : 'gene-set-symbols-notice'
          }
          role="status"
        >
          {note}
        </p>
      )}
    </>
  )
}

// The Also search column by its label, null for None, or undefined where the
// panel offers no column (geneSearchEmptyMessage).
function geneSearchColumnName(
  panelState: GeneSelectionModel['panelState'],
): string | null | undefined {
  if (panelState.status !== 'ready' || panelState.search === undefined) return undefined
  const { columns, column } = panelState.search
  if (columns.length === 0) return undefined
  const chosen = columns.find((option) => option.key === column)
  return chosen === undefined ? null : geneSearchColumnLabel(chosen)
}

// Gene search, the selected-gene chips, typed symbols and saved gene sets.
export function GenePicker({ genes }: { readonly genes: GeneSelectionModel }) {
  const searchInputId = useId()
  const symbolsInputId = useId()
  const setNameInputId = useId()
  const {
    addSavedGeneSet,
    aliases,
    applyGeneSetSymbols,
    applySavedGeneSet,
    filteredGenes,
    geneSearch,
    geneSetName,
    geneSetSymbols,
    geneSetSymbolsMessage,
    geneSetSaved,
    pickGene,
    removeSavedGeneSet,
    saveSelectedGeneSet,
    savedGeneSets,
    setGeneSearch,
    setGeneSetName,
    setGeneSetSymbols,
    unnamedSetName,
  } = useGeneSetControls(genes)
  const searchRef = useRef<HTMLInputElement>(null)
  const chipRowRef = useRef<HTMLDivElement>(null)
  // A chip's Remove hands focus to the next chip's, or the search field
  // once none is left.
  const keepFocus = useKeepFocus(
    (index) =>
      nthOrLast(
        chipRowRef.current?.querySelectorAll<HTMLElement>('.ui-chip-remove'),
        index,
      ) ?? searchRef.current,
  )
  const isPanelReady = genes.panelState.status === 'ready'
  const selectedGenes = genes.selected
  const selectedGeneSet = new Set(selectedGenes)
  const matrices =
    genes.panelState.status === 'ready' ? genes.panelState.matrices : undefined
  // Genes the chosen matrix lacks are said so, not read as zeros.
  const missingGenes = new Set(genePanelMissingGenes(genes.panelState, selectedGenes))

  return (
    <>
      {matrices === undefined ? null : (
        <ExpressionMatrixSelect matrices={matrices} onChange={genes.onMatrixChange} />
      )}
      <label htmlFor={searchInputId}>Gene selection</label>
      <input
        ref={searchRef}
        id={searchInputId}
        type="search"
        autoComplete="off"
        spellCheck={false}
        value={geneSearch}
        disabled={!isPanelReady}
        placeholder="Search genes"
        title="Gene selection search"
        onChange={(event) => {
          setGeneSearch(event.currentTarget.value)
        }}
      />
      {genes.panelState.status !== 'ready' ||
      genes.panelState.search === undefined ? null : (
        <GeneSearchColumnSelect
          search={genes.panelState.search}
          onChange={genes.onSearchColumnChange}
        />
      )}

      {selectedGenes.length === 0 ? null : (
        <div
          ref={chipRowRef}
          className="gene-chip-row"
          role="group"
          aria-label="Selected genes"
        >
          {selectedGenes.map((gene, index) => (
            <Chip
              key={gene}
              title={
                missingGenes.has(gene)
                  ? `${gene} is not in ${matrices?.selected ?? 'the matrix'}`
                  : gene
              }
              selected
              removeTitle={`Remove ${gene}`}
              onRemove={() => {
                keepFocus(index)
                genes.onToggle(gene)
              }}
            >
              {gene}
            </Chip>
          ))}
        </div>
      )}

      {missingGenes.size === 0 ? null : (
        <p className="gene-set-symbols-notice" role="status">
          Not in {matrices?.selected ?? 'the matrix'}, so not read:{' '}
          {[...missingGenes].join(', ')}
        </p>
      )}

      <GeneOptionList
        genes={filteredGenes}
        selectedGenes={selectedGenes}
        aliases={aliases}
        search={geneSearch}
        scrollResetKey={geneSearch}
        emptyMessage={geneSearchEmptyMessage(geneSearch, selectedGenes, {
          noun: 'genes',
          aliases,
          optionCount: isPanelReady ? genes.options.length : 0,
          searchColumn: geneSearchColumnName(genes.panelState),
        })}
        onToggleGene={(gene, keyboard) => {
          const searched = geneSearch !== ''
          pickGene(gene)
          // The search clears for the next gene, so a keyboard pick goes back
          // to it; without a search, the list keeps focus.
          if (keyboard && searched) searchRef.current?.focus()
        }}
      />

      <label htmlFor={symbolsInputId}>Gene set symbols</label>
      <textarea
        id={symbolsInputId}
        className="gene-set-symbols"
        autoComplete="off"
        spellCheck={false}
        rows={1}
        value={geneSetSymbols}
        disabled={!isPanelReady}
        placeholder="Actb, Gad1, Slc17a7"
        title="Gene set symbols"
        onChange={(event) => {
          setGeneSetSymbols(event.currentTarget.value)
        }}
      />
      <div className="gene-set-actions is-single">
        <button
          type="button"
          disabled={!isPanelReady || geneSetSymbols.trim() === ''}
          title="Apply gene set symbols"
          onClick={applyGeneSetSymbols}
        >
          Apply Symbols
        </button>
      </div>
      {geneSetSymbolsMessage === null ? null : (
        <p className="gene-set-symbols-notice" role="status">
          {geneSetSymbolsMessage}
        </p>
      )}
      {/* Always present, so a new message is read (a11y-ui review ISS-057). */}
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {geneSetSaved}
      </p>

      {/* The name, then Save Set, in the order they are used, as Cell Query
          puts Class name before Save As Class (a11y-ui review ISS-072). */}
      <label htmlFor={setNameInputId}>Set name</label>
      <div className="gene-set-actions gene-set-save">
        <input
          id={setNameInputId}
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={geneSetName}
          placeholder={unnamedSetName}
          title="Gene set name"
          onChange={(event) => {
            setGeneSetName(event.currentTarget.value)
          }}
        />
        <button
          type="button"
          disabled={selectedGenes.length === 0}
          title="Save selected genes as a set"
          onClick={saveSelectedGeneSet}
        >
          Save Set
        </button>
      </div>

      {savedGeneSets.length === 0 ? null : (
        <div className="gene-set-list" role="group" aria-label="Saved gene sets">
          {savedGeneSets.map((geneSet) => (
            <div key={geneSet.id} className="gene-set-row">
              {/* Named by what it shows, mode tag included, after the verb
                  (WCAG 2.5.3, a11y-ui review ISS-062). */}
              <button
                type="button"
                className="gene-set-apply"
                title={`Apply ${geneSet.name}`}
                onClick={() => {
                  applySavedGeneSet(geneSet)
                }}
              >
                <span className="visually-hidden">Apply</span> <span>{geneSet.name}</span>{' '}
                <small>{geneSet.scoreMode}</small>
              </button>
              <button
                type="button"
                className="gene-set-add"
                aria-label={`Add ${geneSet.name}`}
                title={
                  geneSet.genes.every((gene) => selectedGeneSet.has(gene))
                    ? `${geneSet.name}'s genes are all selected`
                    : `Add ${geneSet.name}'s genes to the selection`
                }
                disabled={geneSet.genes.every((gene) => selectedGeneSet.has(gene))}
                onClick={() => {
                  addSavedGeneSet(geneSet)
                }}
              >
                Add
              </button>
              <button
                type="button"
                className="gene-set-remove"
                aria-label={`Remove ${geneSet.name}`}
                title={`Remove ${geneSet.name}`}
                onClick={() => {
                  removeSavedGeneSet(geneSet.id)
                }}
              >
                x
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

// "Combine genes" (with two or more genes) and the gene colour scale.
export function GeneExpressionControls({ colour }: { readonly colour: CellColourModel }) {
  const scoreInputId = useId()
  const scaleInputId = useId()
  const scaleSelectRef = useRef<HTMLSelectElement>(null)
  // Reset goes with the range it resets: focus goes to the scale's select
  // (a11y-ui review ISS-078).
  const keepFocus = useKeepFocus(() => scaleSelectRef.current)

  return (
    <>
      {colour.selectedGeneCount < 2 ? null : (
        <>
          <div className="ui-label-row">
            <label htmlFor={scoreInputId}>Combine genes</label>
            <InfoTip title="Combine genes">{COMBINE_GENES_HELP}</InfoTip>
          </div>
          <select
            id={scoreInputId}
            value={colour.scoreMode}
            title="How to combine the selected genes into one score per cell"
            onChange={(event) => {
              const nextScoreMode = event.currentTarget.value

              if (isGeneExpressionScoreMode(nextScoreMode)) {
                colour.onScoreModeChange(nextScoreMode)
              }
            }}
          >
            {GENE_EXPRESSION_SCORE_MODE_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </>
      )}

      <div className="ui-label-row">
        <label htmlFor={scaleInputId}>Gene scale</label>
        {isAutoGeneScaleRange(colour.scaleRange) ? null : (
          <Button
            title={`Back to Auto: 0 to the ${formatPercentile(AUTO_GENE_SCALE_PERCENTILE)} percentile of the selected genes' scores above 0`}
            variant="ghost"
            className="gene-scale-reset"
            onClick={() => {
              keepFocus()
              colour.onScaleRangeChange(AUTO_GENE_SCALE_RANGE)
            }}
          >
            Reset
          </Button>
        )}
      </div>
      <div className="gene-scale-control">
        <select
          ref={scaleSelectRef}
          id={scaleInputId}
          value={colour.colorScale}
          title="Gene scale"
          onChange={(event) => {
            const nextScale = event.currentTarget.value

            if (isGeneExpressionColorScale(nextScale)) {
              colour.onColorScaleChange(nextScale)
            }
          }}
        >
          {GENE_EXPRESSION_COLOR_SCALE_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
        <span
          className="gene-scale-preview"
          style={{
            backgroundImage: geneExpressionScaleGradient(colour.colorScale),
          }}
          aria-hidden="true"
        />
        <GeneScaleRangeFields colour={colour} />
      </div>
    </>
  )
}

// Where a top that follows the data is, for titles.
function scaleTopCopy({
  autoScaleMax,
  highestScore,
  scaleRange,
}: CellColourModel): string {
  return `the ${formatPercentile(geneScalePercentile(scaleRange))} percentile of the selected genes' scores above 0, ${formatGeneScaleValue(autoScaleMax)} (highest ${formatGeneScaleValue(highestScore)})`
}

// The top end's title: Auto, a percentile (from a link or manifest), or set.
function scaleTopTitle(colour: CellColourModel): string {
  const { max } = colour.scaleRange
  const where =
    max === null
      ? `Auto, ${scaleTopCopy(colour)}`
      : typeof max === 'number'
        ? 'set'
        : `set to ${scaleTopCopy(colour)}`

  return `Score at the top of the scale: ${where}. Cells at or above it get the last colour. Type a score and press Enter to ${max === null ? 'fix' : 'change'} it`
}

function scaleBottomCopy(min: number | null, unused: boolean): string {
  if (min === null) return 'Auto, 0'

  return unused
    ? `0, as the bottom set, ${formatGeneScaleValue(min)}, is not below the top`
    : 'set'
}

// The Gene scale's ends under the gradient, with the score at its middle. Each
// end is a field that reads as a label until pointed at: type a score and
// press Enter to fix it. A set end is in the accent colour.
function GeneScaleRangeFields({ colour }: { readonly colour: CellColourModel }) {
  const { scaleMin, scaleMax, scaleRange, onScaleRangeChange } = colour
  // A bottom kept from another gene or dataset that is not below this top.
  const minUnused = scaleRange.min !== null && scaleRange.min !== scaleMin

  return (
    <div className="gene-scale-values" role="group" aria-label="Gene scale range">
      <NumberField
        title={`Score at the bottom of the scale: ${scaleBottomCopy(scaleRange.min, minUnused)}. Cells at or below it get the first colour. Type a score and press Enter to ${scaleRange.min === null ? 'fix' : 'change'} it`}
        label={<span className="visually-hidden">Gene scale minimum</span>}
        value={roundGeneScaleValue(scaleMin)}
        className={
          scaleRange.min === null || minUnused
            ? 'gene-scale-end'
            : 'gene-scale-end is-set'
        }
        // A bottom not below the top is refused, and says why (a11y-ui
        // review ISS-076).
        validate={(value) =>
          value < scaleMax
            ? null
            : `The minimum must be below the maximum, ${formatGeneScaleValue(scaleMax)}`
        }
        onChange={(value) => {
          onScaleRangeChange({ ...scaleRange, min: value })
        }}
      />
      <span title="Score at the middle of the gradient">
        {formatGeneScaleValue(geneScaleMidpoint({ min: scaleMin, max: scaleMax }))}
      </span>
      <NumberField
        title={scaleTopTitle(colour)}
        label={<span className="visually-hidden">Gene scale maximum</span>}
        value={roundGeneScaleValue(scaleMax)}
        className={scaleRange.max === null ? 'gene-scale-end' : 'gene-scale-end is-set'}
        validate={(value) =>
          value > scaleMin
            ? null
            : `The maximum must be above the minimum, ${formatGeneScaleValue(scaleMin)}`
        }
        onChange={(value) => {
          onScaleRangeChange({ ...scaleRange, max: value })
        }}
      />
    </div>
  )
}

export function ExpressionDetailControl({
  colour,
}: {
  readonly colour: CellColourModel
}) {
  const inputId = useId()

  return (
    <>
      <div className="ui-label-row">
        <label htmlFor={inputId}>Expression detail</label>
        <InfoTip title="Expression detail">{EXPRESSION_DETAIL_HELP}</InfoTip>
      </div>
      <select
        id={inputId}
        value={colour.detailMode}
        title="Expression detail"
        onChange={(event) => {
          const nextMode = event.currentTarget.value

          if (isGeneExpressionDetailMode(nextMode)) {
            colour.onDetailModeChange(nextMode)
          }
        }}
      >
        <option value="auto">Auto LOD</option>
        <option value="exact-region">Exact region</option>
        <option value="all-cells">All cells</option>
      </select>
    </>
  )
}

// Which of the overview's number fields some cell has a value for
// (overviewFieldsWithValues), which sets the modes that colour them offered:
// Transcript count and Cell area where some cell has one, as Cell Query
// offers those columns. Without it, as before the overview is read, both are
// offered.
export interface CellColourColumns {
  readonly cellFieldsWithValues?: ReadonlySet<'transcriptCount' | 'cellArea'>
}

// What colours the cells, and the metadata track when that is the choice.
export function CellColorControls({
  colour,
}: {
  readonly colour: CellColourModel & CellColourColumns
}) {
  const modeInputId = useId()
  const trackInputId = useId()
  const activeMetadataTrackId =
    colour.selectedMetadataTrackId ?? colour.metadataTracks[0]?.id ?? ''
  // The mode in use stays listed, so the select always shows it.
  const offers = (field: 'transcriptCount' | 'cellArea', mode: typeof colour.mode) =>
    colour.cellFieldsWithValues === undefined ||
    colour.cellFieldsWithValues.has(field) ||
    colour.mode === mode

  return (
    <>
      <label htmlFor={modeInputId}>Cell color</label>
      <select
        id={modeInputId}
        value={colour.mode}
        title="Cell color"
        onChange={(event) => {
          const nextMode = event.currentTarget.value

          if (isObservationColorMode(nextMode)) {
            colour.onModeChange(nextMode)
          }
        }}
      >
        {/* Picking a gene chooses it (D2); without genes it would colour
            nothing (15.5-B). */}
        {colour.selectedGeneCount > 0 || colour.mode === 'gene-expression' ? (
          <option value="gene-expression">Gene expression</option>
        ) : null}
        {offers('transcriptCount', 'transcript-count') ? (
          <option value="transcript-count">Transcript count</option>
        ) : null}
        {offers('cellArea', 'cell-area') ? (
          <option value="cell-area">Cell area</option>
        ) : null}
        {colour.hasAnnotationColors ? (
          <option value="annotations">Annotations</option>
        ) : null}
        {colour.metadataTracks.length > 0 ? (
          <option value="metadata">Metadata</option>
        ) : null}
        {colour.offersDistinct || colour.mode === 'distinct' ? (
          <option value="distinct">Distinct</option>
        ) : null}
      </select>
      {colour.mode === 'distinct' ? (
        <p className="analysis-status" aria-live="polite">
          {colour.distinctCopy}
        </p>
      ) : null}

      {colour.metadataTracks.length > 0 && colour.mode === 'metadata' ? (
        <>
          <label htmlFor={trackInputId}>Metadata track</label>
          <select
            id={trackInputId}
            value={activeMetadataTrackId}
            title="Metadata track"
            onChange={(event) => {
              colour.onMetadataTrackChange(event.currentTarget.value)
            }}
          >
            {colour.metadataTracks.map((track) => (
              <option key={track.id} value={track.id}>
                {metadataTrackOptionLabel(track)}
              </option>
            ))}
          </select>
        </>
      ) : null}
    </>
  )
}

function metadataTrackOptionLabel(track: ContinuousCellMetadataTrack): string {
  return `${track.label} (${metadataTrackRange(track)})`
}
