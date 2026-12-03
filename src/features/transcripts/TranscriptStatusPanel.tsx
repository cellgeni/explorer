import type { ViewerTranscriptHoverDetail } from '../../components/ViewerCore'
import {
  transcriptAggregateCountRows,
  transcriptAggregateTitle,
} from '../../components/viewerHoverModel'
import type { TranscriptPointDatum } from '../../rendering/deckLayers'
import {
  transcriptAggregateRenderedLabel,
  transcriptCapabilityLabel,
  transcriptsHaveFieldsOfView,
} from './transcriptLabels'
import type {
  TranscriptCapabilityState,
  TranscriptLayerState,
} from './transcriptLayerModel'

interface TranscriptStatusPanelProps {
  readonly capabilityState: TranscriptCapabilityState
  readonly layerState: TranscriptLayerState
  readonly hoveredTranscript: ViewerTranscriptHoverDetail | null
  readonly pinnedTranscript: ViewerTranscriptHoverDetail | null
  readonly onPinTranscript: (detail: ViewerTranscriptHoverDetail) => void
  readonly onClearPinnedTranscript: () => void
  readonly onLoadExactViewport: (requestKey: string) => void
  // The pinned transcript is in the Transcript card
  // (15.2-D), and the canvas tooltip covers hovering.
  readonly showInspection?: boolean
}

