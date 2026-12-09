import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { MorphologyChannelSetting } from './morphologyChannels'
import {
  CHANNEL_FILTER_MIN_COUNT,
  MorphologyChannelControls,
} from './MorphologyChannelControls'

const channel: MorphologyImageChannel = {
  info: {
    id: 'dapi',
    index: 0,
    name: 'DAPI',
    color: [80, 120, 255],
    contrast: { min: 10, max: 200 },
  },
  loader: {} as MorphologyImageChannel['loader'],
}

describe('MorphologyChannelControls', () => {
  it('returns nothing when no channels are available', () => {
    const { container } = render(
      <MorphologyChannelControls
        channels={[]}
        settings={[]}
        autoContrastChannelIds={[]}
        onAutoContrast={vi.fn()}
        onUpdate={vi.fn()}
      />,
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('renders channel controls and forwards setting updates', () => {
    const onAutoContrast = vi.fn()
    const onUpdate = vi.fn()

    render(
      <MorphologyChannelControls
        channels={[channel]}
        settings={[
          {
            id: 'dapi',
            enabled: true,
            color: [80, 120, 255],
            contrastMin: 10,
            contrastMax: 200,
            histogram: { bins: [0, 2, 4], maxCount: 4, min: 0, max: 255, sampleCount: 6 },
          },
        ]}
        autoContrastChannelIds={[]}
        onAutoContrast={onAutoContrast}
        onUpdate={onUpdate}
      />,
    )

    fireEvent.click(screen.getByLabelText('DAPI'))
    fireEvent.change(screen.getByLabelText('DAPI color'), {
      target: { value: '#112233' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'DAPI auto contrast' }))
    fireEvent.change(screen.getByLabelText('DAPI minimum'), { target: { value: '20' } })
    fireEvent.change(screen.getByLabelText('DAPI maximum'), { target: { value: '220' } })

    expect(onUpdate).toHaveBeenCalledWith('dapi', { enabled: false })
    expect(onUpdate).toHaveBeenCalledWith('dapi', { color: [17, 34, 51] })
    expect(onUpdate).toHaveBeenCalledWith('dapi', { contrastMin: 20 })
    expect(onUpdate).toHaveBeenCalledWith('dapi', { contrastMax: 220 })
    expect(onAutoContrast).toHaveBeenCalledWith(channel)
    const histogram = screen.getByRole('img', { name: /^DAPI histogram/ })
    expect(histogram).toHaveAttribute('title', 'DAPI histogram, 6 samples')
    // Its range, samples and fullest bin are in its name (ISS-127).
    expect(histogram).toHaveAccessibleName(
      /^DAPI histogram, from [\d,.]+ to [\d,.]+, 6 samples; most from [\d,.]+ to [\d,.]+$/,
    )
  })

  it('says when a channel minimum is not below its maximum', () => {
    const settings = (contrastMin: number): MorphologyChannelSetting[] => [
      {
        id: 'dapi',
        enabled: true,
        color: [80, 120, 255],
        contrastMin,
        contrastMax: 3000,
      },
    ]
    const props = {
      channels: [channel],
      autoContrastChannelIds: [],
      onAutoContrast: vi.fn(),
      onUpdate: vi.fn(),
    }
    const { rerender } = render(
      <MorphologyChannelControls {...props} settings={settings(10)} />,
    )
    const minimum = screen.getByLabelText('DAPI minimum')
    expect(minimum).not.toHaveAttribute('aria-invalid')

    // Kept while the other end is changed, but said and marked (a11y-ui
    // review ISS-077).
    rerender(<MorphologyChannelControls {...props} settings={settings(9000)} />)
    expect(minimum).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('DAPI maximum')).toHaveAttribute('aria-invalid', 'true')
    expect(minimum).toHaveAccessibleDescription(
      'The minimum must be below the maximum, 3000',
    )
  })

  it('auto-contrasts a channel turned on for the first time', () => {
    const onAutoContrast = vi.fn()
    const onUpdate = vi.fn()
    const offSetting = {
      id: 'dapi',
      enabled: false,
      color: [80, 120, 255] as const,
      contrastMin: 10,
      contrastMax: 200,
    }
    const { rerender } = render(
      <MorphologyChannelControls
        channels={[channel]}
        settings={[offSetting]}
        autoContrastChannelIds={[]}
        onAutoContrast={onAutoContrast}
        onUpdate={onUpdate}
      />,
    )

    fireEvent.click(screen.getByLabelText('DAPI'))

    expect(onUpdate).toHaveBeenCalledWith('dapi', { enabled: true })
    expect(onAutoContrast).toHaveBeenCalledWith(channel)

    onAutoContrast.mockClear()
    rerender(
      <MorphologyChannelControls
        channels={[channel]}
        settings={[{ ...offSetting, contrastMin: 40 }]}
        autoContrastChannelIds={[]}
        onAutoContrast={onAutoContrast}
        onUpdate={onUpdate}
      />,
    )
    fireEvent.click(screen.getByLabelText('DAPI'))

    expect(onAutoContrast).not.toHaveBeenCalled()
  })

  it('hides the color picker for true-color channels', () => {
    render(
      <MorphologyChannelControls
        channels={[
          {
            ...channel,
            info: {
              ...channel.info,
              id: 'rgb',
              name: 'RGB',
              samplesPerPixel: 3,
            },
          },
        ]}
        settings={[
          {
            id: 'rgb',
            enabled: true,
            color: [255, 255, 255],
            contrastMin: 0,
            contrastMax: 255,
          },
        ]}
        autoContrastChannelIds={[]}
        onAutoContrast={vi.fn()}
        onUpdate={vi.fn()}
      />,
    )

    expect(screen.queryByLabelText('RGB color')).not.toBeInTheDocument()
    expect(screen.getByLabelText('RGB histogram')).toBeInTheDocument()
  })

  describe('All channels on', () => {
    const cd3: MorphologyImageChannel = {
      info: { ...channel.info, id: 'cd3', index: 1, name: 'CD3' },
      loader: channel.loader,
    }
    const dapiOn: MorphologyChannelSetting = {
      id: 'dapi',
      enabled: true,
      color: [80, 120, 255],
      contrastMin: 10,
      contrastMax: 200,
    }
    const cd3Off: MorphologyChannelSetting = { ...dapiOn, id: 'cd3', enabled: false }

    it('turns the channels that are off on, auto-contrasting them', () => {
      const onAutoContrast = vi.fn()
      const onUpdate = vi.fn()

      render(
        <MorphologyChannelControls
          channels={[channel, cd3]}
          settings={[dapiOn, cd3Off]}
          autoContrastChannelIds={[]}
          onAutoContrast={onAutoContrast}
          onUpdate={onUpdate}
        />,
      )

      const all = screen.getByRole('checkbox', { name: 'All channels on' })

      expect(all).not.toBeChecked()
      expect(all).toHaveProperty('indeterminate', true)
      expect(all).toHaveAttribute('title', 'Turn on all 2 channels (1 off)')

      fireEvent.click(all)

      expect(onUpdate.mock.calls).toEqual([['cd3', { enabled: true }]])
      expect(onAutoContrast.mock.calls).toEqual([[cd3]])
    })

    it('turns every channel off when all are on', () => {
      const onAutoContrast = vi.fn()
      const onUpdate = vi.fn()

      render(
        <MorphologyChannelControls
          channels={[channel, cd3]}
          settings={[dapiOn, { ...cd3Off, enabled: true }]}
          autoContrastChannelIds={[]}
          onAutoContrast={onAutoContrast}
          onUpdate={onUpdate}
        />,
      )

      const all = screen.getByRole('checkbox', { name: 'All channels on' })

      expect(all).toBeChecked()
      expect(all).toHaveProperty('indeterminate', false)
      expect(all).toHaveAttribute('title', 'Turn off all 2 channels')

      fireEvent.click(all)

      expect(onUpdate.mock.calls).toEqual([
        ['dapi', { enabled: false }],
        ['cd3', { enabled: false }],
      ])
      expect(onAutoContrast).not.toHaveBeenCalled()
    })

    it('is not shown for a single channel', () => {
      render(
        <MorphologyChannelControls
          channels={[channel]}
          settings={[dapiOn]}
          autoContrastChannelIds={[]}
          onAutoContrast={vi.fn()}
          onUpdate={vi.fn()}
        />,
      )

      expect(screen.queryByRole('checkbox', { name: /^All/ })).not.toBeInTheDocument()
    })
  })

  describe('with many channels', () => {
    const names = ['DAPI', 'CD3', 'CD4', 'CD8', 'CD20', 'Keratin 14', 'Ki67', 'PanCK']
    const manyChannels: MorphologyImageChannel[] = names.map((name, index) => ({
      info: { ...channel.info, id: `c${index}`, index, name },
      loader: channel.loader,
    }))
    const manySettings: MorphologyChannelSetting[] = manyChannels.map((item) => ({
      id: item.info.id,
      enabled: ['DAPI', 'CD8', 'Ki67'].includes(item.info.name),
      color: [255, 255, 255],
      contrastMin: 0,
      contrastMax: 255,
    }))

    function renderMany(settings = manySettings) {
      return render(
        <MorphologyChannelControls
          channels={manyChannels}
          settings={settings}
          autoContrastChannelIds={[]}
          onAutoContrast={vi.fn()}
          onUpdate={vi.fn()}
        />,
      )
    }

    function shownChannelNames(): string[] {
      return screen
        .getAllByTitle(/^Toggle .* channel$/)
        .map(
          (input) =>
            input.getAttribute('title')?.replace(/^Toggle (.*) channel$/, '$1') ?? '',
        )
    }

    it('hides the filter for short channel lists', () => {
      render(
        <MorphologyChannelControls
          channels={manyChannels.slice(0, CHANNEL_FILTER_MIN_COUNT - 1)}
          settings={manySettings}
          autoContrastChannelIds={[]}
          onAutoContrast={vi.fn()}
          onUpdate={vi.fn()}
        />,
      )

      expect(screen.queryByLabelText('Search channels')).not.toBeInTheDocument()
      expect(screen.queryByLabelText(/^Active only/)).not.toBeInTheDocument()
    })

    it('searches channels by name, ignoring case', () => {
      renderMany()

      expect(manyChannels).toHaveLength(CHANNEL_FILTER_MIN_COUNT)
      expect(screen.getByText('8 channels')).toBeInTheDocument()

      fireEvent.change(screen.getByLabelText('Search channels'), {
        target: { value: ' cd ' },
      })

      expect(shownChannelNames()).toEqual(['CD3', 'CD4', 'CD8', 'CD20'])
      expect(screen.getByText('4 of 8')).toBeInTheDocument()

      fireEvent.change(screen.getByLabelText('Search channels'), {
        target: { value: 'vimentin' },
      })

      expect(screen.queryAllByTitle(/^Toggle .* channel$/)).toEqual([])
      expect(screen.getByText('No channels match "vimentin"')).toBeInTheDocument()
    })

    it('shows only active channels, combined with the search', () => {
      const { rerender } = renderMany()

      fireEvent.click(screen.getByLabelText('Active only (3)'))

      expect(shownChannelNames()).toEqual(['DAPI', 'CD8', 'Ki67'])

      fireEvent.change(screen.getByLabelText('Search channels'), {
        target: { value: 'cd' },
      })

      expect(shownChannelNames()).toEqual(['CD8'])

      fireEvent.change(screen.getByLabelText('Search channels'), {
        target: { value: 'CD4' },
      })

      expect(screen.getByText('No active channels match "CD4"')).toBeInTheDocument()

      rerender(
        <MorphologyChannelControls
          channels={manyChannels}
          settings={manySettings.map((setting) => ({ ...setting, enabled: false }))}
          autoContrastChannelIds={[]}
          onAutoContrast={vi.fn()}
          onUpdate={vi.fn()}
        />,
      )
      fireEvent.change(screen.getByLabelText('Search channels'), {
        target: { value: '' },
      })

      expect(screen.getByLabelText('Active only (0)')).toBeChecked()
      expect(screen.getByText('No channels are on')).toBeInTheDocument()

      // Disabled, as the annotations' box, while the filter lists nothing.
      const all = screen.getByRole('checkbox', { name: 'All channels on' })

      expect(all).toBeDisabled()
      expect(all).not.toBeChecked()
      expect(all).toHaveProperty('indeterminate', false)
    })

    it('hands focus to Active only when it turns the active channels off', () => {
      function Harness() {
        const [settings, setSettings] = useState(manySettings)

        return (
          <MorphologyChannelControls
            channels={manyChannels}
            settings={settings}
            autoContrastChannelIds={[]}
            onAutoContrast={vi.fn()}
            onUpdate={(id, patch) => {
              setSettings((current) =>
                current.map((setting) =>
                  setting.id === id ? { ...setting, ...patch } : setting,
                ),
              )
            }}
          />
        )
      }

      render(<Harness />)
      fireEvent.click(screen.getByLabelText('Active only (3)'))

      const all = screen.getByRole('checkbox', { name: 'All matching channels on' })

      expect(all).toBeChecked()

      all.focus()
      fireEvent.click(all)

      expect(screen.getByText('No channels are on')).toBeInTheDocument()
      expect(screen.getByRole('checkbox', { name: 'All channels on' })).toBeDisabled()
      expect(screen.getByLabelText('Active only (0)')).toHaveFocus()
    })

    it('turns on only the channels a search matches', () => {
      const onUpdate = vi.fn()

      render(
        <MorphologyChannelControls
          channels={manyChannels}
          settings={manySettings}
          autoContrastChannelIds={[]}
          onAutoContrast={vi.fn()}
          onUpdate={onUpdate}
        />,
      )

      expect(screen.getByRole('checkbox', { name: 'All channels on' })).toHaveAttribute(
        'title',
        'Turn on all 8 channels (5 off)',
      )

      fireEvent.change(screen.getByLabelText('Search channels'), {
        target: { value: 'cd' },
      })

      const all = screen.getByRole('checkbox', { name: 'All matching channels on' })

      expect(all).toHaveProperty('indeterminate', true)
      expect(all).toHaveAttribute('title', 'Turn on the 4 matching channels (3 off)')

      fireEvent.click(all)

      expect(onUpdate.mock.calls).toEqual([
        ['c1', { enabled: true }],
        ['c2', { enabled: true }],
        ['c4', { enabled: true }],
      ])
    })
  })
})
