import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { testImageSectionModel } from '../../test/sectionModels'
import { ImageChoiceSelect, ImageVolumeViewControl } from './ImageSectionBlocks'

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
