import { useId, useRef, useState, type CSSProperties } from 'react'
import { CloseIcon, Disclosure, NumberField, Select } from '../../components/ui'
import { nthOrLast, useKeepFocus } from '../../components/ui/useKeepFocus'
import {
  REGION_ASK_PIXELS,
  REGION_MAX_PIXELS,
  type InputMerge,
} from '../../segmentation/cellposeSettings'
import {
  SEGMENT_MODELS,
  type SegmentModelId,
  type SegmentModelInfo,
} from '../../segmentation/segmentModels'
import {
  STARDIST_CANDIDATE_FLOOR,
  STARDIST_MAX_THRESHOLD,
  STARDIST_MIN_NMS_THRESHOLD,
} from '../../segmentation/stardistSettings'
import {
  agreementSummary,
  overLimitMessage,
  type RunOutlineKind,
} from '../segmentation/segmentComparisonModel'
import {
  runAnnouncement,
  scaleSummary,
  stardistThresholdsSummary,
  thresholdsSummary,
} from '../segmentation/segmentRegionModel'
import type { SegmentRegionModel } from '../segmentation/useSegmentRegion'

// Segment Region (plan 45; plan 46): Cellpose-SAM or StarDist on a region of
// the image, to find the settings for segmenting the whole image elsewhere.

const MERGE_OPTIONS: readonly { readonly value: InputMerge; readonly label: string }[] = [
  { value: 'max', label: 'Maximum' },
  { value: 'sum', label: 'Sum' },
]

function modelSize(info: SegmentModelInfo): string {
  return `${Math.round(info.bytes / 1e6).toLocaleString()} MB`
}

// 1st, 99th, 99.8th.
function percentile(value: number): string {
  if (!Number.isInteger(value)) return `${value.toString()}th`

  const tens = value % 100
  const suffix =
    tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][value % 10] ?? 'th')

  return `${value.toString()}${suffix}`
}

function side(pixels: number): string {
  return Math.sqrt(pixels).toLocaleString()
}

// Where focus goes when a control of the group takes itself away or turns
// itself off (a11y-ui review ISS-185): what the run asks or shows, else
// Run; the preview once a run ends; Use as Segmentation after its question;
// the newest input once Add Input has gone; the next input, else the one
// before or Add Input, once an input's only channel is removed and the input
// with it.
type FocusTarget = 'run' | 'result' | 'use' | 'input' | 'input-gone'
type KeepFocus = (target: FocusTarget) => void

const FOCUS_TARGETS: readonly FocusTarget[] = [
  'run',
  'result',
  'use',
  'input',
  'input-gone',
]

