import { useMemo, type Dispatch, type SetStateAction } from 'react'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { UndoOffer } from '../app-shell/useUndoToast'
import {
  movedChannelSets,
  renamedChannelSets,
  withChannelSetAt,
  withChannelSetChannels,
  type ChannelSet,
} from './channelSets'

// The app's channel sets as the channel lists use them (plan 44): the main
// view's Image section and each panel's Channels popover share one list.
export interface ChannelSetsModel {
  readonly sets: readonly ChannelSet[]
  // Saves a set first in the list, replacing the set of its name.
  readonly onSave: (set: ChannelSet) => void
  // Removes a set, offering Undo.
  readonly onRemove: (id: string) => void
  // Renames a set in its place; false where the name is empty or another
  // set's.
  readonly onRename: (id: string, name: string) => boolean
  // Moves a set a place up (-1) or down (1).
  readonly onMove: (id: string, by: -1 | 1) => void
  // Gives a set other channels.
  readonly onSetChannels: (id: string, channels: readonly string[]) => void
  readonly log: AppendDebugEvent
}

interface UseChannelSetsOptions {
  readonly sets: readonly ChannelSet[]
  readonly setSets: Dispatch<SetStateAction<readonly ChannelSet[]>>
  readonly log: AppendDebugEvent
  readonly offerUndo: (offer: UndoOffer) => void
}

export function useChannelSets({
  sets,
  setSets,
  log,
  offerUndo,
}: UseChannelSetsOptions): ChannelSetsModel {
  return useMemo(
    () => ({
      sets,
      log,
      onSave: (set) => {
        log(`Saved channel set ${set.name}`)
        setSets((current) => [set, ...current.filter((other) => other.id !== set.id)])
      },
      onRename: (id, name) => {
        const renamed = renamedChannelSets(sets, id, name)
        const before = sets.find((set) => set.id === id)

        if (renamed === null || before === undefined) return false
        if (before.name !== name.trim()) {
          log(`Renamed channel set ${before.name} to ${name.trim()}`)
          setSets(renamed)
        }
        return true
      },
      onMove: (id, by) => {
        const moved = sets.find((set) => set.id === id)

        if (moved === undefined) return
        log(`Moved channel set ${moved.name} ${by < 0 ? 'up' : 'down'}`)
        setSets((current) => movedChannelSets(current, id, by))
      },
      onSetChannels: (id, channels) => {
        const changed = sets.find((set) => set.id === id)

        if (changed === undefined) return
        log(
          `Channel set ${changed.name}: ${channels.length.toLocaleString()} ${channels.length === 1 ? 'channel' : 'channels'}`,
        )
        setSets((current) => withChannelSetChannels(current, id, channels))
      },
      onRemove: (id) => {
        const index = sets.findIndex((set) => set.id === id)
        const removed = sets[index]

        setSets((current) => current.filter((set) => set.id !== id))
        if (removed === undefined) return

        log(`Removed channel set ${removed.name}`)
        offerUndo({
          message: `Removed channel set ${removed.name}`,
          undo: () => {
            setSets((current) => withChannelSetAt(current, removed, index))
            log(`Restored channel set ${removed.name}`)
          },
        })
      },
    }),
    [log, offerUndo, sets, setSets],
  )
}
