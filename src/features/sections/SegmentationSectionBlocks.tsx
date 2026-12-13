import { useId, useState, type CSSProperties, type FormEvent } from 'react'
import { CloseIcon, Select } from '../../components/ui'
import {
  isLabelSegmentationFormat,
  SEGMENTATION_FILE_ACCEPT,
  SEGMENTATION_FORMAT_LABELS,
  segmentationDisplayName,
  type SegmentationCoordinates,
  type SegmentationFormat,
} from '../../datasets/segmentationSource'
import { CELLS_REFUSE_BYTES } from '../../datasets/segmentedImageModel'
import { opacityToPercent } from '../../rendering/layerOpacity'
import { formatReadSize } from '../plots/plotsPanelModel'
import { formatMicrometersPerPixel } from '../query/cellQueryModel'
import { formatCellImageReadSize } from '../query/cellQueryImage'
import type { SegmentationCellsModel } from '../segmentation/useImageCellsModel'
import { SegmentRegionBlock } from './SegmentRegionBlock'
import type {
  SegmentationSectionModel,
  SegmentationViewStatus,
} from './segmentationSectionModel'

const FORMAT_OPTIONS: readonly {
  readonly value: SegmentationFormat | ''
  readonly label: string
}[] = [
  { value: '', label: 'From the name' },
  ...(Object.entries(SEGMENTATION_FORMAT_LABELS) as [SegmentationFormat, string][]).map(
    ([value, label]) => ({ value, label }),
  ),
]
const COORDINATE_OPTIONS: readonly {
  readonly value: SegmentationCoordinates
  readonly label: string
}[] = [
  { value: 'pixels', label: 'Image pixels' },
  { value: 'micrometers', label: 'Micrometres' },
]

// The imported segmentation, or the form that imports one.
export function SegmentationPanel({
  segmentation,
}: {
  readonly segmentation: SegmentationSectionModel
}) {
  const { state, cells } = segmentation

  return (
    <div className="analysis-section segmentation-section">
      {cells?.kind === 'cells' ? (
        <SegmentationCellsView cells={cells} />
      ) : state.status === 'ready' ? (
        <>
          <SegmentationLayer segmentation={segmentation} />
          {cells === null ? null : <SegmentationCellsBlock cells={cells} />}
        </>
      ) : (
        <SegmentationImportForm segmentation={segmentation} />
      )}
      {cells?.kind === 'cells' || segmentation.segmentRegion === null ? null : (
        <SegmentRegionBlock model={segmentation.segmentRegion} />
      )}
    </div>
  )
}