export function SegmentRegionBlock({ model }: { readonly model: SegmentRegionModel }) {
  const { status, result } = model
  const info = SEGMENT_MODELS[model.modelId]
  const cellpose = model.modelId === 'cellpose-sam'
  const running = status.kind === 'running'
  const asking = status.kind === 'confirm-download' || status.kind === 'confirm-size'
  const noChannels = model.inputs.every((input) => input.channels.length === 0)
  const runReasonId = useId()
  const runDisabled =
    running ||
    asking ||
    model.unsupported !== null ||
    model.regionSize === null ||
    model.sizeDecision === 'refuse' ||
    noChannels
  // Null until the user opens or closes Thresholds.
  const [thresholdsOpen, setThresholdsOpen] = useState<boolean | null>(null)
  const groupRef = useRef<HTMLDivElement>(null)
  const runRef = useRef<HTMLButtonElement>(null)
  // The index the removed input had (ISS-185).
  const goneInputRef = useRef(0)
  const handOn = useKeepFocus((index) => {
    const group = groupRef.current
    if (group === null) return null
    const target = FOCUS_TARGETS[index] ?? 'run'
    const find = (selector: string) => group.querySelector<HTMLElement>(selector)
    const inputs = [...group.querySelectorAll<HTMLElement>('.segment-region-input')]
    const newest = inputs.at(-1)

    if (target === 'input-gone') {
      const at = goneInputRef.current
      const removeButtons = (input: HTMLElement | undefined) =>
        input?.querySelectorAll<HTMLElement>('.custom-layer-remove')

      return (
        nthOrLast(removeButtons(inputs[at]), 0) ??
        nthOrLast(removeButtons(inputs[at - 1]), Infinity) ??
        find('.segment-region-add-input') ??
        runRef.current
      )
    }

    return (
      find('.segment-region-question button') ??
      find('.segmentation-cells-progress button') ??
      (target === 'result' && status.kind !== 'error'
        ? find('.segment-region-preview-toggle input')
        : null) ??
      (target === 'use' ? find('.segment-region-use') : null) ??
      (target === 'input'
        ? (newest?.querySelector<HTMLElement>('select') ??
          nthOrLast(newest?.querySelectorAll<HTMLElement>('button'), Infinity))
        : null) ??
      runRef.current
    )
  })
  const keepFocus: KeepFocus = (target) => {
    handOn(FOCUS_TARGETS.indexOf(target))
  }

  return (
    <div
      ref={groupRef}
      className="segmentation-cells segment-region"
      role="group"
      aria-label="Segment Region"
    >
      <p className="segmentation-cells-title">Segment Region</p>
      <Select<SegmentModelId>
        label="Model"
        title="The model run on the region: Cellpose-SAM finds cells in up to three channels, StarDist nuclei in one fluorescence channel"
        value={model.modelId}
        disabled={running}
        options={model.modelOptions}
        onChange={model.onModelChange}
      />
      <small className="segmentation-hint">
        Runs {info.name} on a region in this browser, to find the settings for segmenting
        the whole image with {info.pythonPackage} elsewhere.
      </small>
      {model.unsupported === null ? null : (
        <p className="annotation-import-error" role="alert">
          {model.unsupported}
        </p>
      )}
      {model.linkNotice === null ? null : (
        <p className="annotation-import-notice" role="status">
          {model.linkNotice}
        </p>
      )}
      {model.inputs.map((_input, index) => (
        <SegmentInput
          key={index}
          model={model}
          index={index}
          disabled={running}
          onInputGone={() => {
            goneInputRef.current = index
            keepFocus('input-gone')
          }}
        />
      ))}
      {model.inputs.length < info.inputCount ? (
        <div className="roi-action-row">
          <button
            type="button"
            className="secondary-action segment-region-add-input"
            title={`Add an input; ${info.name} takes up to ${info.inputCount.toString()}`}
            disabled={running}
            onClick={() => {
              keepFocus('input')
              model.onAddInput()
            }}
          >
            Add Input
          </button>
        </div>
      ) : null}
      <Select<string>
        label="Region"
        title="The view, a selection or a drawn shape; only cells whose centre lies inside a shape are kept"
        value={model.region}
        disabled={running}
        options={model.regionOptions}
        onChange={model.onRegionChange}
      />
      {model.levelOptions.length > 1 ? (
        <Select<string>
          label="Resolution"
          title="The pyramid level the region is read and segmented at"
          value={model.level.toString()}
          disabled={running}
          options={model.levelOptions.map((option) => ({
            value: option.value.toString(),
            label: option.label,
          }))}
          onChange={(value) => {
            model.onLevelChange(Number(value))
          }}
        />
      ) : null}
      <p className="segmentation-status">
        {model.regionSize === null
          ? 'The region does not cover the image.'
          : `${model.regionSize.width.toLocaleString()} × ${model.regionSize.height.toLocaleString()} px`}
      </p>
      {model.sizeDecision === 'refuse' ? (
        <p className="annotation-import-error" role="alert">
          The region is over {side(REGION_MAX_PIXELS)} × {side(REGION_MAX_PIXELS)} px.
          Draw a smaller shape, zoom in, or choose a coarser level.
        </p>
      ) : null}
      {/* Closed until wanted, so Run stays near the inputs (a11y-ui review
          ISS-195). */}
      <Disclosure
        title={
          cellpose
            ? "The cell diameter and each channel's normalisation"
            : "Each channel's normalisation"
        }
        summary={
          <DisclosureSummary
            name={cellpose ? 'Diameter and normalisation' : 'Normalisation'}
            note={scaleSummary(model.diameter, model.normalisation.length)}
          />
        }
        className="segment-region-part"
      >
        {model.normalisation.length === 0 ? (
          <small className="segmentation-hint">
            Each channel is normalised by its {percentile(info.lowPercentile)} and{' '}
            {percentile(info.highPercentile)} percentiles over the whole image, read when
            Run starts.
          </small>
        ) : (
          <div
            className="segment-region-normalisation"
            role="group"
            aria-label="Normalisation"
          >
            <p className="segmentation-cells-title">Normalisation</p>
            {model.normalisation.map((channel) => (
              <div className="segment-region-row" key={channel.key}>
                <NumberField
                  label={`${channel.label} low`}
                  title={`The value of ${channel.label} that becomes 0`}
                  value={channel.low}
                  step="any"
                  disabled={running}
                  onChange={(value) => {
                    model.onNormalisationChange(channel.key, 'low', value)
                  }}
                />
                <NumberField
                  label={`${channel.label} high`}
                  title={`The value of ${channel.label} that becomes 1`}
                  value={channel.high}
                  step="any"
                  disabled={running}
                  onChange={(value) => {
                    model.onNormalisationChange(channel.key, 'high', value)
                  }}
                />
              </div>
            ))}
          </div>
        )}
        {cellpose ? (
          <NumberField
            label="Diameter"
            title="Cell diameter in pixels of the level; empty runs the model at the image's own scale"
            value={model.diameter ?? Number.NaN}
            emptyValue={Number.NaN}
            placeholder="None"
            min={1}
            step="any"
            unit="px"
            disabled={running}
            onChange={(value) => {
              model.onDiameterChange(Number.isFinite(value) ? value : null)
            }}
          />
        ) : null}
      </Disclosure>
      <div className="roi-action-row">
        <button
          ref={runRef}
          type="button"
          className="secondary-action"
          title={`Run ${info.name} on the region`}
          disabled={runDisabled}
          aria-describedby={noChannels ? runReasonId : undefined}
          onClick={() => {
            keepFocus('run')
            model.onRun()
          }}
        >
          Run
        </button>
      </div>
      {/* Why Run is off, where nothing else says (a11y-ui review ISS-193). */}
      {noChannels ? (
        <small className="segmentation-hint" id={runReasonId}>
          Add a channel to an input to run.
        </small>
      ) : null}
      <SegmentRunStatusBlock model={model} keepFocus={keepFocus} />
      {/* Always there, so each step is announced; only at whole steps and
          every 10%, as the line above changes with each megabyte and tile
          (a11y-ui review ISS-186). */}
      <p className="visually-hidden" role="status">
        {runAnnouncement(model.status)}
      </p>
      {result === null ? null : <SegmentPreview model={model} keepFocus={keepFocus} />}
      {/* Open once there is a preview to tune, unless closed (ISS-195). */}
      <Disclosure
        title="The thresholds the masks are computed with; they apply to the preview at once"
        summary={
          <DisclosureSummary
            name="Thresholds"
            note={
              cellpose
                ? thresholdsSummary(model.masks)
                : stardistThresholdsSummary(model.stardistMasks)
            }
          />
        }
        open={thresholdsOpen ?? result !== null}
        onOpenChange={setThresholdsOpen}
        className="segment-region-part"
      >
        {cellpose ? (
          <CellposeThresholds model={model} />
        ) : (
          <StardistThresholds model={model} />
        )}
      </Disclosure>
      {result === null ? null : (
        <Disclosure
          title="A Python script that segments the whole image with these settings, or the settings as JSON"
          summary="Export"
          className="segment-region-part"
        >
          <div className="roi-action-row">
            <button
              type="button"
              className="secondary-action"
              title="Copy a Python script that segments the whole image with these settings"
              onClick={model.onCopyScript}
            >
              Copy Script
            </button>
            <button
              type="button"
              className="secondary-action"
              title="Save a Python script that segments the whole image with these settings"
              onClick={model.onDownloadScript}
            >
              Download Script
            </button>
            <button
              type="button"
              className="secondary-action"
              title="Save these settings as JSON"
              onClick={model.onDownloadSettings}
            >
              Download Settings
            </button>
          </div>
        </Disclosure>
      )}
      <p className="segmentation-status">
        {model.modelKept === true
          ? `${info.name} (${modelSize(info)}) is kept in this browser.`
          : `${info.name} downloads ${modelSize(info)} the first time it runs.`}
      </p>
      {model.modelKept === true ? (
        <div className="roi-action-row">
          <button
            type="button"
            className="secondary-action"
            title={`Delete ${info.name} from this browser; it downloads again when next run`}
            disabled={running}
            onClick={() => {
              keepFocus('run')
              model.onRemoveModel()
            }}
          >
            Remove Model
          </button>
        </div>
      ) : null}
      {model.notice === null ? null : (
        <p className="segmentation-status" role="status">
          {model.notice}
        </p>
      )}
    </div>
  )
}

