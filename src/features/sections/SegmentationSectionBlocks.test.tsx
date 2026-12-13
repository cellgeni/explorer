import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SegmentationSource } from '../../datasets/segmentationSource'
import { SegmentationPanel } from './SegmentationSectionBlocks'
import type { SegmentationSectionModel } from './segmentationSectionModel'

function reading(source: SegmentationSource): SegmentationSectionModel {
  return {
    state: { status: 'loading', source },
    show: true,
    onShowChange: vi.fn(),
    outlineColor: '#4ade80',
    onOutlineColorChange: vi.fn(),
    opacity: 1,
    onOpacityPercentChange: vi.fn(),
    view: { kind: 'none' },
    onLoadUrl: vi.fn(() => null),
    onLoadFile: vi.fn(() => null),
    onLoadFolder: vi.fn(() => null),
    onRemove: vi.fn(),
    cells: null,
    segmentRegion: null,
  }
}

describe('SegmentationPanel', () => {
  it.each([
    ['https://host.test/masks/labels.zarr/', 'Reading labels.zarr...'],
    [
      'https://host.test/masks/cp_masks.tif?X-Amz-Signature=abc123',
      'Reading cp_masks.tif...',
    ],
    ['https://host.test/masks/cell%20masks.tif', 'Reading cell masks.tif...'],
  ])('names %s as the imported row will while reading it', (url, text) => {
    render(
      <SegmentationPanel
        segmentation={reading({ url, format: 'label-tiff', coordinates: 'pixels' })}
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent(text)
  })

  it('names a picked file as it is', () => {
    render(
      <SegmentationPanel
        segmentation={reading({
          url: 'masks?v2.tif',
          file: new Blob(),
          format: 'label-tiff',
          coordinates: 'pixels',
        })}
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent('Reading masks?v2.tif...')
  })

  it('hands a picked folder to the model, and shows why it was refused', () => {
    const model = {
      ...reading({ url: 'x', format: 'geojson', coordinates: 'pixels' }),
      state: { status: 'idle' as const },
      onLoadFolder: vi.fn(() => 'Choose the folder of an OME-Zarr label image.'),
    }
    const { container } = render(<SegmentationPanel segmentation={model} />)
    const input = container.querySelector<HTMLInputElement>('input[webkitdirectory]')
    if (input === null) throw new Error('Expected a folder input')
    const files = [new File(['{}'], '.zattrs')]

    expect(screen.getByText('Open Folder')).toBeInTheDocument()
    fireEvent.change(input, { target: { files } })

    expect(model.onLoadFolder).toHaveBeenCalledWith(files)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Choose the folder of an OME-Zarr label image.',
    )
  })

  it("lists a GeoJSON's classes with their colours and counts", () => {
    const source = {
      url: 'cells.geojson',
      format: 'geojson',
      coordinates: 'pixels',
    } as const
    render(
      <SegmentationPanel
        segmentation={{
          ...reading(source),
          state: {
            status: 'ready',
            source,
            segmentation: {
              source,
              name: 'cells.geojson',
              shapeCount: 1_501,
              classes: [
                { name: 'Tumor', color: '#c80000', count: 1_500 },
                { name: 'Stroma', color: '#00aa00', count: 1 },
              ],
              estimateCount: () => 0,
              outlines: async () => ({ elements: [] }),
            },
          },
        }}
      />,
    )
    const list = screen.getByRole('list', { name: 'Segmentation classes' })

    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Tumor1,500', 'Stroma1'])
    expect(screen.getByLabelText('Outline colour')).toHaveAttribute(
      'title',
      'Outline colour of the outlines without a class',
    )
    // A drawn cross, not the letter x missing from the name (a11y-ui review
    // ISS-197).
    const remove = screen.getByRole('button', { name: /^Remove/ })
    expect(remove).toHaveTextContent(/^$/)
    expect(remove.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
    // Named by text on screen, not only for screen readers (a11y-ui review
    // ISS-191).
    expect(screen.getByText('Outline colour', { selector: 'label' })).toBeVisible()
    expect(screen.getByLabelText('Outline colour')).not.toHaveAttribute('aria-label')
    // Its one label (a11y-ui review ISS-198).
    expect(
      (screen.getByLabelText('Outline colour') as HTMLInputElement).labels,
    ).toHaveLength(1)
  })

  describe('cells (plan 34)', () => {
    const source = {
      url: 'cells.geoparquet',
      format: 'parquet',
      coordinates: 'pixels',
    } as const
    const ready = (
      cells: SegmentationSectionModel['cells'],
    ): SegmentationSectionModel => ({
      ...reading(source),
      state: {
        status: 'ready',
        source,
        segmentation: {
          source,
          name: 'cells.geoparquet',
          shapeCount: 10_000,
          estimateCount: () => 0,
          outlines: async () => ({ elements: [] }),
        },
      },
      cells,
    })
    const measure = {
      kind: 'measure' as const,
      cellsFrom: 'outlines' as const,
      levels: [
        { value: 0, label: 'Level 0 · 0.5 µm/px · 9.5 GiB' },
        { value: 1, label: 'Level 1 · 1 µm/px · 2.4 GiB (default)' },
      ],
      level: 1,
      onLevelChange: vi.fn(),
      channelCount: 19,
      skippedChannels: 0,
      read: { bytes: 2.4 * 1024 ** 3, exact: true },
      decision: 'measure' as const,
      refusal: null,
      confirming: false,
      onMeasure: vi.fn(),
      onConfirm: vi.fn(),
      onCancelConfirm: vi.fn(),
      measuring: null,
      onCancelMeasuring: vi.fn(),
    }

    it('offers the levels and Measure Cells under the outlines', () => {
      render(<SegmentationPanel segmentation={ready(measure)} />)
      const cells = screen.getByRole('group', { name: 'Cells' })

      fireEvent.change(within(cells).getByLabelText('Resolution'), {
        target: { value: '0' },
      })
      fireEvent.click(within(cells).getByRole('button', { name: 'Measure Cells' }))

      expect(measure.onLevelChange).toHaveBeenCalledWith(0)
      expect(measure.onMeasure).toHaveBeenCalled()
      expect(cells).toHaveTextContent('19 channels.')
    })

    it('asks before a large read, and refuses one over the limit', () => {
      const { unmount } = render(
        <SegmentationPanel
          segmentation={ready({
            ...measure,
            level: 0,
            read: { bytes: 9.5 * 1024 ** 3, exact: true },
            decision: 'ask',
            confirming: true,
          })}
        />,
      )

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Measuring reads 9.5 GiB. Measure?',
      )
      fireEvent.click(screen.getByRole('button', { name: 'Measure' }))
      expect(measure.onConfirm).toHaveBeenCalled()
      unmount()

      render(
        <SegmentationPanel
          segmentation={ready({
            ...measure,
            read: { bytes: 40 * 1024 ** 3, exact: true },
            decision: 'refuse',
          })}
        />,
      )

      expect(screen.getByRole('button', { name: 'Measure Cells' })).toBeDisabled()
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Measuring reads 40.0 GiB, over the 32 GiB limit.',
      )
    })

    it('says a mask’s labels become cells, and why a level is refused', () => {
      render(
        <SegmentationPanel
          segmentation={ready({
            ...measure,
            cellsFrom: 'labels',
            decision: 'refuse',
            refusal: 'At this level the mask’s cells take more memory.',
          })}
        />,
      )

      expect(screen.getByRole('group', { name: 'Cells' })).toHaveTextContent(
        'Each label of the mask becomes a cell',
      )
      expect(screen.getByRole('alert')).toHaveTextContent(
        'At this level the mask’s cells take more memory.',
      )
    })

    it('shows the measurement under way with Cancel', () => {
      render(
        <SegmentationPanel
          segmentation={ready({
            ...measure,
            measuring: { detail: 'CD3, 2 of 19 channels', progress: 0.08 },
          })}
        />,
      )

      expect(screen.getByRole('status', { name: '' })).toBeDefined()
      expect(
        screen.getByText(/Measuring: CD3, 2 of 19 channels · 8%/),
      ).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(measure.onCancelMeasuring).toHaveBeenCalled()
    })

    it('says what the cells view measured, with the way back', () => {
      const onImageOnly = vi.fn()
      render(
        <SegmentationPanel
          segmentation={{
            ...reading(source),
            state: { status: 'idle' },
            cells: {
              kind: 'cells',
              onImageOnly,
              summary: {
                segmentationName: 'cells.geoparquet',
                cellCount: 10_000,
                outside: 3,
                renamed: 0,
                level: 1,
                micrometersPerPixel: 2,
                channels: ['DAPI', 'CD3'],
                skippedChannels: 0,
                channelsKept: 0,
                bytes: 110 * 1024 ** 2,
                milliseconds: 2400,
              },
            },
          }}
        />,
      )

      expect(screen.getByRole('list', { name: 'Segmentation cells' })).toHaveTextContent(
        'cells.geoparquet10,000 cells · 2 channels',
      )
      expect(
        screen.getByText('Measured at level 1 (2 µm/px): 110 MiB read in 2.4 s.'),
      ).toBeInTheDocument()
      expect(screen.getByText(/3 outlines lie off the image/)).toBeInTheDocument()
      expect(screen.queryByLabelText('Segmentation URL')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Image Only' }))
      expect(onImageOnly).toHaveBeenCalled()
    })
  })
})
