import { escapeLinkPart, unescapeLinkPart } from '../../data/shareableState'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { DatasetManifestChannelSet } from '../../datasets/datasetManifest'
import { channelMatchesSelector } from './morphologyChannels'

// A named group of image channels, turned on and off together (plan 44). Its
// channels are names (any case) or IDs, as a link's and a manifest's
// `channels` list them; a set holds no colours or windows.
export interface ChannelSet {
  readonly id: string
  readonly name: string
  readonly channels: readonly string[]
}

// What the image's channels show of a set: all on, some, none on, or none
// of its channels in the image.
export type ChannelSetState = 'on' | 'some' | 'off' | 'absent'

export type ChannelSetAction = 'on' | 'off' | 'only'

export interface ChannelSetChange {
  readonly id: string
  readonly enabled: boolean
}

// A set's ID: its name, which no other set has in any case, since saving
// under a saved name replaces that set.
export function channelSetId(name: string): string {
  return `channel-set:${name.toLowerCase()}`
}

// The IDs of the image's channels a set names, in channel order.
export function channelSetMemberIds(
  channels: readonly MorphologyImageChannel[],
  set: ChannelSet,
): readonly string[] {
  return channels
    .filter((channel) =>
      set.channels.some((selector) => channelMatchesSelector(channel, selector)),
    )
    .map((channel) => channel.info.id)
}

export function channelSetState(
  memberIds: readonly string[],
  enabledIds: ReadonlySet<string>,
): ChannelSetState {
  if (memberIds.length === 0) return 'absent'

  const on = memberIds.filter((id) => enabledIds.has(id)).length

  return on === memberIds.length ? 'on' : on === 0 ? 'off' : 'some'
}

// The channels a set's checkbox or Only turns on or off. Ticking turns the
// set's channels on; Only also turns every other channel off. Unticking
// turns off the set's channels except those another ticked set holds, so a
// channel two sets share stays on while the other is shown (44-D5). A set
// with a dash holds none: its channels may be on only through this one.
export function channelSetChanges(
  channels: readonly MorphologyImageChannel[],
  enabledIds: ReadonlySet<string>,
  sets: readonly ChannelSet[],
  set: ChannelSet,
  action: ChannelSetAction,
): readonly ChannelSetChange[] {
  const members = new Set(channelSetMemberIds(channels, set))
  const changes: ChannelSetChange[] = []

  // A set the image has none of changes nothing, Only included.
  if (members.size === 0) return changes

  if (action === 'off') {
    const held = new Set<string>()

    for (const other of sets) {
      if (other.id === set.id) continue

      const otherIds = channelSetMemberIds(channels, other)

      if (channelSetState(otherIds, enabledIds) === 'on') {
        for (const id of otherIds) held.add(id)
      }
    }

    for (const id of members) {
      if (enabledIds.has(id) && !held.has(id)) changes.push({ id, enabled: false })
    }

    return changes
  }

  for (const channel of channels) {
    const id = channel.info.id

    if (members.has(id)) {
      if (!enabledIds.has(id)) changes.push({ id, enabled: true })
    } else if (action === 'only' && enabledIds.has(id)) {
      changes.push({ id, enabled: false })
    }
  }

  return changes
}

// How Save Set lists the channels that are on: each by its name, or by its
// ID when another channel of the image has the same name, so a set saved on
// one section matches the same stains on another.
export function channelSetSelectors(
  channels: readonly MorphologyImageChannel[],
  enabledIds: ReadonlySet<string>,
): readonly string[] {
  const nameCounts = new Map<string, number>()

  for (const channel of channels) {
    const name = channel.info.name.toLowerCase()
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  }

  return channels
    .filter((channel) => enabledIds.has(channel.info.id))
    .map((channel) =>
      (nameCounts.get(channel.info.name.toLowerCase()) ?? 0) > 1 ||
      channel.info.name.trim() === ''
        ? channel.info.id
        : channel.info.name,
    )
}

export function defaultChannelSetName(names: readonly string[]): string {
  if (names.length === 0) {
    return 'Channels'
  }

  if (names.length <= 3) {
    return names.join(', ')
  }

  return `${names.slice(0, 3).join(', ')} +${(names.length - 3).toLocaleString()}`
}

// The name Save Set gives a set when none is typed: the first channel names,
// numbered ("CD3, CD8, CD45 +2 (2)") where a saved set of other channels has
// it, since saving under a saved name replaces that set.
export function unnamedChannelSetName(
  names: readonly string[],
  selectors: readonly string[],
  savedSets: readonly ChannelSet[],
): string {
  const base = defaultChannelSetName(names)

  for (let number = 1; ; number += 1) {
    const name = number === 1 ? base : `${base} (${number.toLocaleString()})`
    const taken = savedSets.find((set) => set.id === channelSetId(name))

    if (taken === undefined || sameChannels(taken.channels, selectors)) {
      return name
    }
  }
}