function CellposeThresholds({ model }: { readonly model: SegmentRegionModel }) {
  return (
    <div className="segment-region-row">
      <NumberField
        label="Flow threshold"
        title="Cells whose flows differ from the model's by more than this are dropped; 0 keeps them all"
        value={model.masks.flowThreshold}
        min={0}
        step={0.05}
        onChange={(flowThreshold) => {
          model.onMasksChange({ flowThreshold })
        }}
      />
      <NumberField
        label="Cell probability threshold"
        title="Pixels above this cell probability can be part of a cell"
        value={model.masks.cellprobThreshold}
        min={-6}
        max={6}
        step={0.5}
        onChange={(cellprobThreshold) => {
          model.onMasksChange({ cellprobThreshold })
        }}
      />
      <NumberField
        label="Minimum size"
        title="Cells with fewer pixels are dropped"
        value={model.masks.minSize}
        min={0}
        step={1}
        unit="px"
        onChange={(minSize) => {
          model.onMasksChange({ minSize: Math.round(minSize) })
        }}
      />
      <NumberField
        label="Iterations"
        title="Steps along the flows; empty for Cellpose's default"
        value={model.masks.niter ?? Number.NaN}
        emptyValue={Number.NaN}
        placeholder="Default"
        min={1}
        step={1}
        onChange={(value) => {
          model.onMasksChange({
            niter: Number.isFinite(value) ? Math.round(value) : null,
          })
        }}
      />
    </div>
  )
}