// Measuring the outlines or a mask's labels into cells (plan 34).
function SegmentationCellsBlock({ cells }: { readonly cells: SegmentationCellsModel }) {
  if (cells.kind === 'cells') return null

  if (cells.kind === 'unavailable') {
    return (
      <div className="segmentation-cells" role="group" aria-label="Cells">
        <p className="segmentation-cells-title">Cells</p>
        <small className="segmentation-hint">{cells.reason}</small>
      </div>
    )
  }

  const measuring = cells.measuring
  const size = cells.read === null ? null : formatCellImageReadSize(cells.read)

  return (
    <div className="segmentation-cells" role="group" aria-label="Cells">
      <p className="segmentation-cells-title">Cells</p>
      {cells.levels.length === 0 ? null : (
        <Select<string>
          label="Resolution"
          title="The pyramid level the channels are measured at, with the read for every channel"
          value={cells.level.toString()}
          disabled={measuring !== null}
          options={cells.levels.map((option) => ({
            value: option.value.toString(),
            label: option.label,
          }))}
          onChange={(value) => {
            cells.onLevelChange(Number(value))
          }}
        />
      )}
      <div className="roi-action-row">
        <button
          type="button"
          className="secondary-action"
          disabled={measuring !== null || cells.decision === 'refuse'}
          title={
            cells.cellsFrom === 'labels'
              ? 'Measure every channel under every label of the mask, so the labels become cells'
              : 'Measure every channel under every outline, so the outlines become cells'
          }
          onClick={cells.onMeasure}
        >
          Measure Cells
        </button>
      </div>
      <small className="segmentation-hint">
        {cells.cellsFrom === 'labels'
          ? 'Each label of the mask becomes a cell'
          : 'Each outline becomes a cell'}{' '}
        with the mean of each channel under it, so Plots, Cell Query, selections and
        Python work on them.{' '}
        {cells.channelCount === 0
          ? `The image has no fluorescence channels, so the cells have their places${cells.cellsFrom === 'labels' ? ' and areas' : ', areas and classes'} only.`
          : `${cells.channelCount.toLocaleString()} ${cells.channelCount === 1 ? 'channel' : 'channels'}.`}
        {cells.skippedChannels === 0
          ? ''
          : ` ${cells.skippedChannels.toLocaleString()} RGB ${cells.skippedChannels === 1 ? 'channel is' : 'channels are'} not measured.`}
      </small>
      {cells.decision === 'refuse' && (cells.refusal !== null || size !== null) ? (
        <p className="annotation-import-error" role="alert">
          {cells.refusal ??
            `Measuring reads ${size ?? ''}, over the ${(CELLS_REFUSE_BYTES / 1024 ** 3).toString()} GiB limit. Choose a coarser level.`}
        </p>
      ) : null}
      {cells.confirming && measuring === null ? (
        <div className="segmentation-cells-confirm" role="alert">
          <p>Measuring reads {size ?? 'the whole level'}. Measure?</p>
          <div className="roi-action-row">
            <button
              type="button"
              className="secondary-action"
              title="Read the level and measure the cells"
              onClick={cells.onConfirm}
            >
              Measure
            </button>
            <button
              type="button"
              className="secondary-action"
              title="Keep the image as it is"
              onClick={cells.onCancelConfirm}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {measuring === null ? null : (
        <div className="segmentation-cells-progress">
          <p className="segmentation-status" role="status">
            Measuring: {measuring.detail}
            {measuring.progress === undefined
              ? '...'
              : ` · ${Math.round(measuring.progress * 100).toString()}%`}
          </p>
          <button
            type="button"
            className="secondary-action"
            title="Stop measuring; the image stays as it is"
            onClick={cells.onCancelMeasuring}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

// The cells view: what was measured, and the way back to the image.
function SegmentationCellsView({
  cells,
}: {
  readonly cells: Extract<SegmentationCellsModel, { kind: 'cells' }>
}) {
  const { summary } = cells

  return (
    <>
      {summary === null ? null : (
        <>
          <ul className="custom-layer-list" aria-label="Segmentation cells">
            <li>
              <div className="custom-layer-summary">
                <span>{summary.segmentationName}</span>
                <small>
                  {summary.cellCount.toLocaleString()} cells ·{' '}
                  {summary.channels.length.toLocaleString()}{' '}
                  {summary.channels.length === 1 ? 'channel' : 'channels'}
                </small>
              </div>
            </li>
          </ul>
          <p className="segmentation-status">
            Measured at level {summary.level.toString()} (
            {formatMicrometersPerPixel(summary.micrometersPerPixel)} µm/px):{' '}
            {formatReadSize(summary.bytes)} read in{' '}
            {(summary.milliseconds / 1000).toFixed(1)} s.
          </p>
          {summary.channelsKept === 0 ? null : (
            <p className="segmentation-status">
              {summary.channelsKept === summary.channels.length
                ? 'Every channel'
                : `${summary.channelsKept.toLocaleString()} of the channels`}{' '}
              came from the measurements this browser kept from an earlier visit.
            </p>
          )}
          {summary.outside === 0 ? null : (
            <p className="annotation-import-notice">
              {summary.outside.toLocaleString()}{' '}
              {summary.outside === 1 ? 'outline lies' : 'outlines lie'} off the image and{' '}
              {summary.outside === 1 ? 'is' : 'are'} left out.
            </p>
          )}
          {summary.renamed === 0 ? null : (
            <p className="annotation-import-notice">
              {summary.renamed.toLocaleString()}{' '}
              {summary.renamed === 1 ? 'outline repeats' : 'outlines repeat'} an ID and{' '}
              {summary.renamed === 1 ? 'is' : 'are'} named with a suffix (-2, -3, ...).
            </p>
          )}
        </>
      )}
      <div className="roi-action-row">
        <button
          type="button"
          className="secondary-action"
          title="Go back to the image and its outlines, without cells"
          onClick={cells.onImageOnly}
        >
          Image Only
        </button>
      </div>
    </>
  )
}

function SegmentationImportForm({
  segmentation,
}: {
  readonly segmentation: SegmentationSectionModel
}) {
  const urlInputId = useId()
  const fileInputId = useId()
  const folderInputId = useId()
  const [url, setUrl] = useState('')
  const [format, setFormat] = useState<SegmentationFormat | ''>('')
  const [coordinates, setCoordinates] = useState<SegmentationCoordinates>('pixels')
  const [inputError, setInputError] = useState<string | null>(null)
  const { state } = segmentation
  const loading = state.status === 'loading'
  const options = { format: format === '' ? null : format, coordinates }
  const labelFormat = format !== '' && isLabelSegmentationFormat(format)

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (loading || url.trim().length === 0) {
      return
    }

    setInputError(segmentation.onLoadUrl(url, options))
  }

  return (
    <>
      <form
        className="custom-layer-form segmentation-import-form"
        aria-label="Import segmentation"
        onSubmit={handleSubmit}
      >
        <label htmlFor={urlInputId}>Segmentation URL</label>
        <div className="custom-layer-row">
          <input
            id={urlInputId}
            type="url"
            name="segmentation-url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.org/cp_masks.tif"
            title="Segmentation URL"
            value={url}
            disabled={loading}
            onChange={(event) => {
              setUrl(event.currentTarget.value)
            }}
          />
          <button
            type="submit"
            className="secondary-action"
            disabled={loading || url.trim().length === 0}
            title="Load segmentation"
          >
            {loading ? 'Loading...' : 'Load'}
          </button>
        </div>
        <div className="segmentation-import-options">
          <Select<SegmentationFormat | ''>
            className="ui-field--inline"
            label="Format"
            title="Segmentation file format"
            value={format}
            disabled={loading}
            options={FORMAT_OPTIONS}
            onChange={setFormat}
          />
          <Select<SegmentationCoordinates>
            className="ui-field--inline"
            label="Coordinates"
            title="Units of polygon coordinates; label masks are placed over the image"
            value={coordinates}
            disabled={loading || labelFormat}
            options={COORDINATE_OPTIONS}
            onChange={setCoordinates}
          />
        </div>
        <div className="roi-action-row">
          <span className="file-action">
            <label
              className="secondary-file-action"
              htmlFor={fileInputId}
              title="Open a segmentation file"
            >
              Open File
            </label>
            <input
              id={fileInputId}
              className="visually-hidden-file"
              type="file"
              accept={SEGMENTATION_FILE_ACCEPT}
              disabled={loading}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''

                if (file !== undefined) {
                  setInputError(segmentation.onLoadFile(file, options))
                }
              }}
            />
          </span>
          <span className="file-action">
            <label
              className="secondary-file-action"
              htmlFor={folderInputId}
              title="Open an OME-Zarr label image's folder"
            >
              Open Folder
            </label>
            <input
              id={folderInputId}
              className="visually-hidden-file"
              type="file"
              // A folder picker in every browser; React has no prop for it.
              {...{ webkitdirectory: '' }}
              disabled={loading}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? [])
                event.currentTarget.value = ''

                if (files.length > 0) {
                  setInputError(segmentation.onLoadFolder(files))
                }
              }}
            />
          </span>
        </div>
        <small className="segmentation-hint">
          A label mask (TIFF, OME-Zarr, or NumPy such as Cellpose’s _seg.npy; 0 is
          background) or polygons (GeoJSON, WKT or CSV with a WKT column, Parquet).
          Outlines only, without a cell table; GeoJSON classes are drawn in their colours.
          Open Folder reads an OME-Zarr label image from disk.
        </small>
      </form>
      {loading ? (
        <p className="segmentation-status" role="status">
          Reading {segmentationDisplayName(state.source)}
          {state.shapeCount === undefined
            ? '...'
            : `: ${state.shapeCount.toLocaleString()} outlines`}
        </p>
      ) : null}
      {inputError !== null || state.status === 'error' ? (
        <p className="annotation-import-error" role="alert">
          {inputError ??
            (state.status === 'error'
              ? `Could not read the segmentation. ${state.message}`
              : '')}
        </p>
      ) : null}
    </>
  )
}

