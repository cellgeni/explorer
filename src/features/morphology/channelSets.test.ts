import { describe, expect, it } from 'vitest'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import {
  channelSetChanges,
  channelSetId,
  channelSetMemberIds,
  channelSetSelectors,
  channelSetState,
  defaultChannelSetName,
  formatChannelSetsLink,
  manifestChannelSets,
  mergeChannelSetDefaults,
  movedChannelSets,
  parseChannelSetsLink,
  renamedChannelSets,
  withChannelSetChannels,
  unmatchedChannelSetChannels,
  unnamedChannelSetName,
  withChannelSetAt,
  type ChannelSet,
} from './channelSets'

function channel(index: number, name: string): MorphologyImageChannel {
  return {
    info: {
      id: `Channel:${index.toString()}`,
      index,
      name,
      color: [255, 255, 255],
      contrast: { min: 0, max: 255 },
    },
    loader: {} as MorphologyImageChannel['loader'],
  }
}

function set(name: string, channels: readonly string[]): ChannelSet {
  return { id: channelSetId(name), name, channels }
}

// ch1…ch9 as in the request: tissue (1, 3, 5), immune (2, 3, 4),
// macrophage (1, 9).
const channels = Array.from({ length: 9 }, (_, index) => channel(index, `ch${index + 1}`))
const tissue = set('Tissue structure', ['ch1', 'ch3', 'ch5'])
const immune = set('Immune', ['ch2', 'ch3', 'ch4'])
const macrophage = set('Macrophage', ['ch1', 'ch9'])
const sets = [tissue, immune, macrophage]

function ids(...numbers: readonly number[]): Set<string> {
  return new Set(numbers.map((number) => `Channel:${(number - 1).toString()}`))
}

function changed(
  enabled: ReadonlySet<string>,
  target: ChannelSet,
  action: 'on' | 'off' | 'only',
) {
  return channelSetChanges(channels, enabled, sets, target, action).map(
    (change) => `${change.enabled ? '+' : '-'}${change.id}`,
  )
}

