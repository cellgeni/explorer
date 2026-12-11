import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { UndoOffer } from '../app-shell/useUndoToast'
import { channelSetId, type ChannelSet } from './channelSets'
import { MorphologyChannelControls } from './MorphologyChannelControls'
import type { MorphologyChannelSetting } from './morphologyChannels'
import { useChannelSets } from './useChannelSets'

const NAMES = ['DAPI', 'CD3', 'PanCK', 'CD8', 'CD45', 'CD68']
const channels: readonly MorphologyImageChannel[] = NAMES.map((name, index) => ({
  info: {
    id: `Channel:${index.toString()}`,
    index,
    name,
    color: [255, 255, 255],
    contrast: { min: 0, max: 255 },
  },
  loader: {} as MorphologyImageChannel['loader'],
}))

function set(name: string, members: readonly string[]): ChannelSet {
  return { id: channelSetId(name), name, channels: members }
}

const tissue = set('Tissue', ['DAPI', 'CD3', 'PanCK'])
const immune = set('Immune', ['CD3', 'CD8', 'CD45'])

interface HarnessProps {
  readonly enabled: readonly string[]
  readonly sets?: readonly ChannelSet[]
  readonly channelList?: readonly MorphologyImageChannel[]
  readonly onAutoContrast?: (channel: MorphologyImageChannel) => void
  readonly offerUndo?: (offer: UndoOffer) => void
}

// The channel list with app-like state: settings that change as the list
// asks, and the sets kept by useChannelSets.
function Harness({
  enabled,
  sets: initialSets = [],
  channelList = channels,
  onAutoContrast = vi.fn(),
  offerUndo = vi.fn(),
}: HarnessProps) {
  const [settings, setSettings] = useState<readonly MorphologyChannelSetting[]>(() =>
    channelList.map((channel) => ({
      id: channel.info.id,
      enabled: enabled.includes(channel.info.name),
      color: [255, 255, 255],
      contrastMin: 0,
      contrastMax: 255,
    })),
  )
  const [sets, setSets] = useState(initialSets)
  const model = useChannelSets({ sets, setSets, log: vi.fn(), offerUndo })

  return (
    <MorphologyChannelControls
      channels={channelList}
      settings={settings}
      autoContrastChannelIds={[]}
      onAutoContrast={onAutoContrast}
      onUpdate={(id, patch) => {
        setSettings((current) =>
          current.map((setting) =>
            setting.id === id ? { ...setting, ...patch } : setting,
          ),
        )
      }}
      channelSets={model}
    />
  )
}

function shownChannels(): readonly string[] {
  return NAMES.filter(
    (name) => (screen.getByRole('checkbox', { name }) as HTMLInputElement).checked,
  )
}

function setBox(name: string): HTMLInputElement {
  return within(screen.getByRole('group', { name: 'Channel sets' })).getByRole(
    'checkbox',
    { name },
  ) as HTMLInputElement
}