// The sets with one renamed, keeping its place; null for an empty name or
// one another set has (any case), as no two sets share a name.
export function renamedChannelSets(
  sets: readonly ChannelSet[],
  id: string,
  name: string,
): readonly ChannelSet[] | null {
  const trimmed = name.trim()
  const nextId = channelSetId(trimmed)

  if (trimmed === '' || sets.some((set) => set.id === nextId && set.id !== id)) {
    return null
  }

  return sets.map((set) => (set.id === id ? { ...set, id: nextId, name: trimmed } : set))
}

// The sets with one moved a place up (-1) or down (1); at the end it stays.
export function movedChannelSets(
  sets: readonly ChannelSet[],
  id: string,
  by: -1 | 1,
): readonly ChannelSet[] {
  const index = sets.findIndex((set) => set.id === id)
  const to = index + by
  const moving = sets[index]

  if (moving === undefined || to < 0 || to >= sets.length) {
    return sets
  }

  const rest = sets.filter((set) => set.id !== id)
  return [...rest.slice(0, to), moving, ...rest.slice(to)]
}

// The sets with one holding other channels, such as those now on.
export function withChannelSetChannels(
  sets: readonly ChannelSet[],
  id: string,
  channels: readonly string[],
): readonly ChannelSet[] {
  return sets.map((set) => (set.id === id ? { ...set, channels } : set))
}

export function sameChannels(a: readonly string[], b: readonly string[]): boolean {
  const wanted = new Set(b.map((selector) => selector.toLowerCase()))

  return (
    a.length === wanted.size && a.every((selector) => wanted.has(selector.toLowerCase()))
  )
}

// A removed set put back at its old place. A set saved since under the same
// name wins.
export function withChannelSetAt(
  sets: readonly ChannelSet[],
  set: ChannelSet,
  index: number,
): readonly ChannelSet[] {
  if (sets.some((candidate) => candidate.id === set.id)) {
    return sets
  }

  const at = Math.min(Math.max(index, 0), sets.length)
  return [...sets.slice(0, at), set, ...sets.slice(at)]
}

// `channelSets=`: the sets in their listed order, joined by `;`, each
// `name|channels` with the channels joined by `,`. `%`, `;`, `|` and `,`
// inside a name or channel are written as `%25`, `%3B`, `%7C` and `%2C`.
// Empty for no sets, which a link writes only to drop a manifest's.
export function formatChannelSetsLink(sets: readonly ChannelSet[]): string {
  return sets
    .map((set) =>
      [escapeLinkPart(set.name), set.channels.map(escapeLinkPart).join(',')].join('|'),
    )
    .join(';')
}

// The sets a link names. A set without a name or channels is dropped, as is
// a later one under a name already read.
export function parseChannelSetsLink(value: string | undefined): readonly ChannelSet[] {
  if (value === undefined || value === '') return []

  return uniqueChannelSets(
    value.split(';').map((part) => {
      const [rawName = '', rawChannels = ''] = part.split('|')

      return {
        name: unescapeLinkPart(rawName),
        channels: rawChannels.split(',').map(unescapeLinkPart),
      }
    }),
  )
}

// A manifest's or collection's sets, the collection's replacing the
// manifest's of the same name (any case), after the manifest's others.
export function mergeChannelSetDefaults(
  manifest: readonly DatasetManifestChannelSet[] | undefined,
  collection: readonly DatasetManifestChannelSet[] | undefined,
): readonly DatasetManifestChannelSet[] | undefined {
  if (manifest === undefined || collection === undefined) {
    return collection ?? manifest
  }

  const collectionNames = new Set(collection.map((set) => set.name.toLowerCase()))

  return [
    ...manifest.filter((set) => !collectionNames.has(set.name.toLowerCase())),
    ...collection,
  ]
}

export function manifestChannelSets(
  sets: readonly DatasetManifestChannelSet[],
): readonly ChannelSet[] {
  return uniqueChannelSets(sets)
}

function uniqueChannelSets(
  sets: readonly { readonly name: string; readonly channels: readonly string[] }[],
): readonly ChannelSet[] {
  const result: ChannelSet[] = []
  const ids = new Set<string>()

  for (const set of sets) {
    const name = set.name.trim()
    const channels = set.channels
      .map((channel) => channel.trim())
      .filter((channel) => channel !== '')
    const id = channelSetId(name)

    if (name === '' || channels.length === 0 || ids.has(id)) continue

    ids.add(id)
    result.push({ id, name, channels })
  }

  return result
}

// The channels each set names that the image lacks, as "Immune: CD99", for
// the log.
export function unmatchedChannelSetChannels(
  channels: readonly MorphologyImageChannel[],
  sets: readonly ChannelSet[],
): readonly string[] {
  return sets.flatMap((set) => {
    const unmatched = set.channels.filter(
      (selector) =>
        !channels.some((channel) => channelMatchesSelector(channel, selector)),
    )

    return unmatched.length === 0 ? [] : [`${set.name}: ${unmatched.join(', ')}`]
  })
}
