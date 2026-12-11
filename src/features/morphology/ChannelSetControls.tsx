import { useId, useState, type KeyboardEvent } from 'react'
import { Checkbox, IconButton, PencilIcon } from '../../components/ui'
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
  sameChannels,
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
// set, Only, Edit (name, place and channels), remove, and Save Set for the
// channels that are on.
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
  // The set whose Edit strip is open.
  const [editing, setEditing] = useState<string | null>(null)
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
          {model.sets.map((set, index) => {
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

            const editOpen = editing === set.id

            return (
              <div className="channel-set-item" key={set.id}>
                <div className="channel-set-row">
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
                  <IconButton
                    title={`Edit ${set.name}: its name, place and channels`}
                    icon={<PencilIcon />}
                    variant="ghost"
                    className="channel-set-edit-button"
                    aria-expanded={editOpen}
                    onClick={() => {
                      setEditing(editOpen ? null : set.id)
                    }}
                  />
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
                {editOpen ? (
                  <ChannelSetEditor
                    set={set}
                    first={index === 0}
                    last={index === model.sets.length - 1}
                    channelsOn={selectors}
                    model={model}
                    onDone={() => {
                      setEditing(null)
                    }}
                  />
                ) : null}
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

// A set's Edit strip: its name, its place in the list, and its channels,
// which take those on. Enter or Done keeps the name typed; Esc closes the
// strip without it.
function ChannelSetEditor({
  set,
  first,
  last,
  channelsOn,
  model,
  onDone,
}: {
  readonly set: ChannelSet
  readonly first: boolean
  readonly last: boolean
  readonly channelsOn: readonly string[]
  readonly model: ChannelSetsModel
  readonly onDone: () => void
}) {
  const nameId = useId()
  const errorId = useId()
  const [draft, setDraft] = useState(set.name)
  const [error, setError] = useState<string | null>(null)
  const sameAsOn = sameChannels(set.channels, channelsOn)

  const finish = () => {
    if (!model.onRename(set.id, draft)) {
      setError(
        draft.trim() === ''
          ? 'A set needs a name.'
          : `Another set is named ${draft.trim()}.`,
      )
      return
    }
    onDone()
  }

  return (
    <form
      className="channel-set-edit"
      aria-label={`Edit ${set.name}`}
      onSubmit={(event) => {
        event.preventDefault()
        finish()
      }}
      onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
        if (event.key !== 'Escape') return
        // Esc here closes the strip, not the drawer or popover around it.
        event.preventDefault()
        event.stopPropagation()
        onDone()
      }}
    >
      <label htmlFor={nameId}>Name</label>
      <input
        id={nameId}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={draft}
        title={`The name of ${set.name}`}
        aria-invalid={error === null ? undefined : true}
        aria-describedby={error === null ? undefined : errorId}
        onChange={(event) => {
          setDraft(event.currentTarget.value)
          setError(null)
        }}
      />
      <div className="channel-set-edit-actions">
        <button
          type="button"
          title={first ? `${set.name} is first` : `Move ${set.name} up the list`}
          disabled={first}
          onClick={() => {
            model.onMove(set.id, -1)
          }}
        >
          Move Up
        </button>
        <button
          type="button"
          title={last ? `${set.name} is last` : `Move ${set.name} down the list`}
          disabled={last}
          onClick={() => {
            model.onMove(set.id, 1)
          }}
        >
          Move Down
        </button>
        <button
          type="button"
          title={
            channelsOn.length === 0
              ? 'Turn channels on to give them to the set'
              : sameAsOn
                ? `${set.name} holds the channels that are on`
                : `Make ${set.name} the channels that are on: ${channelsOn.join(', ')}`
          }
          disabled={channelsOn.length === 0 || sameAsOn}
          onClick={() => {
            model.onSetChannels(set.id, channelsOn)
          }}
        >
          Use Channels On
        </button>
        <button
          type="submit"
          title={`Keep the name and close the editing of ${set.name}`}
        >
          Done
        </button>
      </div>
      <small id={errorId} className="ui-field-message is-error" aria-live="polite">
        {error ?? ''}
      </small>
    </form>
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