function SegmentationLayer({
  segmentation,
}: {
  readonly segmentation: SegmentationSectionModel
}) {
  const opacityInputId = useId()
  const colorInputId = useId()
  const { state } = segmentation

  if (state.status !== 'ready') {
    return null
  }

  const imported = state.segmentation
  const opacityPercent = opacityToPercent(segmentation.opacity)
  const detail =
    imported.shapeCount === undefined
      ? imported.maskSize === undefined
        ? SEGMENTATION_FORMAT_LABELS[imported.source.format]
        : `${SEGMENTATION_FORMAT_LABELS[imported.source.format]} · ${imported.maskSize.width.toLocaleString()} × ${imported.maskSize.height.toLocaleString()}`
      : `${SEGMENTATION_FORMAT_LABELS[imported.source.format]} · ${imported.shapeCount.toLocaleString()}`

  return (
    <>
      <ul className="custom-layer-list" aria-label="Imported segmentation">
        <li>
          <div className="custom-layer-summary">
            <span title={imported.source.url}>{imported.name}</span>
            <small>{detail}</small>
            <button
              type="button"
              className="custom-layer-remove"
              aria-label={`Remove ${imported.name}`}
              title={`Remove ${imported.name}`}
              onClick={segmentation.onRemove}
            >
              <CloseIcon />
            </button>
          </div>
        </li>
      </ul>
      {imported.warning === undefined ? null : (
        <p className="annotation-import-notice">{imported.warning}</p>
      )}
      {imported.classes === undefined ? null : (
        <ul className="segmentation-class-list" aria-label="Segmentation classes">
          {imported.classes.map((item) => (
            <li key={item.name} title={`${item.name}: ${item.count.toLocaleString()}`}>
              <span
                className="segmentation-class-swatch"
                style={{ '--class-color': item.color } as CSSProperties}
                aria-hidden="true"
              />
              <span className="segmentation-class-name">{item.name}</span>
              <span className="segmentation-class-count">
                {item.count.toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="segmentation-outline-row">
        {/* Named on screen, as the opacity beside it is (a11y-ui review
            ISS-191), by its only label: the swatch is not one (ISS-198). */}
        <div className="ui-field">
          <label htmlFor={colorInputId} className="ui-field-label">
            Outline colour
          </label>
          <span
            className="annotation-color-picker"
            style={{ '--annotation-color': segmentation.outlineColor } as CSSProperties}
          >
            <input
              id={colorInputId}
              className="annotation-color-input"
              type="color"
              title={
                imported.classes === undefined
                  ? 'Outline colour'
                  : 'Outline colour of the outlines without a class'
              }
              value={segmentation.outlineColor}
              onChange={(event) => {
                segmentation.onOutlineColorChange(event.currentTarget.value)
              }}
            />
            <span className="annotation-color-swatch" aria-hidden="true" />
          </span>
        </div>
        <div className="layer-opacity-control">
          <div className="layer-opacity-header">
            <label htmlFor={opacityInputId}>Outline opacity</label>
            <span>{opacityPercent}%</span>
          </div>
          <input
            id={opacityInputId}
            type="range"
            min="0"
            max="100"
            step="5"
            value={opacityPercent}
            aria-valuetext={`${opacityPercent}%`}
            title="Outline opacity"
            onChange={(event) => {
              segmentation.onOpacityPercentChange(event.currentTarget.valueAsNumber)
            }}
          />
        </div>
      </div>
      <SegmentationViewLine view={segmentation.view} show={segmentation.show} />
    </>
  )
}

function SegmentationViewLine({
  view,
  show,
}: {
  readonly view: SegmentationViewStatus
  readonly show: boolean
}) {
  if (!show) {
    return <p className="segmentation-status">Outlines are hidden.</p>
  }

  switch (view.kind) {
    case 'none':
      return null
    case 'loading':
      return (
        <p className="segmentation-status" role="status">
          Reading outlines in view...
        </p>
      )
    case 'drawn':
      return (
        <p className="segmentation-status" role="status">
          {view.count === 0
            ? 'No outlines in view.'
            : `${view.count.toLocaleString()} ${view.count === 1 ? 'outline' : 'outlines'} drawn.`}
        </p>
      )
    case 'zoom-in':
      return (
        <p className="segmentation-status" role="status">
          Zoom in to trace the mask&apos;s outlines.
        </p>
      )
    case 'over-limit':
      return (
        <p className="segmentation-status" role="status">
          Zoom in to draw outlines:{' '}
          {view.count === undefined
            ? 'too many in view'
            : `${view.estimated ? 'about ' : ''}${view.count.toLocaleString()} in view`}
          , over the boundary limit of {view.limit.toLocaleString()}.
        </p>
      )
    case 'error':
      return (
        <p className="annotation-import-error" role="alert">
          {view.message}
        </p>
      )
  }
}