// StarDist's thresholds (plan 46, D7): from the floor the worker keeps
// candidates above.
function StardistThresholds({ model }: { readonly model: SegmentRegionModel }) {
  return (
    <div className="segment-region-row">
      <NumberField
        label="Probability threshold"
        title="Nuclei the model finds less probable than this are dropped"
        value={model.stardistMasks.probThreshold}
        min={STARDIST_CANDIDATE_FLOOR}
        max={STARDIST_MAX_THRESHOLD}
        step={0.05}
        onChange={(probThreshold) => {
          model.onStardistMasksChange({ probThreshold })
        }}
      />
      <NumberField
        label="Overlap threshold"
        title="A nucleus overlapping a more probable one by more than this share of the smaller's area is dropped"
        value={model.stardistMasks.nmsThreshold}
        min={STARDIST_MIN_NMS_THRESHOLD}
        max={STARDIST_MAX_THRESHOLD}
        step={0.05}
        onChange={(nmsThreshold) => {
          model.onStardistMasksChange({ nmsThreshold })
        }}
      />
    </div>
  )
}

// A part's name, and what it holds while closed.
function DisclosureSummary({
  name,
  note,
}: {
  readonly name: string
  readonly note: string
}) {
  return (
    <>
      <span>{name}</span>
      <small className="segment-region-part-note">{note}</small>
    </>
  )
}

