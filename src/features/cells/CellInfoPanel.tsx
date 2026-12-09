import { MICROMETERS, SQUARE_MICROMETERS, withMicrometers } from '../../data/units'
import type { CSSProperties } from 'react'
import {
  CELL_TRANSCRIPT_DISTRIBUTION_LIMIT,
  type CellTranscriptZBin,
  type CellTranscriptZDistribution,
} from '../../data/cellTranscripts'
import { overviewCellMetadata } from '../../data/cellMetadata'
import type { CellBoundaryDatum, OverviewCellDatum } from '../../rendering/deckLayers'
import {
  type CellDetailState,
  type CellLoadErrorSummary,
  summarizeCellShape,
  type CellTranscriptDistributionState,
} from './cellDetailModel'
import { CellGeneExpressionList } from './CellGeneExpressionList'
import { CellNucleusRows } from './CellNucleusRows'

interface CellInfoPanelProps {
  readonly cell: OverviewCellDatum | null
  readonly annotationLabels?: readonly string[]
  // The cell's nuclei drawn in the view.
  readonly nuclei?: readonly CellBoundaryDatum[]
  // The data's length unit for the nucleus rows: µm, or "units".
  readonly unitLabel?: string | undefined
  readonly state: CellDetailState
  readonly transcriptDistributionState: CellTranscriptDistributionState
  readonly transcriptDistributionVisible?: boolean
  readonly variant?: CellInfoPanelVariant
  // The expression matrix the gene numbers are read from, by path, when the
  // table offers a choice of them.
  readonly matrixLabel?: string | undefined
}

export type CellInfoPanelVariant = 'default' | 'observations'

const EMPTY_ANNOTATION_LABELS: readonly string[] = []
const EMPTY_NUCLEI: readonly CellBoundaryDatum[] = []

export function CellInfoPanel({
  cell,
  annotationLabels = EMPTY_ANNOTATION_LABELS,
  nuclei = EMPTY_NUCLEI,
  unitLabel,
  state,
  transcriptDistributionState,
  transcriptDistributionVisible = true,
  variant = 'default',
  matrixLabel,
}: CellInfoPanelProps) {
  const readyState =
    cell !== null && state.status === 'ready' && state.cellId === cell.id ? state : null
  const loadingState =
    cell !== null && state.status === 'loading' && state.cellId === cell.id ? state : null
  const errorState =
    cell !== null && state.status === 'error' && state.cellId === cell.id ? state : null
  const shape =
    readyState === null || cell === null
      ? cell === null
        ? null
        : summarizeCellShape(cell, null)
      : readyState.shape
  const expression = readyState?.expression ?? null
  const metadata = cell === null ? undefined : overviewCellMetadata(cell)
  const metadataEntries = metadata === undefined ? [] : Object.entries(metadata)

  if (cell === null) {
    return <p className="cell-info-empty">No cell selected</p>
  }

  return (
    <div className="cell-detail-panel">
      <dl
        className={
          variant === 'observations' ? 'cell-info-list is-observations' : 'cell-info-list'
        }
      >
        {variant === 'observations' ? (
          <>
            {/* A Visium spot's barcode, which no observation may hold. */}
            <div>
              <dt>ID</dt>
              <dd title={cell.id}>{cell.id}</dd>
            </div>
            {annotationLabels.length === 0 ? null : (
              <div>
                <dt>Annotations</dt>
                <dd className="cell-annotation-values">
                  {annotationLabels.map((label, labelIndex) => (
                    <span
                      className="cell-annotation-chip"
                      key={`${label}:${labelIndex}`}
                      title={label}
                    >
                      {label}
                    </span>
                  ))}
                </dd>
              </div>
            )}
            {metadataEntries.length === 0 ? (
              <div>
                <dt>Observations</dt>
                <dd>None</dd>
              </div>
            ) : (
              <MetadataRows entries={metadataEntries} />
            )}
            <CellNucleusRows nuclei={nuclei} unitLabel={unitLabel} />
          </>
        ) : (
          <>
            <div>
              <dt>ID</dt>
              <dd title={cell.id}>{cell.id}</dd>
            </div>
            <div>
              <dt>Position</dt>
              <dd>
                {formatNumber(cell.position[0])}, {formatNumber(-(cell.position[1] ?? 0))}
              </dd>
            </div>
            <div>
              <dt>Transcripts</dt>
              <dd>{formatOptionalNumber(cell.transcriptCount)}</dd>
            </div>
            <div>
              <dt>Nuclei</dt>
              <dd>{formatOptionalNumber(cell.nucleusCount)}</dd>
            </div>
            <CellNucleusRows nuclei={nuclei} unitLabel={unitLabel} />
            <div>
              <dt>Segmentation</dt>
              <dd title={formatOptionalText(cell.segmentationMethod)}>
                {formatOptionalText(cell.segmentationMethod)}
              </dd>
            </div>
            <div>
              <dt>Annotations</dt>
              <dd className="cell-annotation-values">
                {annotationLabels.length === 0
                  ? 'None'
                  : annotationLabels.map((label, labelIndex) => (
                      <span
                        className="cell-annotation-chip"
                        key={`${label}:${labelIndex}`}
                        title={label}
                      >
                        {label}
                      </span>
                    ))}
              </dd>
            </div>
            <MetadataRows entries={metadataEntries} />
            <div>
              <dt>Cell Area</dt>
              <dd>{formatMetric(shape?.areaMicrometersSquared, SQUARE_MICROMETERS)}</dd>
            </div>
            <div>
              <dt>Diameter</dt>
              <dd>{formatMetric(shape?.equivalentDiameterMicrometers, MICROMETERS)}</dd>
            </div>
            <div>
              <dt>Eccentricity</dt>
              <dd>{formatMetric(shape?.eccentricity)}</dd>
            </div>
            <div>
              <dt>Major Axis</dt>
              <dd>{formatMetric(shape?.majorAxisMicrometers, MICROMETERS)}</dd>
            </div>
            <div>
              <dt>Minor Axis</dt>
              <dd>{formatMetric(shape?.minorAxisMicrometers, MICROMETERS)}</dd>
            </div>
            <div>
              <dt>Perimeter</dt>
              <dd>{formatMetric(shape?.perimeterMicrometers, MICROMETERS)}</dd>
            </div>
            <div>
              <dt>Circularity</dt>
              <dd>{formatMetric(shape?.circularity)}</dd>
            </div>
          </>
        )}
      </dl>

      {transcriptDistributionVisible ? (
        <CellTranscriptZDistributionPanel
          cell={cell}
          state={transcriptDistributionState}
        />
      ) : null}

      <div className="cell-expression-panel">
        <div className="cell-expression-heading">
          <span>Gene expression</span>
          <small>
            {expression === null
              ? loadingState === null
                ? errorState === null
                  ? 'Waiting'
                  : 'Unavailable'
                : 'Loading'
              : matrixLabel === undefined
                ? `${expression.totalCount.toLocaleString()} counts`
                : `${expression.totalCount.toLocaleString()} in ${matrixLabel}`}
          </small>
        </div>

        {loadingState === null ? null : (
          <p className="cell-expression-status" aria-live="polite">
            Loading full cell expression
          </p>
        )}

        {errorState === null ? null : (
          <p className="cell-expression-status is-error" aria-live="polite">
            {formatLoadError(errorState.error)}
          </p>
        )}

        {expression === null ? null : <CellGeneExpressionList expression={expression} />}
      </div>
    </div>
  )
}

