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
  })
})