function SegmentInput({
  model,
  index,
  disabled,
  onInputGone,
}: {
  readonly model: SegmentRegionModel
  readonly index: number
  readonly disabled: boolean
  // Called as the input's only channel is removed: the input goes with it,
  // so the group hands focus on.
  readonly onInputGone: () => void
}) {
  const input = model.inputs[index]
  const groupRef = useRef<HTMLDivElement>(null)
  // A removed channel hands focus to the next `x`; the last channel added,
  // as Add goes, to its `x` (a11y-ui review ISS-185).
  const keepFocus = useKeepFocus((at) =>
    nthOrLast(
      groupRef.current?.querySelectorAll<HTMLElement>('.custom-layer-remove'),
      at,
    ),
  )

  if (input === undefined) return null

  const name = `input ${(index + 1).toString()}`
  const label = (key: string) =>
    model.channelOptions.find((option) => option.key === key)?.label ?? key
  const addable = model.channelOptions.filter(
    (option) => !input.channels.includes(option.key),
  )

  return (
    <div
      ref={groupRef}
      className="segment-region-input"
      role="group"
      aria-label={`Input ${(index + 1).toString()}`}
    >
      <p className="segmentation-cells-title">Input {(index + 1).toString()}</p>
      <ul className="custom-layer-list" aria-label={`Channels of ${name}`}>
        {input.channels.map((key) => (
          <li key={key}>
            <div className="custom-layer-summary">
              <span>{label(key)}</span>
              <button
                type="button"
                className="custom-layer-remove"
                aria-label={`Remove ${label(key)} from ${name}`}
                title={`Remove ${label(key)} from ${name}`}
                disabled={disabled}
                onClick={() => {
                  if (input.channels.length === 1) onInputGone()
                  else keepFocus(input.channels.indexOf(key))
                  model.onRemoveInputChannel(index, key)
                }}
              >
                <CloseIcon />
              </button>
            </div>
          </li>
        ))}
      </ul>
      {addable.length === 0 ? null : (
        <Select<string>
          label={`Add to ${name}`}
          title={`Add a channel to ${name}; its channels are merged after each is normalised`}
          value=""
          disabled={disabled}
          options={[
            { value: '', label: 'Add a channel…' },
            ...addable.map((option) => ({ value: option.key, label: option.label })),
          ]}
          onChange={(key) => {
            if (key === '') return
            keepFocus(input.channels.length)
            model.onAddInputChannel(index, key)
          }}
        />
      )}
      {input.channels.length > 1 ? (
        <Select<InputMerge>
          label={`Merge ${name}`}
          title={`How the channels of ${name} are merged after each is normalised`}
          value={input.merge}
          disabled={disabled}
          options={MERGE_OPTIONS}
          onChange={(merge) => {
            model.onInputMergeChange(index, merge)
          }}
        />
      ) : null}
    </div>
  )
}