describe('channel sets', () => {
  it('matches channels by ID or by name in any case, in channel order', () => {
    expect(
      channelSetMemberIds(channels, set('Mixed', ['CH5', 'Channel:0', 'missing'])),
    ).toEqual(['Channel:0', 'Channel:4'])
  })

  it('says whether a set is on, partly on, off or not in the image', () => {
    const members = channelSetMemberIds(channels, tissue)

    expect(channelSetState(members, ids(1, 3, 5, 7))).toBe('on')
    expect(channelSetState(members, ids(3))).toBe('some')
    expect(channelSetState(members, ids(2))).toBe('off')
    expect(
      channelSetState(channelSetMemberIds(channels, set('X', ['CD99'])), ids(1)),
    ).toBe('absent')
  })

  it('turns a set on without touching other channels', () => {
    expect(changed(ids(3, 7), tissue, 'on')).toEqual(['+Channel:0', '+Channel:4'])
  })

  it('keeps on a channel another ticked set holds when one is turned off', () => {
    // Tissue and Immune both on: ch3 stays, as Immune is still shown.
    expect(changed(ids(1, 2, 3, 4, 5), tissue, 'off')).toEqual([
      '-Channel:0',
      '-Channel:4',
    ])
    // Macrophage (1, 9) on too: ch1 stays as well.
    expect(changed(ids(1, 2, 3, 4, 5, 9), tissue, 'off')).toEqual(['-Channel:4'])
  })

  it('does not let a partly shown set hold its channels', () => {
    // Only Tissue is on, so Immune shows a dash through ch3 alone.
    expect(changed(ids(1, 3, 5), tissue, 'off')).toEqual([
      '-Channel:0',
      '-Channel:2',
      '-Channel:4',
    ])
  })

  it('turns every other channel off for Only', () => {
    expect(changed(ids(1, 7), immune, 'only')).toEqual([
      '-Channel:0',
      '+Channel:1',
      '+Channel:2',
      '+Channel:3',
      '-Channel:6',
    ])
    expect(changed(ids(2, 3, 4), immune, 'only')).toEqual([])
    // A set the image has none of leaves the channels as they are.
    expect(
      channelSetChanges(channels, ids(1, 2), sets, set('Elsewhere', ['CD99']), 'only'),
    ).toEqual([])
  })

  it('saves channels by name, or by ID where two channels share a name', () => {
    const cycles = [channel(0, 'DAPI'), channel(1, 'CD3'), channel(2, 'dapi')]

    expect(
      channelSetSelectors(cycles, new Set(['Channel:0', 'Channel:1', 'Channel:2'])),
    ).toEqual(['Channel:0', 'CD3', 'Channel:2'])
    expect(channelSetSelectors(channels, ids(9, 2))).toEqual(['ch2', 'ch9'])
  })

  it('names an unnamed set after its first channels, numbered when taken', () => {
    expect(defaultChannelSetName([])).toBe('Channels')
    expect(defaultChannelSetName(['CD3', 'CD8'])).toBe('CD3, CD8')
    expect(defaultChannelSetName(['CD3', 'CD8', 'CD45', 'CD4', 'FOXP3'])).toBe(
      'CD3, CD8, CD45 +2',
    )

    const saved = [set('CD3, CD8', ['CD3', 'CD8'])]
    expect(unnamedChannelSetName(['CD3', 'CD8'], ['cd8', 'CD3'], saved)).toBe('CD3, CD8')
    expect(unnamedChannelSetName(['CD3', 'CD8'], ['Channel:1', 'CD8'], saved)).toBe(
      'CD3, CD8 (2)',
    )
  })

  it('puts a removed set back at its place unless one of its name was saved', () => {
    expect(withChannelSetAt([tissue, macrophage], immune, 1)).toEqual(sets)
    expect(withChannelSetAt([tissue], immune, 5)).toEqual([tissue, immune])

    const resaved = set('IMMUNE', ['ch2'])
    expect(withChannelSetAt([resaved], immune, 0)).toEqual([resaved])
  })

  it('writes and reads the link, escaping names and channels', () => {
    const odd = set('A|B; C', ['x,y', '100%'])
    const link = formatChannelSetsLink([immune, odd])

    expect(link).toBe('Immune|ch2,ch3,ch4;A%7CB%3B C|x%2Cy,100%25')
    expect(parseChannelSetsLink(link)).toEqual([immune, odd])
    expect(formatChannelSetsLink([])).toBe('')
    expect(parseChannelSetsLink('')).toEqual([])
    expect(parseChannelSetsLink(undefined)).toEqual([])
  })

  it('drops link sets without a name or channels, and later repeats', () => {
    expect(
      parseChannelSetsLink('|ch1;Empty|;Immune|ch2;immune|ch9; Spaced |ch1, ,'),
    ).toEqual([set('Immune', ['ch2']), set('Spaced', ['ch1'])])
  })

  it("puts a collection's sets over the manifest's of the same name", () => {
    const manifest = [
      { name: 'Tissue', channels: ['ch1'] },
      { name: 'Immune', channels: ['ch2'] },
    ]
    const collection = [
      { name: 'immune', channels: ['ch3'] },
      { name: 'Stroma', channels: ['ch4'] },
    ]

    expect(mergeChannelSetDefaults(manifest, collection)).toEqual([
      { name: 'Tissue', channels: ['ch1'] },
      { name: 'immune', channels: ['ch3'] },
      { name: 'Stroma', channels: ['ch4'] },
    ])
    expect(mergeChannelSetDefaults(manifest, undefined)).toBe(manifest)
    expect(mergeChannelSetDefaults(undefined, collection)).toBe(collection)
    expect(manifestChannelSets(manifest)).toEqual([
      set('Tissue', ['ch1']),
      set('Immune', ['ch2']),
    ])
  })

  it('lists the channels a set names that the image lacks', () => {
    expect(
      unmatchedChannelSetChannels(channels, [
        tissue,
        set('Immune', ['ch2', 'CD99', 'CD45']),
      ]),
    ).toEqual(['Immune: CD99, CD45'])
  })
})

describe('editing a channel set (plan 44)', () => {
  const tissue: ChannelSet = {
    id: channelSetId('Tissue'),
    name: 'Tissue',
    channels: ['DAPI', 'CD3'],
  }
  const immune: ChannelSet = {
    id: channelSetId('Immune'),
    name: 'Immune',
    channels: ['CD3', 'CD8'],
  }
  const nuclei: ChannelSet = {
    id: channelSetId('Nuclei'),
    name: 'Nuclei',
    channels: ['DAPI'],
  }
  const sets = [tissue, immune, nuclei]

  it('renames a set in its place, unless another set has the name', () => {
    expect(renamedChannelSets(sets, tissue.id, ' Stroma ')).toEqual([
      { id: channelSetId('Stroma'), name: 'Stroma', channels: ['DAPI', 'CD3'] },
      immune,
      nuclei,
    ])
    // Its own name in another case is its own.
    expect(renamedChannelSets(sets, tissue.id, 'TISSUE')?.[0]?.name).toBe('TISSUE')
    expect(renamedChannelSets(sets, tissue.id, 'immune')).toBeNull()
    expect(renamedChannelSets(sets, tissue.id, '  ')).toBeNull()
  })

  it('moves a set a place, and leaves one at the end', () => {
    expect(movedChannelSets(sets, immune.id, -1)).toEqual([immune, tissue, nuclei])
    expect(movedChannelSets(sets, immune.id, 1)).toEqual([tissue, nuclei, immune])
    expect(movedChannelSets(sets, tissue.id, -1)).toBe(sets)
    expect(movedChannelSets(sets, nuclei.id, 1)).toBe(sets)
  })

  it('gives a set other channels', () => {
    expect(withChannelSetChannels(sets, nuclei.id, ['DAPI', 'PanCK'])[2]).toEqual({
      ...nuclei,
      channels: ['DAPI', 'PanCK'],
    })
  })
})
