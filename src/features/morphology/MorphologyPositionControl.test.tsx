import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MorphologyPositionControl } from './MorphologyPositionControl'
import { morphologyPositionName } from './morphologyPosition'

describe('MorphologyPositionControl', () => {
  it('lists the positions by name and shows the one being opened', () => {
    const onPositionChange = vi.fn()
    const positions = { sizeP: 3, position: 1, names: ['Chamber A', undefined, ' '] }
    const { rerender } = render(
      <MorphologyPositionControl
        positions={positions}
        requestedPosition={null}
        onPositionChange={onPositionChange}
      />,
    )
    const list = screen.getByRole('combobox', { name: 'Position' })

    expect(list).toHaveValue('1')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Chamber A',
      'Position 2',
      'Position 3',
    ])
    expect(screen.getByText('2 / 3')).toBeInTheDocument()

    fireEvent.change(list, { target: { value: '2' } })
    expect(onPositionChange).toHaveBeenCalledWith(2)

    rerender(
      <MorphologyPositionControl
        positions={positions}
        requestedPosition={2}
        onPositionChange={onPositionChange}
      />,
    )
    expect(screen.getByText('3 / 3 …').closest('[aria-busy]')).toHaveAttribute(
      'aria-busy',
      'true',
    )
  })

  it('stays busy while the canvas shows another position', () => {
    render(
      <MorphologyPositionControl
        positions={{ sizeP: 25, position: 9 }}
        requestedPosition={null}
        frameShown={false}
        onPositionChange={vi.fn()}
      />,
    )

    expect(screen.getByText('10 / 25 …')).toBeInTheDocument()
  })

  it('names a position by its number when the file gives no name', () => {
    expect(morphologyPositionName({}, 0)).toBe('Position 1')
    expect(morphologyPositionName({ names: ['  Well B3 '] }, 0)).toBe('Well B3')
    expect(
      morphologyPositionName({ noun: { singular: 'tile', plural: 'tiles' } }, 4),
    ).toBe('Tile 5')
  })

  it('takes its wording from what the positions are', () => {
    render(
      <MorphologyPositionControl
        positions={{
          sizeP: 15,
          position: 0,
          names: ['Tile 0'],
          noun: { singular: 'tile', plural: 'tiles' },
        }}
        requestedPosition={null}
        onPositionChange={vi.fn()}
      />,
    )
    const list = screen.getByRole('combobox', { name: 'Tile' })

    expect(list).toHaveAttribute(
      'title',
      "Tile: which of the dataset's tiles the image shows",
    )
    expect(screen.getAllByRole('option')[1]).toHaveTextContent('Tile 2')
  })
})