function SegmentRunStatusBlock({
  model,
  keepFocus,
}: {
  readonly model: SegmentRegionModel
  readonly keepFocus: KeepFocus
}) {
  const { status } = model

  switch (status.kind) {
    case 'idle':
      return null
    case 'confirm-size':
      return (
        <div className="segmentation-cells-confirm segment-region-question" role="alert">
          <p>
            The region is {status.width.toLocaleString()} ×{' '}
            {status.height.toLocaleString()} px, over {side(REGION_ASK_PIXELS)} ×{' '}
            {side(REGION_ASK_PIXELS)}, and may take minutes. Run?
          </p>
          <ConfirmButtons
            model={model}
            keepFocus={keepFocus}
            confirm="Run"
            confirmTitle="Run on the whole region"
          />
        </div>
      )
    case 'confirm-download':
      return (
        <div className="segmentation-cells-confirm segment-region-question" role="alert">
          <p>
            {SEGMENT_MODELS[model.modelId].name} downloads{' '}
            {modelSize(SEGMENT_MODELS[model.modelId])} once, from Hugging Face, and is
            kept in this browser. Download?
          </p>
          <ConfirmButtons
            model={model}
            keepFocus={keepFocus}
            confirm="Download"
            confirmTitle={`Download ${SEGMENT_MODELS[model.modelId].name} and run it on the region`}
          />
        </div>
      )
    case 'running':
      return (
        <div className="segmentation-cells-progress">
          <p className="segmentation-status">
            {status.detail}
            {status.progress === undefined
              ? '...'
              : ` · ${Math.round(status.progress * 100).toString()}%`}
          </p>
          <button
            type="button"
            className="secondary-action"
            title="Stop the run"
            onFocus={() => {
              // Held while the run lasts, so its end hands focus on.
              keepFocus('result')
            }}
            onClick={() => {
              keepFocus('run')
              model.onCancel()
            }}
          >
            Cancel
          </button>
        </div>
      )
    case 'error':
      return (
        <p className="annotation-import-error" role="alert">
          {status.message}
        </p>
      )
  }
}

function ConfirmButtons({
  model,
  keepFocus,
  confirm,
  confirmTitle,
}: {
  readonly model: SegmentRegionModel
  readonly keepFocus: KeepFocus
  readonly confirm: string
  readonly confirmTitle: string
}) {
  return (
    <div className="roi-action-row">
      <button
        type="button"
        className="secondary-action"
        title={confirmTitle}
        onClick={() => {
          keepFocus('run')
          model.onConfirm()
        }}
      >
        {confirm}
      </button>
      <button
        type="button"
        className="secondary-action"
        title="Do not run"
        onClick={() => {
          keepFocus('run')
          model.onCancel()
        }}
      >
        Cancel
      </button>
    </div>
  )
}