export function TranscriptStatusPanel({
  capabilityState,
  layerState,
  hoveredTranscript,
  pinnedTranscript,
  onPinTranscript,
  onClearPinnedTranscript,
  onLoadExactViewport,
  showInspection = true,
}: TranscriptStatusPanelProps) {
  const capabilities =
    capabilityState.status === 'ready' ? capabilityState.capabilities : null
  const exactLoadRequestKey =
    layerState.status === 'waiting' ? layerState.exactLoadRequestKey : undefined
  const showFov = transcriptsHaveFieldsOfView(capabilities)

  return (
    <div className="transcript-status-panel">
      <dl className="transcript-summary-list" aria-label="Transcript overlay summary">
        <div>
          <dt>Source</dt>
          <dd>
            {capabilities === null
              ? capabilityStateLabel(capabilityState)
              : transcriptCapabilityLabel(capabilities)}
          </dd>
        </div>
        {layerState.status === 'ready' ? (
          <>
            <div>
              <dt>Rendered</dt>
              <dd>
                {layerState.points.length.toLocaleString()}
                {layerState.hitPointLimit ? '+' : ''}
              </dd>
            </div>
            <div>
              <dt>Query</dt>
              <dd>{layerState.durationMs.toLocaleString()} ms</dd>
            </div>
          </>
        ) : null}
        {layerState.status === 'aggregate' ? (
          <>
            <div>
              <dt>Rendered</dt>
              <dd>{transcriptAggregateRenderedLabel(layerState.bins)}</dd>
            </div>
            <div>
              <dt>Layer</dt>
              <dd>{layerState.source === 'cell-summary' ? 'Cell summary' : 'Native'}</dd>
            </div>
            {layerState.durationMs === undefined ? null : (
              <div>
                <dt>Query</dt>
                <dd>{layerState.durationMs.toLocaleString()} ms</dd>
              </div>
            )}
          </>
        ) : null}
      </dl>

      {layerState.status === 'waiting' ||
      layerState.status === 'aggregate' ||
      layerState.status === 'unavailable' ||
      (layerState.status === 'loading' && layerState.message !== undefined) ? (
        <p className="transcript-status-message">{layerState.message}</p>
      ) : null}
      {layerState.status === 'error' ? (
        <p className="transcript-status-message">{layerState.error.message}</p>
      ) : null}
      {exactLoadRequestKey === undefined ? null : (
        <button
          type="button"
          className="secondary-action"
          title="Load exact transcript viewport"
          onClick={() => {
            onLoadExactViewport(exactLoadRequestKey)
          }}
        >
          Load exact viewport
        </button>
      )}

      {layerState.status === 'ready' && layerState.groups.length > 0 ? (
        <div
          className={
            showFov
              ? 'transcript-group-panel'
              : 'transcript-group-panel transcript-group-panel-no-fov'
          }
        >
          <div className="transcript-group-heading">
            <span>Gene</span>
            {showFov ? <span>FOV</span> : null}
            <span>Count</span>
          </div>
          <ol className="transcript-group-list" aria-label="Top transcript groups">
            {layerState.groups.map((group) => (
              <li key={`${group.featureName}:${group.fovName ?? 'none'}`}>
                <span>{group.featureName}</span>
                {showFov ? <span>{group.fovName ?? 'Unassigned'}</span> : null}
                <strong>{group.count.toLocaleString()}</strong>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {!showInspection || pinnedTranscript === null ? null : (
        <TranscriptInspectionPanel
          detail={pinnedTranscript}
          showFov={showFov}
          title={transcriptInspectionTitle('Pinned', pinnedTranscript)}
          actionLabel="Clear"
          onAction={onClearPinnedTranscript}
        />
      )}
      {!showInspection || hoveredTranscript === null ? null : (
        <TranscriptInspectionPanel
          detail={hoveredTranscript}
          showFov={showFov}
          title={transcriptInspectionTitle('Hovered', hoveredTranscript)}
          actionLabel="Pin"
          onAction={() => {
            onPinTranscript(hoveredTranscript)
          }}
        />
      )}
    </div>
  )
}

// One transcript or density bin. Without an action (the Transcript card has
// its own close button), the heading row is left out.
export function TranscriptInspectionPanel({
  detail,
  showFov,
  title,
  actionLabel,
  onAction,
}: {
  readonly detail: ViewerTranscriptHoverDetail
  readonly showFov: boolean
  readonly title?: string | undefined
  readonly actionLabel?: string | undefined
  readonly onAction?: (() => void) | undefined
}) {
  if (detail.transcript !== undefined) {
    const transcript = detail.transcript
    const cellLabel = transcriptCellDisplayLabel(transcript)

    return (
      <div className="transcript-hover-panel">
        <InspectionHeading
          title={title}
          actionLabel={actionLabel}
          actionTitle={`${actionLabel} transcript`}
          onAction={onAction}
        />
        <strong className="transcript-hover-title">{transcript.featureName}</strong>
        <dl>
          <div>
            <dt>ID</dt>
            <dd>{transcript.transcriptId ?? transcript.id}</dd>
          </div>
          {showFov ? (
            <div>
              <dt>FOV</dt>
              <dd>{transcript.fovName ?? 'Unassigned'}</dd>
            </div>
          ) : null}
          {cellLabel === null ? null : (
            <div>
              <dt>Cell</dt>
              <dd>{cellLabel}</dd>
            </div>
          )}
          {/* SpatialData points have no quality score. */}
          {Number.isFinite(transcript.qv) ? (
            <div>
              <dt>QV</dt>
              <dd>{formatOptionalNumber(transcript.qv)}</dd>
            </div>
          ) : null}
          <div>
            <dt>X/Y</dt>
            <dd>
              {formatOptionalNumber(transcript.position[0])},{' '}
              {/* Deck y is data y negated; 0 - y keeps its sign, never -0. */}
              {formatOptionalNumber(0 - (transcript.position[1] ?? 0))}
            </dd>
          </div>
          <div>
            <dt>Z</dt>
            <dd>{formatOptionalNumber(transcript.zLocation)}</dd>
          </div>
          <div>
            <dt>Nucleus</dt>
            <dd>{formatBooleanLabel(transcript.overlapsNucleus)}</dd>
          </div>
          <div>
            <dt>Type</dt>
            <dd>{transcriptGeneStatusLabel(transcript.isGene)}</dd>
          </div>
        </dl>
      </div>
    )
  }

  if (detail.aggregate === undefined) {
    return null
  }

  const aggregate = detail.aggregate

  return (
    <div className="transcript-hover-panel">
      <InspectionHeading
        title={title}
        actionLabel={actionLabel}
        actionTitle={`${actionLabel} transcript bin`}
        onAction={onAction}
      />
      <strong className="transcript-hover-title">
        {transcriptAggregateTitle(aggregate)}
      </strong>
      <dl>
        {transcriptAggregateCountRows(aggregate).map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
        {aggregate.binTotalCount === undefined ? null : (
          <div>
            <dt>Total</dt>
            <dd>{aggregate.binTotalCount.toLocaleString()}</dd>
          </div>
        )}
        <div>
          <dt>Level</dt>
          <dd>{aggregate.level.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>{aggregate.source === 'native-zarr' ? 'Native' : 'Cell summary'}</dd>
        </div>
        <div>
          <dt>Bin size</dt>
          <dd>{formatOptionalNumber(aggregate.binSizeMicrometers)} µm</dd>
        </div>
        {aggregate.selectedGeneCount === undefined ? null : (
          <div>
            <dt>Selected</dt>
            <dd>{aggregate.selectedGeneCount.toLocaleString()}</dd>
          </div>
        )}
        {aggregate.omittedFeatureCount === undefined ? null : (
          <div>
            <dt>Hidden</dt>
            <dd>{aggregate.omittedFeatureCount.toLocaleString()} genes</dd>
          </div>
        )}
        <div>
          <dt>Bin</dt>
          <dd>
            {aggregate.binX.toLocaleString()}, {aggregate.binY.toLocaleString()}
          </dd>
        </div>
      </dl>
      {aggregate.topFeatures === undefined ||
      aggregate.topFeatures.length === 0 ? null : (
        <ol className="transcript-hover-feature-list">
          {aggregate.topFeatures.map((feature) => (
            <li key={feature.featureName}>
              <span>{feature.featureName}</span>
              <strong>{feature.count.toLocaleString()}</strong>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function InspectionHeading({
  title,
  actionLabel,
  actionTitle,
  onAction,
}: {
  readonly title: string | undefined
  readonly actionLabel: string | undefined
  readonly actionTitle: string
  readonly onAction: (() => void) | undefined
}) {
  if (title === undefined || actionLabel === undefined || onAction === undefined) {
    return null
  }

  return (
    <div className="transcript-hover-heading">
      <p>{title}</p>
      <button type="button" title={actionTitle} onClick={onAction}>
        {actionLabel}
      </button>
    </div>
  )
}

function transcriptInspectionTitle(
  prefix: 'Hovered' | 'Pinned',
  detail: ViewerTranscriptHoverDetail,
): string {
  if (detail.transcript !== undefined) {
    return `${prefix} transcript`
  }

  if (detail.aggregate?.featureName === undefined) {
    return `${prefix} density bin`
  }

  return `${prefix} feature bin`
}

function capabilityStateLabel(state: TranscriptCapabilityState): string {
  if (state.status === 'loading') {
    return 'Checking'
  }

  if (state.status === 'error') {
    return 'Unavailable'
  }

  return 'Not checked'
}

function formatOptionalNumber(value: number | undefined): string {
  return value === undefined
    ? 'None'
    : value.toLocaleString(undefined, { maximumFractionDigits: 1 })
}

function transcriptCellDisplayLabel(transcript: TranscriptPointDatum): string | null {
  if (transcript.cellId !== null) {
    return transcript.cellId
  }

  return transcript.cellAssignment === 'unassigned' ? 'Unassigned' : null
}

function formatBooleanLabel(value: boolean | undefined): string {
  if (value === undefined) {
    return 'Unknown'
  }

  return value ? 'Yes' : 'No'
}

function transcriptGeneStatusLabel(value: boolean | undefined): string {
  if (value === undefined) {
    return 'Unknown'
  }

  return value ? 'Gene' : 'Control'
}