function MetadataRows({
  entries,
}: {
  readonly entries: readonly [string, string | number | boolean][]
}) {
  return entries.map(([label, value]) => {
    const formattedValue = formatMetadataValue(value)

    return (
      <div key={label}>
        <dt title={label}>{label}</dt>
        <dd title={formattedValue}>{formattedValue}</dd>
      </div>
    )
  })
}

function CellTranscriptZDistributionPanel({
  cell,
  state,
}: {
  readonly cell: OverviewCellDatum
  readonly state: CellTranscriptDistributionState
}) {
  const matchingState = state.status !== 'idle' && state.cellId === cell.id ? state : null
  const readyState =
    matchingState !== null && matchingState.status === 'ready' ? matchingState : null
  const loadingState =
    matchingState !== null && matchingState.status === 'loading' ? matchingState : null
  const errorState =
    matchingState !== null && matchingState.status === 'error' ? matchingState : null
  const distribution = readyState?.distribution ?? null
  // Per-gene datasets (Atera) count the selected genes only.
  const featureNames = distribution?.featureNames
  const needsGenes = featureNames !== undefined && featureNames.length === 0
  const geneCopy =
    featureNames === undefined || featureNames.length === 0
      ? ''
      : formatGeneList(featureNames)
  const chartLabel =
    distribution === null ? undefined : cellTranscriptZDistributionAriaLabel(distribution)
  const statusCopy =
    distribution === null
      ? loadingState === null
        ? errorState === null
          ? 'Waiting'
          : 'Unavailable'
        : 'Loading'
      : needsGenes
        ? 'Select genes'
        : `${distribution.zCount.toLocaleString()} z records`

  return (
    <div className="cell-z-panel" aria-label="Cell transcript z-axis distribution">
      <div className="cell-expression-heading">
        <span>Z-axis transcripts</span>
        <small>{statusCopy}</small>
      </div>

      {loadingState === null ? null : (
        <p className="cell-expression-status" aria-live="polite">
          Loading transcript z locations…
        </p>
      )}

      {errorState === null ? null : (
        <p className="cell-expression-status is-error" aria-live="polite">
          {formatLoadError(errorState.error)}
        </p>
      )}

      {distribution === null ? null : needsGenes ? (
        <p className="cell-expression-status">
          Select genes to see their transcripts' z locations in this cell. This dataset
          stores transcripts by gene.
        </p>
      ) : distribution.bins.length === 0 ? (
        <p className="cell-expression-status">
          No {geneCopy === '' ? '' : `${geneCopy} `}transcript z locations found at QV{' '}
          {formatNumber(distribution.minQv)} or higher
        </p>
      ) : (
        <>
          <div
            className="cell-z-bars"
            role="img"
            aria-label={chartLabel}
            style={
              {
                '--cell-z-bin-count': String(distribution.bins.length),
              } as CSSProperties
            }
          >
            {distribution.bins.map((bin) => (
              <span
                className="cell-z-bar"
                key={`${bin.minZ}:${bin.maxZ}`}
                title={`${formatZRange(bin)}: ${bin.count.toLocaleString()} transcripts`}
                style={
                  {
                    '--cell-z-height': `${cellTranscriptZBarHeight(
                      bin,
                      distribution.maxBinCount,
                    )}%`,
                  } as CSSProperties
                }
              />
            ))}
          </div>
          <div className="cell-z-axis" aria-hidden="true">
            <span>{formatZValue(distribution.minZ)}</span>
            <span>Z location (µm)</span>
            <span>{formatZValue(distribution.maxZ)}</span>
          </div>
          <p className="cell-z-caption">
            {distribution.transcriptCount.toLocaleString()} transcript rows · QV{' '}
            {formatNumber(distribution.minQv)}+{geneCopy === '' ? '' : ` · ${geneCopy}`}
            {distribution.missingZCount === 0
              ? ''
              : ` · ${distribution.missingZCount.toLocaleString()} without z`}
            {distribution.hitTranscriptLimit
              ? ` · limited to ${CELL_TRANSCRIPT_DISTRIBUTION_LIMIT.toLocaleString()}`
              : ''}
          </p>
        </>
      )}
    </div>
  )
}

