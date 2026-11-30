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
