import { useId, useState, type FormEvent } from 'react'
import { Button, CloseIcon, Segmented, Select, SideBySideIcon } from '../../components/ui'
import { opacityToPercent } from '../../rendering/layerOpacity'
import { MorphologyChannelControls } from '../morphology/MorphologyChannelControls'
import { MorphologyPositionControl } from '../morphology/MorphologyPositionControl'
import { MorphologyTimePointControl } from '../morphology/MorphologyTimePointControl'
import { MorphologyZPlaneControl } from '../morphology/MorphologyZPlaneControl'
import { useMorphologyFrameShown } from '../morphology/morphologyFrame'
import type { CustomImageLayersModel, ImageSectionModel } from './imageSectionModel'

export function ImageOpacityControl({ image }: { readonly image: ImageSectionModel }) {
  const inputId = useId()
  const opacityPercent = opacityToPercent(image.opacity)

  return (
    <div className="layer-opacity-control">
      <div className="layer-opacity-header">
        <label htmlFor={inputId}>Dataset image opacity</label>
        <span>{opacityPercent}%</span>
      </div>
      <input
        id={inputId}
        type="range"
        min="0"
        max="100"
        step="5"
        value={opacityPercent}
        aria-valuetext={`${opacityPercent}%`}
        title="Dataset image opacity"
        onChange={(event) => {
          image.onOpacityPercentChange(event.currentTarget.valueAsNumber)
        }}
      />
    </div>
  )
}

export function ImagePositionControl({ image }: { readonly image: ImageSectionModel }) {
  const frameShown = useMorphologyFrameShown(image.shownFrame, image.frame)

  if (image.positions === undefined) {
    return null
  }

  return (
    <MorphologyPositionControl
      positions={image.positions}
      requestedPosition={image.requestedPosition}
      frameShown={frameShown}
      onPositionChange={image.onPositionChange}
    />
  )
}

// The slide or its macro image, for a slide file that holds both (NDPI), or
// one of a BigDataViewer dataset's images of different sizes. Each opens as a
// dataset of its own, so the choice reloads the dataset.
export function ImageChoiceSelect({ image }: { readonly image: ImageSectionModel }) {
  const model = image.imageChoices

  if (model === null) {
    return null
  }

  return (
    <Select<string>
      className="ui-field--inline"
      label={model.label ?? 'Slide image'}
      title={
        model.title ??
        'Show the slide, or its macro image (a photograph of the whole glass slide). Each opens as a dataset of its own.'
      }
      value={String(model.selected)}
      disabled={model.disabled}
      options={model.choices.map((choice, index) => ({
        value: String(index),
        label: choice.label,
      }))}
      onChange={(value) => {
        model.onChange(Number(value))
      }}
    />
  )
}

export function ImageZPlaneControl({ image }: { readonly image: ImageSectionModel }) {
  const frameShown = useMorphologyFrameShown(image.shownFrame, image.frame)

  if (image.zStack === undefined) {
    return null
  }

  return (
    <MorphologyZPlaneControl
      zStack={image.zStack}
      requestedZPlane={image.requestedZPlane}
      frameShown={frameShown}
      onZPlaneChange={image.onZPlaneChange}
    />
  )
}

export function ImageTimePointControl({ image }: { readonly image: ImageSectionModel }) {
  const frameShown = useMorphologyFrameShown(image.shownFrame, image.frame)

  if (image.timeSeries === undefined) {
    return null
  }

  return (
    <MorphologyTimePointControl
      timeSeries={image.timeSeries}
      requestedTimePoint={image.requestedTimePoint}
      frameShown={frameShown}
      onTimePointChange={image.onTimePointChange}
      playback={image.playback}
    />
  )
}

// 2D or 3D, for a z-stack the 3D view can show.
export function ImageVolumeViewControl({ image }: { readonly image: ImageSectionModel }) {
  const volumeView = image.volumeView

  if (volumeView === null) {
    return null
  }

  return (
    <div className="ui-field ui-field--inline image-volume-view-control">
      <span className="ui-field-label">View</span>
      <Segmented
        title="Show the image one z plane at a time, or the whole z-stack in 3D"
        label="Image view"
        value={volumeView.open ? '3d' : '2d'}
        options={[
          { value: '2d', label: '2D', title: 'Show one z plane at a time' },
          { value: '3d', label: '3D', title: 'Show the whole z-stack in 3D' },
        ]}
        onChange={(value) => {
          volumeView.onOpenChange(value === '3d')
        }}
      />
    </div>
  )
}

// The image again in a panel beside the main view, with channels of its own
// (plan 30-D8).
export function ImageBesideControl({ image }: { readonly image: ImageSectionModel }) {
  const beside = image.beside

  if (beside === null) {
    return null
  }

  return (
    <Button
      variant="ghost"
      className="image-beside-control"
      disabled={beside.full}
      title={
        beside.full
          ? 'Up to three sections can be shown beside the main view; close one first'
          : 'Show this image again in a panel beside the main view, linked to it, to show other channels there'
      }
      onClick={beside.onShow}
    >
      <SideBySideIcon />
      {beside.shown > 0 ? 'Show beside again' : 'Show beside'}
    </Button>
  )
}

