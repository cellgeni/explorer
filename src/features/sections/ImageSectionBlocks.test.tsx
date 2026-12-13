import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { testImageSectionModel } from '../../test/sectionModels'
import { stackMorphologyImage } from '../../test/stackImageFixtures'
import type { TiffPyramidLoader } from '../../tiff/loader'
import { createCustomMorphologyLayer } from '../morphology/customMorphologyLayers'
import {
  CustomImageLayers,
  ImageChoiceSelect,
  ImageVolumeViewControl,
} from './ImageSectionBlocks'

describe('ImageVolumeViewControl', () => {
  it('is absent for an image without a 3D view', () => {
    const { container } = render(
      <ImageVolumeViewControl image={testImageSectionModel()} />,
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('switches between 2D and 3D', () => {
    const onOpenChange = vi.fn()
    render(
      <ImageVolumeViewControl
        image={testImageSectionModel({ volumeView: { open: false, onOpenChange } })}
      />,
    )
    const group = screen.getByRole('group', { name: 'Image view' })

    expect(within(group).getByRole('button', { name: '2D' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(within(group).getByRole('button', { name: '3D' }))
    expect(onOpenChange).toHaveBeenCalledWith(true)
  })
})

describe('CustomImageLayers z planes', () => {
  async function layers() {
    const loader = { channels: [] } as unknown as TiffPyramidLoader
    const flat = createCustomMorphologyLayer('custom-layer:1', {
      url: 'https://example.test/layers/flat.ome.tif',
      loader,
      channels: [],
      channelLoaders: [],
    })
    const stack = createCustomMorphologyLayer(
      'custom-layer:2',
      await stackMorphologyImage({ url: 'https://example.test/layers/stack.ome.tif' }),
    )
    // One plane is no z-stack: the image opens without one.
    const single = createCustomMorphologyLayer(
      'custom-layer:3',
      await stackMorphologyImage({
        url: 'https://example.test/layers/single.ome.tif',
        sizeZ: 1,
      }),
    )

    return { flat, stack, single }
  }

  it('gives a z-stack layer a Z plane slider named for it, and no other layer one', async () => {
    const { flat, stack, single } = await layers()
    const onZPlaneChange = vi.fn()
    render(
      <CustomImageLayers
        layers={
          testImageSectionModel({
            customLayers: { layers: [flat, stack, single], onZPlaneChange },
          }).customLayers
        }
      />,
    )

    expect(screen.getAllByRole('slider', { name: /Z plane/ })).toHaveLength(1)

    const slider = screen.getByRole('slider', { name: 'stack.ome.tif Z plane' })
    const row = slider.closest('li')

    // The middle plane of five, labelled as the dataset image's is.
    expect(slider).toHaveValue('2')
    expect(slider).toHaveAttribute('max', '4')
    expect(slider).toHaveAttribute('aria-valuetext', '3 / 5')
    expect(within(row as HTMLElement).getByText('Z plane')).toBeInTheDocument()
    expect(
      within(screen.getByText('flat.ome.tif').closest('li') as HTMLElement).queryByRole(
        'slider',
        { name: /Z plane/ },
      ),
    ).not.toBeInTheDocument()

    fireEvent.change(slider, { target: { value: '4' } })
    expect(onZPlaneChange).toHaveBeenCalledWith('custom-layer:2', 4)
    // A drawn cross, not the letter x missing from the name (a11y-ui review
    // ISS-197).
    const remove = screen.getByRole('button', { name: 'Remove stack.ome.tif' })
    expect(remove).toHaveTextContent(/^$/)
    expect(remove.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  })

  it('shows the plane being opened, and the depth where the file gives one', async () => {
    const { stack } = await layers()
    const withDepth = createCustomMorphologyLayer('custom-layer:2', {
      ...stack.image,
      zStack: { sizeZ: 5, zPlane: 2, micrometersPerPlane: 2.5 },
    })
    render(
      <CustomImageLayers
        layers={
          testImageSectionModel({
            customLayers: {
              layers: [withDepth],
              requestedZPlanes: { 'custom-layer:2': 4 },
            },
          }).customLayers
        }
      />,
    )
    const slider = screen.getByRole('slider', { name: 'stack.ome.tif Z plane' })

    expect(slider).toHaveValue('4')
    expect(slider).toHaveAttribute('aria-valuetext', '5 / 5 · 10 µm')
    expect(slider.closest('.z-plane-control')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('5 / 5 · 10 µm …')).toBeInTheDocument()
  })
})

describe('CustomImageLayers time points (plan 28)', () => {
  it('gives a time series layer a Time point slider named for it', async () => {
    const image = await stackMorphologyImage({
      url: 'https://example.test/layers/movie.ome.zarr',
    })
    const movie = createCustomMorphologyLayer('custom-layer:4', {
      ...image,
      timeSeries: { sizeT: 12, timePoint: 0 },
    })
    const onTimePointChange = vi.fn()
    render(
      <CustomImageLayers
        layers={
          testImageSectionModel({
            customLayers: {
              layers: [movie],
              requestedTimePoints: { 'custom-layer:4': 3 },
              onTimePointChange,
            },
          }).customLayers
        }
      />,
    )
    const slider = screen.getByRole('slider', { name: 'movie.ome.zarr time point' })

    // The time point being opened, as the Z plane slider shows its plane.
    expect(slider).toHaveValue('3')
    expect(slider).toHaveAttribute('max', '11')
    expect(slider.closest('.time-point-control')).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByRole('button', { name: 'Play time points' })).toBeNull()

    fireEvent.change(slider, { target: { value: '7' } })
    expect(onTimePointChange).toHaveBeenCalledWith('custom-layer:4', 7)
  })
})

describe('ImageChoiceSelect', () => {
  const choices = [
    { label: 'Slide', url: 'https://example.test/s.ndpi', title: 'The slide' },
    { label: 'Macro', url: 'https://example.test/s.ndpi#ifd=6', title: 'The macro' },
  ]

  it('is absent for an image with no other images', () => {
    const { container } = render(<ImageChoiceSelect image={testImageSectionModel()} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('lists the slide and its macro, showing the one open', () => {
    const onChange = vi.fn()
    render(
      <ImageChoiceSelect
        image={testImageSectionModel({
          imageChoices: { choices, selected: 1, disabled: false, onChange },
        })}
      />,
    )
    const select = screen.getByRole('combobox', { name: 'Slide image' })

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Slide',
      'Macro',
    ])
    expect(select).toHaveValue('1')

    fireEvent.change(select, { target: { value: '0' } })
    expect(onChange).toHaveBeenCalledWith(0)
  })

  it('waits while a choice is opening', () => {
    render(
      <ImageChoiceSelect
        image={testImageSectionModel({
          imageChoices: { choices, selected: 0, disabled: true, onChange: vi.fn() },
        })}
      />,
    )

    expect(screen.getByRole('combobox', { name: 'Slide image' })).toBeDisabled()
  })
})

describe('CustomImageLayers store images', () => {
  const STORE = 'https://example.test/sample.sdata.zarr'

  it("adds one of the store's other images as a layer, once", () => {
    const onLoad = vi.fn(async () => true)
    const added = createCustomMorphologyLayer('custom-layer:1', {
      url: `${STORE}/images/he`,
      loader: { channels: [] } as unknown as TiffPyramidLoader,
      channels: [],
      channelLoaders: [],
    })
    render(
      <CustomImageLayers
        layers={
          testImageSectionModel({
            customLayers: {
              layers: [added],
              datasetImages: [
                { name: 'he', url: `${STORE}/images/he` },
                { name: 'dapi', url: `${STORE}/images/dapi` },
              ],
              onLoad,
            },
          }).customLayers
        }
      />,
    )
    const group = screen.getByRole('group', { name: 'Store images' })

    expect(within(group).getByRole('button', { name: 'he added' })).toBeDisabled()
    fireEvent.click(within(group).getByRole('button', { name: 'Add dapi' }))
    expect(onLoad).toHaveBeenCalledWith(`${STORE}/images/dapi`)
  })

  it('waits while a layer opens, and is absent without store images', () => {
    const { rerender } = render(
      <CustomImageLayers
        layers={
          testImageSectionModel({
            customLayers: {
              datasetImages: [{ name: 'dapi', url: `${STORE}/images/dapi` }],
              loadState: { status: 'loading', url: 'https://example.test/he.ome.tif' },
            },
          }).customLayers
        }
      />,
    )

    expect(screen.getByRole('button', { name: 'Add dapi' })).toBeDisabled()

    rerender(<CustomImageLayers layers={testImageSectionModel().customLayers} />)
    expect(screen.queryByRole('group', { name: 'Store images' })).not.toBeInTheDocument()
  })
})
