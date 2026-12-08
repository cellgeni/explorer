import { useId, useState } from 'react'
import { Checkbox } from '../../components/ui'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import {
  channelMatchesSelector,
  needsAutoContrastOnEnable,
  type MorphologyChannelSetting,
} from './morphologyChannels'
import {
  channelSetChanges,
  channelSetId,
  channelSetMemberIds,
  channelSetSelectors,
  channelSetState,
  unnamedChannelSetName,
  type ChannelSet,
  type ChannelSetAction,
} from './channelSets'
import type { ChannelSetsModel } from './useChannelSets'

interface ChannelSetControlsProps {
  readonly model: ChannelSetsModel
  readonly channels: readonly MorphologyImageChannel[]
  readonly settings: readonly MorphologyChannelSetting[]
  readonly autoContrastChannelIds: readonly string[]
  readonly onAutoContrast: (channel: MorphologyImageChannel) => void
  readonly onUpdate: (
    id: string,
    patch: Partial<Omit<MorphologyChannelSetting, 'id'>>,
  ) => void
}

// The channel sets over an image's channel list (plan 44): a checkbox per
// set, Only, remove, and Save Set for the channels that are on.
export function ChannelSetControls({
  model,
  channels,
  settings,
  autoContrastChannelIds,
  onAutoContrast,
  onUpdate,
}: ChannelSetControlsProps) {
  const titleId = useId()
  const nameInputId = useId()
  const [name, setName] = useState('')
  const settingsById = new Map(settings.map((setting) => [setting.id, setting]))
  const enabledIds = new Set(
    settings.filter((setting) => setting.enabled).map((setting) => setting.id),
  )
  const selectors = channelSetSelectors(channels, enabledIds)
  const enabledNames = channels
    .filter((channel) => enabledIds.has(channel.info.id))
    .map((channel) => channel.info.name)
  const unnamedName = unnamedChannelSetName(enabledNames, selectors, model.sets)

  const apply = (set: ChannelSet, action: ChannelSetAction) => {
    const changes = channelSetChanges(channels, enabledIds, model.sets, set, action)

    if (changes.length === 0) return

    const turnedOn = changes.filter((change) => change.enabled).length
    const turnedOff = changes.length - turnedOn
    model.log(
      `${action === 'only' ? 'Only channel set' : 'Channel set'} ${set.name}: ${[
        turnedOn > 0 ? `${turnedOn.toLocaleString()} on` : null,
        turnedOff > 0 ? `${turnedOff.toLocaleString()} off` : null,
      ]
        .filter((part) => part !== null)
        .join(', ')}`,
    )

    for (const change of changes) {
      onUpdate(change.id, { enabled: change.enabled })

      const channel = channels.find((candidate) => candidate.info.id === change.id)

      if (
        change.enabled &&
        channel !== undefined &&
        !autoContrastChannelIds.includes(change.id) &&
        needsAutoContrastOnEnable(channel, settingsById.get(change.id))
      ) {
        onAutoContrast(channel)
      }
    }
  }

  return (
    <div className="channel-sets" role="group" aria-labelledby={titleId}>
      <span className="channel-sets-title" id={titleId}>
        Channel sets
      </span>
      {model.sets.length === 0 ? null : (
        <div className="channel-set-list">
          {model.sets.map((set) => {
            const memberIds = channelSetMemberIds(channels, set)
            const state = channelSetState(memberIds, enabledIds)
            const absent = state === 'absent'
            const missing = set.channels.filter(
              (selector) =>
                !channels.some((channel) => channelMatchesSelector(channel, selector)),
            )
            const memberNames = channels
              .filter((channel) => memberIds.includes(channel.info.id))
              .map((channel) => channel.info.name)
            const onlyChanges = channelSetChanges(
              channels,
              enabledIds,
              model.sets,
              set,
              'only',
            )

            return (
              <div className="channel-set-row" key={set.id}>
                <Checkbox
                  className="channel-set-toggle"
                  title={channelSetTitle(set, state, memberNames, missing)}
                  label={set.name}
                  checked={state === 'on'}
                  indeterminate={state === 'some'}
                  disabled={absent}
                  onChange={(checked) => {
                    apply(set, checked ? 'on' : 'off')
                  }}
                />
                <small className="channel-set-count">
                  {absent
                    ? 'None here'
                    : missing.length === 0
                      ? `${memberIds.length.toLocaleString()} ${memberIds.length === 1 ? 'channel' : 'channels'}`
                      : `${memberIds.length.toLocaleString()} of ${set.channels.length.toLocaleString()}`}
                </small>
                <button
                  type="button"
                  className="channel-set-only"
                  aria-label={`Show only ${set.name}`}
                  title={
                    absent
                      ? `This image has none of ${set.name}'s channels`
                      : onlyChanges.length === 0
                        ? `Only ${set.name}'s channels are on`
                        : `Turn on ${set.name}'s channels and turn every other channel off`
                  }
                  disabled={onlyChanges.length === 0}
                  onClick={() => {
                    apply(set, 'only')
                  }}
                >
                  Only
                </button>
                <button
                  type="button"
                  className="channel-set-remove"
                  aria-label={`Remove ${set.name}`}
                  title={`Remove ${set.name}`}
                  onClick={() => {
                    model.onRemove(set.id)
                  }}
                >
                  x
                </button>
              </div>
            )
          })}
        </div>
      )}
      <form
        className="channel-set-save"
        aria-label="Save channel set"
        onSubmit={(event) => {
          event.preventDefault()

          if (selectors.length === 0) return

          // Unnamed, it does not replace a saved set of other channels.
          const savedName = name.trim() || unnamedName
          model.onSave({
            id: channelSetId(savedName),
            name: savedName,
            channels: selectors,
          })
          setName('')
        }}
      >
        <label className="visually-hidden" htmlFor={nameInputId}>
          Channel set name
        </label>
        <input
          id={nameInputId}
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={name}
          placeholder={unnamedName}
          title="Channel set name"
          onChange={(event) => {
            setName(event.currentTarget.value)
          }}
        />
        <button
          type="submit"
          disabled={selectors.length === 0}
          title={
            selectors.length === 0
              ? 'Turn channels on to save them as a set'
              : 'Save the channels that are on as a set'
          }
        >
          Save Set
        </button>
      </form>
    </div>
  )
}

function channelSetTitle(
  set: ChannelSet,
  state: ReturnType<typeof channelSetState>,
  memberNames: readonly string[],
  missing: readonly string[],
): string {
  const notHere = missing.length === 0 ? '' : `; not in this image: ${missing.join(', ')}`

  if (state === 'absent') {
    return `This image has none of ${set.name}'s channels${notHere}`
  }

  const action =
    state === 'on' ? `Turn ${set.name}'s channels off` : `Turn ${set.name}'s channels on`

  return `${action}: ${memberNames.join(', ')}${notHere}`
}