export function ImageChannelControls({ image }: { readonly image: ImageSectionModel }) {
  return (
    <MorphologyChannelControls
      channels={image.channels}
      settings={image.channelSettings}
      autoContrastChannelIds={image.autoContrastChannelIds}
      onAutoContrast={image.onAutoContrast}
      onUpdate={image.onUpdateChannel}
      channelSets={image.channelSets}
    />
  )
}

export function CustomImageLayers({
  layers: model,
}: {
  readonly layers: CustomImageLayersModel
}) {
  const customLayerUrlInputId = useId()
  const [customLayerUrl, setCustomLayerUrl] = useState('')
  const trimmedCustomLayerUrl = customLayerUrl.trim()
  const isCustomLayerLoading = model.loadState.status === 'loading'

  async function handleCustomLayerSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (
      !model.loadEnabled ||
      trimmedCustomLayerUrl.length === 0 ||
      isCustomLayerLoading
    ) {
      return
    }

    const loaded = await model.onLoad(trimmedCustomLayerUrl)

    if (loaded) {
      setCustomLayerUrl('')
    }
  }

  return (
    <>
      {model.datasetImages.length === 0 ? null : (
        <div
          className="custom-layer-form dataset-image-layers"
          role="group"
          aria-labelledby={`${customLayerUrlInputId}-store-images`}
        >
          <span id={`${customLayerUrlInputId}-store-images`}>Store images</span>
          <ul>
            {model.datasetImages.map((image) => {
              const added = model.layers.some((layer) => layer.image.url === image.url)

              return (
                <li key={image.url}>
                  <button
                    type="button"
                    className="secondary-action"
                    disabled={!model.loadEnabled || isCustomLayerLoading || added}
                    title={
                      added
                        ? `${image.name} is shown as a layer`
                        : `Show ${image.name} as a layer over the image, placed by the store's transformations`
                    }
                    onClick={() => {
                      void model.onLoad(image.url)
                    }}
                  >
                    {added ? `${image.name} added` : `Add ${image.name}`}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      <form
        className="custom-layer-form"
        aria-label="Add custom image layer"
        onSubmit={(event) => {
          void handleCustomLayerSubmit(event)
        }}
      >
        <label htmlFor={customLayerUrlInputId}>Custom image URL</label>
        <div className="custom-layer-row">
          <input
            id={customLayerUrlInputId}
            type="url"
            name="custom-image-layer-url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.org/image.ome.tif"
            title="Custom image URL"
            value={customLayerUrl}
            disabled={!model.loadEnabled || isCustomLayerLoading}
            onChange={(event) => {
              setCustomLayerUrl(event.currentTarget.value)
            }}
          />
          <button
            type="submit"
            className="secondary-action"
            disabled={
              !model.loadEnabled ||
              isCustomLayerLoading ||
              trimmedCustomLayerUrl.length === 0
            }
            title="Load custom image layer"
          >
            {isCustomLayerLoading ? 'Loading...' : 'Load Layer'}
          </button>
        </div>
      </form>
      {model.layers.length > 0 ? (
        <ul className="custom-layer-list" aria-label="Custom image layers">
          {model.layers.map((layer) => {
            const customOpacityPercent = opacityToPercent(
              model.opacities[layer.image.url] ?? 1,
            )
            const customOpacityInputId = `${customLayerUrlInputId}-${layer.id}-opacity`

            return (
              <li key={layer.id}>
                <div className="custom-layer-summary">
                  <span>{layer.label}</span>
                  <small>
                    {layer.channels.length.toLocaleString()}{' '}
                    {layer.channels.length === 1 ? 'channel' : 'channels'}
                  </small>
                  <button
                    type="button"
                    className="custom-layer-remove"
                    aria-label={`Remove ${layer.label}`}
                    title={`Remove ${layer.label}`}
                    onClick={() => {
                      model.onRemove(layer.id)
                    }}
                  >
                    <CloseIcon />
                  </button>
                </div>
                <div className="layer-opacity-control custom-layer-opacity-control">
                  <div className="layer-opacity-header">
                    <label htmlFor={customOpacityInputId}>{layer.label} opacity</label>
                    <span>{customOpacityPercent}%</span>
                  </div>
                  <input
                    id={customOpacityInputId}
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value={customOpacityPercent}
                    aria-valuetext={`${customOpacityPercent}%`}
                    title={`${layer.label} opacity`}
                    onChange={(event) => {
                      model.onOpacityPercentChange(
                        layer.image.url,
                        event.currentTarget.valueAsNumber,
                      )
                    }}
                  />
                </div>
                {layer.image.zStack === undefined ? null : (
                  <MorphologyZPlaneControl
                    zStack={layer.image.zStack}
                    requestedZPlane={model.requestedZPlanes[layer.id] ?? null}
                    layerLabel={layer.label}
                    onZPlaneChange={(zPlane) => {
                      model.onZPlaneChange(layer.id, zPlane)
                    }}
                  />
                )}
                {layer.image.timeSeries === undefined ? null : (
                  <MorphologyTimePointControl
                    timeSeries={layer.image.timeSeries}
                    requestedTimePoint={model.requestedTimePoints[layer.id] ?? null}
                    layerLabel={layer.label}
                    onTimePointChange={(timePoint) => {
                      model.onTimePointChange(layer.id, timePoint)
                    }}
                  />
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </>
  )
}
