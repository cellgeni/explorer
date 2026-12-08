import { useMemo, type Dispatch, type SetStateAction } from 'react'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { UndoOffer } from '../app-shell/useUndoToast'
import { withChannelSetAt, type ChannelSet } from './channelSets'

// The app's channel sets as the channel lists use them (plan 44): the main
// view's Image section and each panel's Channels popover share one list.
export interface ChannelSetsModel {
  readonly sets: readonly ChannelSet[]
  // Saves a set first in the list, replacing the set of its name.
  readonly onSave: (set: ChannelSet) => void
  // Removes a set, offering Undo.
  readonly onRemove: (id: string) => void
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