// Up to three gene names, then how many more.
function formatGeneList(genes: readonly string[]): string {
  const shown = genes.slice(0, 3).join(', ')
  return genes.length > 3 ? `${shown} +${genes.length - 3}` : shown
}

function cellTranscriptZBarHeight(bin: CellTranscriptZBin, maxBinCount: number): number {
  if (maxBinCount <= 0 || bin.count <= 0) {
    return 0
  }

  return Math.max(8, (bin.count / maxBinCount) * 100)
}

function cellTranscriptZDistributionAriaLabel(
  distribution: CellTranscriptZDistribution,
): string {
  const zRange =
    distribution.minZ === undefined || distribution.maxZ === undefined
      ? 'unknown z range'
      : withMicrometers(
          `${formatZValue(distribution.minZ)} to ${formatZValue(distribution.maxZ)}`,
        )

  // The fullest bin, as the bars' titles give each (a11y-ui review ISS-127).
  const peak = distribution.bins.reduce<CellTranscriptZBin | undefined>(
    (best, bin) => (best === undefined || bin.count > best.count ? bin : best),
    undefined,
  )
  const most =
    peak === undefined
      ? ''
      : ` Most, ${peak.count.toLocaleString()} transcripts, at ${formatZRange(peak)}.`

  return `${distribution.zCount.toLocaleString()} transcript z locations across ${distribution.bins.length.toLocaleString()} bins from ${zRange}.${most}`
}

function formatZRange(bin: CellTranscriptZBin): string {
  if (bin.minZ === bin.maxZ) {
    return withMicrometers(formatZValue(bin.minZ))
  }

  return withMicrometers(`${formatZValue(bin.minZ)}-${formatZValue(bin.maxZ)}`)
}

function formatZValue(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) {
    return 'Unknown'
  }

  return value.toLocaleString(undefined, {
    maximumFractionDigits: value < 1 ? 2 : 1,
  })
}

function formatOptionalNumber(value: number | undefined): string {
  return value === undefined ? 'None' : formatNumber(value)
}

function formatOptionalText(value: string | undefined): string {
  const normalized = value?.trim()

  return normalized === undefined || normalized.length === 0 ? 'None' : normalized
}

function formatNumber(value: number | undefined): string {
  return value === undefined
    ? '0'
    : value.toLocaleString(undefined, { maximumFractionDigits: 1 })
}

function formatMetric(value: number | undefined, unit?: string): string {
  if (value === undefined || !Number.isFinite(value)) {
    return 'Unavailable'
  }

  const formatted = value.toLocaleString(undefined, {
    maximumFractionDigits: value < 1 ? 3 : 1,
  })

  return unit === undefined ? formatted : `${formatted} ${unit}`
}

function formatMetadataValue(value: string | number | boolean): string {
  if (typeof value === 'number') {
    return formatObservationNumber(value)
  }

  return String(value)
}

// Obs values are often fractions, scores and probabilities (doublet_score
// 0.0123, S_score -0.04, 0.9876), so below 10 they keep four significant
// digits rather than one decimal, which wrote those 0, -0 and 1.
function formatObservationNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return String(value)
  }

  if (value === 0) {
    return '0'
  }

  return Math.abs(value) >= 10
    ? value.toLocaleString(undefined, { maximumFractionDigits: 1 })
    : value.toLocaleString(undefined, { maximumSignificantDigits: 4 })
}

function formatLoadError(error: CellLoadErrorSummary): string {
  return `${error.title}: ${error.message}`
}