function SegmentPreview({
  model,
  keepFocus,
}: {
  readonly model: SegmentRegionModel
  readonly keepFocus: KeepFocus
}) {
  const { result } = model
  const colorId = useId()

  if (result === null) return null

  return (
    <div className="segment-region-preview" role="group" aria-label="Preview">
      <ul className="custom-layer-list" aria-label="Segmentation preview">
        <li>
          <div className="custom-layer-summary">
            <label className="segment-region-preview-toggle">
              <input
                type="checkbox"
                title="Show or hide the preview's outlines"
                checked={model.previewShown}
                onChange={(event) => {
                  model.onPreviewShownChange(event.currentTarget.checked)
                }}
              />
              <span>{result.previewLabel}</span>
            </label>
            <small>{result.cellCount.toLocaleString()}</small>
            <button
              type="button"
              className="custom-layer-remove"
              aria-label="Remove the preview"
              title="Remove the preview"
              onClick={() => {
                keepFocus('run')
                model.onClearPreview()
              }}
            >
              <CloseIcon />
            </button>
          </div>
        </li>
      </ul>
      {/* Named on screen, as the fields around it are (a11y-ui review
          ISS-191), by its only label: the swatch is not one (ISS-198). */}
      <div className="ui-field">
        <label htmlFor={colorId} className="ui-field-label">
          Preview colour
        </label>
        <span
          className="annotation-color-picker"
          style={{ '--annotation-color': model.previewColor } as CSSProperties}
        >
          <input
            id={colorId}
            className="annotation-color-input"
            type="color"
            title="Preview colour"
            value={model.previewColor}
            onChange={(event) => {
              model.onPreviewColorChange(event.currentTarget.value)
            }}
          />
          <span className="annotation-color-swatch" aria-hidden="true" />
        </span>
      </div>
      <p className="segmentation-status" role="status">
        {result.updating ? 'Computing masks...' : result.summary}
      </p>
      {/* Always there, so the notice is announced when it appears
          (a11y-ui review ISS-187). */}
      <div role="status">
        {result.stale ? (
          <p className="annotation-import-notice">
            The inputs, region, level, normalisation or diameter changed since this run.
            Run again to see them; the thresholds apply now.
          </p>
        ) : null}
      </div>
      <SegmentComparisonBlock model={model} />
      {model.confirmingReplace ? (
        <div className="segmentation-cells-confirm" role="alert">
          <p>Replace the imported segmentation with the preview?</p>
          <div className="roi-action-row">
            <button
              type="button"
              className="secondary-action"
              title="Make the preview the image's segmentation"
              onClick={() => {
                keepFocus('run')
                model.onConfirmReplace()
              }}
            >
              Replace
            </button>
            <button
              type="button"
              className="secondary-action"
              title="Keep the imported segmentation"
              onClick={() => {
                keepFocus('use')
                model.onCancelReplace()
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      <div className="roi-action-row">
        {model.onUseAsSegmentation === null ? null : (
          <button
            type="button"
            className="secondary-action segment-region-use"
            title="Make the preview the image's segmentation, so Measure Cells can measure it"
            onClick={model.onUseAsSegmentation}
          >
            Use as Segmentation
          </button>
        )}
        <button
          type="button"
          className="secondary-action"
          title="Save the preview's label mask at its resolution as a NumPy .npy file"
          disabled={result.updating}
          onClick={model.onDownloadMask}
        >
          Download Mask
        </button>
      </div>
    </div>
  )
}

// The preview matched with the run's own cells or nuclei (plan 45, D21).
function SegmentComparisonBlock({ model }: { readonly model: SegmentRegionModel }) {
  const { comparison, compare } = model

  if (comparison === null || compare === null) return null

  return (
    <div
      className="segment-region-compare"
      role="group"
      aria-label="Compared with the run"
    >
      {model.compareOptions.length > 1 ? (
        <Select<RunOutlineKind>
          label="Compare with"
          title="The run's own outlines the preview is matched with"
          value={compare}
          options={model.compareOptions}
          onChange={model.onCompareChange}
        />
      ) : null}
      <ComparisonLine model={model} compare={compare} />
    </div>
  )
}

function ComparisonLine({
  model,
  compare,
}: {
  readonly model: SegmentRegionModel
  readonly compare: RunOutlineKind
}) {
  const { comparison } = model
  const noun = compare === 'cells' ? 'cells' : 'nuclei'

  if (comparison === null) return null

  if (comparison.kind === 'error') {
    return (
      <p className="annotation-import-error" role="alert">
        Could not read the run&apos;s {noun}: {comparison.message}. {comparison.action}
      </p>
    )
  }

  // One live region from reading to the numbers or the over-limit message,
  // so each is announced as it replaces the last (a11y-ui review ISS-187).
  return (
    <div role="status">
      {comparison.kind === 'reading' ? (
        <p className="segmentation-status">
          Reading the run&apos;s {noun} in the region...
        </p>
      ) : comparison.kind === 'ready' ? (
        <p
          className="segmentation-status"
          title={`Cells pair when their intersection over union (IoU) is at least 0.5. Split: run ${noun} that each hold half or more of two preview cells or more. Merged: preview cells that each hold half or more of two run ${noun} or more.`}
        >
          {agreementSummary(comparison.agreement, compare)}
        </p>
      ) : (
        <p className="annotation-import-notice">
          {overLimitMessage(comparison.count, model.compareLimit, compare)}
        </p>
      )}
    </div>
  )
}