describe('ChannelSetControls', () => {
  it('is left out without sets to keep or with a single channel', () => {
    const { unmount } = render(
      <MorphologyChannelControls
        channels={channels}
        settings={[]}
        autoContrastChannelIds={[]}
        onAutoContrast={vi.fn()}
        onUpdate={vi.fn()}
      />,
    )

    expect(screen.queryByRole('group', { name: 'Channel sets' })).toBeNull()
    unmount()

    render(<Harness enabled={['DAPI']} channelList={channels.slice(0, 1)} />)

    expect(screen.queryByRole('group', { name: 'Channel sets' })).toBeNull()
  })

  it('saves the channels that are on, under a typed name or their own', () => {
    render(<Harness enabled={['DAPI', 'CD3', 'PanCK', 'CD8']} />)

    const name = screen.getByLabelText('Channel set name')
    expect(name).toHaveAttribute('placeholder', 'DAPI, CD3, PanCK +1')

    fireEvent.click(screen.getByRole('button', { name: 'Save Set' }))
    expect(setBox('DAPI, CD3, PanCK +1')).toBeChecked()

    fireEvent.click(screen.getByRole('checkbox', { name: 'CD8' }))
    fireEvent.change(name, { target: { value: ' Tissue ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Set' }))

    // New sets go first, and the field empties.
    const rows = within(screen.getByRole('group', { name: 'Channel sets' }))
      .getAllByRole('checkbox')
      .map((box) => box.closest('label')?.textContent)
    expect(rows).toEqual(['Tissue', 'DAPI, CD3, PanCK +1'])
    expect(name).toHaveValue('')
    expect(screen.getByText('3 channels')).toBeInTheDocument()

    for (const channelName of ['DAPI', 'CD3', 'PanCK']) {
      fireEvent.click(screen.getByRole('checkbox', { name: channelName }))
    }
    expect(screen.getByRole('button', { name: 'Save Set' })).toBeDisabled()
  })

  it('replaces a saved set of the same name in any case', () => {
    render(<Harness enabled={['CD8']} sets={[tissue, immune]} />)

    fireEvent.change(screen.getByLabelText('Channel set name'), {
      target: { value: 'IMMUNE' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Set' }))

    const group = within(screen.getByRole('group', { name: 'Channel sets' }))
    expect(
      group.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent),
    ).toEqual(['IMMUNE', 'Tissue'])
    expect(setBox('IMMUNE')).toHaveAttribute('title', "Turn IMMUNE's channels off: CD8")
  })

  it('turns a set on, auto-contrasting channels that still have their first window', () => {
    const onAutoContrast = vi.fn()
    render(
      <Harness
        enabled={['CD3']}
        sets={[tissue, immune]}
        onAutoContrast={onAutoContrast}
      />,
    )

    expect(setBox('Tissue').indeterminate).toBe(true)
    fireEvent.click(setBox('Tissue'))

    expect(shownChannels()).toEqual(['DAPI', 'CD3', 'PanCK'])
    expect(setBox('Tissue')).toBeChecked()
    expect(setBox('Tissue').indeterminate).toBe(false)
    expect(onAutoContrast.mock.calls.map(([channel]) => channel.info.name)).toEqual([
      'DAPI',
      'PanCK',
    ])
  })

  it('keeps on the channels another ticked set holds when a set is turned off', () => {
    render(<Harness enabled={[]} sets={[tissue, immune]} />)

    fireEvent.click(setBox('Tissue'))
    fireEvent.click(setBox('Immune'))
    expect(shownChannels()).toEqual(['DAPI', 'CD3', 'PanCK', 'CD8', 'CD45'])

    fireEvent.click(setBox('Tissue'))
    expect(shownChannels()).toEqual(['CD3', 'CD8', 'CD45'])
    expect(setBox('Tissue').indeterminate).toBe(true)
    expect(setBox('Immune')).toBeChecked()

    // Immune alone: CD3 goes too.
    fireEvent.click(setBox('Immune'))
    expect(shownChannels()).toEqual([])
  })

  it('shows only a set with Only', () => {
    render(<Harness enabled={['DAPI', 'CD68']} sets={[tissue, immune]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Show only Immune' }))

    expect(shownChannels()).toEqual(['CD3', 'CD8', 'CD45'])
    expect(screen.getByRole('button', { name: 'Show only Immune' })).toBeDisabled()
  })

  it('counts the channels of a set the image has, and disables one it lacks', () => {
    render(
      <Harness
        enabled={['DAPI']}
        sets={[set('Partial', ['CD3', 'cd8', 'CD99']), set('Elsewhere', ['CD99'])]}
      />,
    )

    expect(screen.getByText('2 of 3')).toBeInTheDocument()
    expect(setBox('Partial')).toHaveAttribute(
      'title',
      "Turn Partial's channels on: CD3, CD8; not in this image: CD99",
    )
    expect(screen.getByText('None here')).toBeInTheDocument()
    expect(setBox('Elsewhere')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Show only Elsewhere' })).toBeDisabled()
  })

  it('renames, moves and gives a set the channels on from its Edit strip (plan 44)', () => {
    render(<Harness enabled={['CD45']} sets={[tissue, immune]} />)
    const order = () =>
      within(screen.getByRole('group', { name: 'Channel sets' }))
        .getAllByRole('checkbox')
        .map((box) => box.closest('label')?.textContent)

    fireEvent.click(screen.getByRole('button', { name: /^Edit Immune/ }))
    const strip = screen.getByRole('form', { name: 'Edit Immune' })
    fireEvent.click(within(strip).getByRole('button', { name: 'Move Up' }))
    expect(order()).toEqual(['Immune', 'Tissue'])
    expect(within(strip).getByRole('button', { name: 'Move Up' })).toBeDisabled()

    fireEvent.click(within(strip).getByRole('button', { name: 'Use Channels On' }))
    expect(within(strip).getByRole('button', { name: 'Use Channels On' })).toBeDisabled()
    expect(setBox('Immune').checked).toBe(true)

    // A name another set has is refused, and said.
    const name = within(strip).getByRole('textbox', { name: 'Name' })
    fireEvent.change(name, { target: { value: 'tissue' } })
    fireEvent.click(within(strip).getByRole('button', { name: 'Done' }))
    expect(name).toHaveAccessibleDescription('Another set is named tissue.')

    fireEvent.change(name, { target: { value: 'Leukocytes' } })
    fireEvent.submit(strip)
    expect(order()).toEqual(['Leukocytes', 'Tissue'])
    expect(screen.queryByRole('form', { name: /^Edit / })).toBeNull()
  })

  it('closes the Edit strip on Escape without renaming', () => {
    render(<Harness enabled={[]} sets={[tissue]} />)

    fireEvent.click(screen.getByRole('button', { name: /^Edit Tissue/ }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    fireEvent.change(name, { target: { value: 'Other' } })
    fireEvent.keyDown(name, { key: 'Escape' })

    expect(screen.queryByRole('form', { name: 'Edit Tissue' })).toBeNull()
    expect(setBox('Tissue')).toBeInTheDocument()
  })

  it('removes a set with Undo, which puts it back in its place', () => {
    const offerUndo = vi.fn<(offer: UndoOffer) => void>()
    render(<Harness enabled={[]} sets={[tissue, immune]} offerUndo={offerUndo} />)

    fireEvent.click(screen.getByRole('button', { name: 'Remove Tissue' }))

    expect(screen.queryByRole('checkbox', { name: 'Tissue' })).toBeNull()
    expect(offerUndo).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Removed channel set Tissue' }),
    )

    const offer = offerUndo.mock.calls[0]?.[0]
    expect(offer).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Immune' }))
    // The first offer still restores its set at its place.
    act(() => {
      offer?.undo()
    })

    const group = within(screen.getByRole('group', { name: 'Channel sets' }))
    expect(
      group.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent),
    ).toEqual(['Tissue'])
  })
})
