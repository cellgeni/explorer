import { useState } from 'react'
import { Checkbox } from '../../components/ui'
import { ChannelSetControls } from './ChannelSetControls'
import { needsAutoContrastOnEnable } from './morphologyChannels'
import type { ChannelHistogram } from '../../data/morphologyContrast'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { MorphologyChannelSetting } from './morphologyChannels'
import type { ChannelSetsModel } from './useChannelSets'

const EMPTY_HISTOGRAM_BINS = Array.from({ length: 32 }, () => 0)

// Lists this long get a name search and an active-only filter.
export const CHANNEL_FILTER_MIN_COUNT = 8

// Lists this long get the channel sets (plan 44).
export const CHANNEL_SETS_MIN_COUNT = 2

interface MorphologyChannelControlsProps {
  readonly autoContrastChannelIds: readonly string[]
  readonly channels: readonly MorphologyImageChannel[]
  readonly onAutoContrast: (channel: MorphologyImageChannel) => void
  readonly settings: readonly MorphologyChannelSetting[]
  readonly onUpdate: (
    id: string,
    patch: Partial<Omit<MorphologyChannelSetting, 'id'>>,
  ) => void
  // The app's channel sets; without them, the list has none.
  readonly channelSets?: ChannelSetsModel | null | undefined
}

export function MorphologyChannelControls({
  autoContrastChannelIds,
  channels,
  onAutoContrast,
  settings,
  onUpdate,
  channelSets = null,
}: MorphologyChannelControlsProps) {
  const [search, setSearch] = useState('')
  const [activeOnly, setActiveOnly] = useState(false)

  if (channels.length === 0) {
    return null
  }

  const settingsById = new Map(settings.map((setting) => [setting.id, setting]))
  const isFilterable = channels.length >= CHANNEL_FILTER_MIN_COUNT
  const query = search.trim().toLowerCase()
  const visibleChannels = isFilterable
    ? channels.filter(
        (channel) =>
          (!activeOnly || settingsById.get(channel.info.id)?.enabled === true) &&
          channel.info.name.toLowerCase().includes(query),
      )
    : channels
  const activeCount = channels.filter(
    (channel) => settingsById.get(channel.info.id)?.enabled === true,
  ).length

  return (
    <div className="channel-controls" aria-label="Image channels">
      {channelSets === null || channels.length < CHANNEL_SETS_MIN_COUNT ? null : (
        <ChannelSetControls
          model={channelSets}
          channels={channels}
          settings={settings}
          autoContrastChannelIds={autoContrastChannelIds}
          onAutoContrast={onAutoContrast}
          onUpdate={onUpdate}
        />
      )}
      {isFilterable ? (
        <div className="channel-filter">
          <input
            type="search"
            aria-label="Search channels"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search channels"
            title="Search channels by name"
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value)
            }}
          />
          <div className="channel-filter-row">
            <Checkbox
              title="Show only the channels that are on"
              label={`Active only (${activeCount.toLocaleString()})`}
              checked={activeOnly}
              onChange={setActiveOnly}
            />
            <span className="channel-filter-count" aria-live="polite">
              {visibleChannels.length === channels.length
                ? `${channels.length.toLocaleString()} channels`
                : `${visibleChannels.length.toLocaleString()} of ${channels.length.toLocaleString()}`}
            </span>
          </div>
        </div>
      ) : null}
      {visibleChannels.length === 0 ? (
        <span className="option-empty">
          {channelFilterEmptyMessage(search.trim(), activeOnly)}
        </span>
      ) : null}
      {visibleChannels.map((channel) => {
        const setting = settingsById.get(channel.info.id)
        const color = setting?.color ?? channel.info.color
        const contrastMin = setting?.contrastMin ?? channel.info.contrast.min
        const contrastMax = setting?.contrastMax ?? channel.info.contrast.max
        const isAutoContrastLoading = autoContrastChannelIds.includes(channel.info.id)
        const histogram = setting?.histogram
        const isTrueColor = (channel.info.samplesPerPixel ?? 1) > 1

        return (
          <div className="channel-control" key={channel.info.id}>
            <label className="channel-toggle">
              <input
                type="checkbox"
                checked={setting?.enabled ?? false}
                title={`Toggle ${channel.info.name} channel`}
                onChange={(event) => {
                  const enabled = event.currentTarget.checked
                  onUpdate(channel.info.id, { enabled })

                  if (
                    enabled &&
                    !isAutoContrastLoading &&
                    needsAutoContrastOnEnable(channel, setting)
                  ) {
                    onAutoContrast(channel)
                  }
                }}
              />
              <span>{channel.info.name}</span>
            </label>
            {isTrueColor ? null : (
              <input
                className="channel-color"
                type="color"
                aria-label={`${channel.info.name} color`}
                value={rgbToHex(color)}
                title={`${channel.info.name} color`}
                onChange={(event) => {
                  onUpdate(channel.info.id, {
                    color: hexToRgb(event.currentTarget.value),
                  })
                }}
              />
            )}
            <button
              className="channel-auto-button"
              type="button"
              aria-label={`${channel.info.name} auto contrast`}
              disabled={isAutoContrastLoading}
              title={`${channel.info.name} auto contrast`}
              onClick={() => {
                onAutoContrast(channel)
              }}
            >
              {isAutoContrastLoading ? '...' : 'Auto'}
            </button>
            <div className="channel-contrast">
              <input
                type="number"
                inputMode="numeric"
                aria-label={`${channel.info.name} minimum`}
                value={contrastMin}
                title={`${channel.info.name} minimum contrast`}
                onChange={(event) => {
                  onUpdate(channel.info.id, {
                    contrastMin: event.currentTarget.valueAsNumber,
                  })
                }}
              />
              <input
                type="number"
                inputMode="numeric"
                aria-label={`${channel.info.name} maximum`}
                value={contrastMax}
                title={`${channel.info.name} maximum contrast`}
                onChange={(event) => {
                  onUpdate(channel.info.id, {
                    contrastMax: event.currentTarget.valueAsNumber,
                  })
                }}
              />
            </div>
            <ChannelHistogramView histogram={histogram} label={channel.info.name} />
          </div>
        )
      })}
    </div>
  )
}

function channelFilterEmptyMessage(search: string, activeOnly: boolean): string {
  if (search === '') {
    return 'No channels are on'
  }

  return activeOnly
    ? `No active channels match "${search}"`
    : `No channels match "${search}"`
}

function ChannelHistogramView({
  histogram,
  label,
}: {
  readonly histogram: ChannelHistogram | undefined
  readonly label: string
}) {
  const bins = histogram?.bins ?? EMPTY_HISTOGRAM_BINS
  const maxCount = histogram?.maxCount ?? 1

  return (
    <div
      className="channel-histogram"
      role="img"
      aria-label={`${label} histogram`}
      title={
        histogram === undefined
          ? `${label} histogram`
          : `${label} histogram, ${histogram.sampleCount.toLocaleString()} samples`
      }
    >
      {bins.map((count, index) => (
        <span
          className="channel-histogram-bar"
          key={index}
          style={{ transform: `scaleY(${Math.max(0.04, count / maxCount)})` }}
        />
      ))}
    </div>
  )
}

function rgbToHex(color: readonly [number, number, number]): string {
  return `#${color.map((channel) => clampColorChannel(channel).toString(16).padStart(2, '0')).join('')}`
}

function hexToRgb(value: string): readonly [number, number, number] {
  const normalized = value.trim().replace(/^#/, '')

  if (!/^[\da-f]{6}$/i.test(normalized)) {
    return [255, 255, 255]
  }

  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
  ]
}

function clampColorChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}
