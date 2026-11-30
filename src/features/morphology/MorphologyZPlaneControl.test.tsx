import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MorphologyZPlaneControl } from './MorphologyZPlaneControl'

describe('MorphologyZPlaneControl', () => {
  it('shows the depth below the first plane for an OME-TIFF z-stack', () => {
    render(
      <MorphologyZPlaneControl
        zStack={{ sizeZ: 15, zPlane: 7, micrometersPerPlane: 3 }}
        requestedZPlane={null}
        onZPlaneChange={vi.fn()}
      />,
    )

    expect(screen.getByText('8 / 15 · 21 µm')).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Z plane' })).toHaveAttribute('max', '14')
  })

  it('shows only the position when the planes have no depth', () => {
    render(
      <MorphologyZPlaneControl
        zStack={{ sizeZ: 4, zPlane: 0 }}
        requestedZPlane={null}
        onZPlaneChange={vi.fn()}
      />,
    )

    expect(screen.getByText('1 / 4')).toBeInTheDocument()
  })

  describe('with the Z offsets of focal planes', () => {
    const zStack = {
      sizeZ: 5,
      zPlane: 2,
      planeOffsetsMicrometers: [-2, -1, 0, 0.5, 1000.25],
    }

    it('says which plane is the slide centre', () => {
      render(
        <MorphologyZPlaneControl
          zStack={zStack}
          requestedZPlane={null}
          onZPlaneChange={vi.fn()}
        />,
      )

      expect(screen.getByText('3 / 5 · 0 µm (slide centre)')).toBeInTheDocument()
      expect(screen.getByRole('slider')).toHaveAttribute(
        'aria-valuetext',
        '3 / 5 · 0 µm (slide centre)',
      )
    })

    it('labels another plane with its offset as the file records it, signed', () => {
      const labelOf = (zPlane: number) => {
        const { unmount } = render(
          <MorphologyZPlaneControl
            zStack={{ ...zStack, zPlane }}
            requestedZPlane={null}
            onZPlaneChange={vi.fn()}
          />,
        )
        const label = screen.getByRole('slider').getAttribute('aria-valuetext')

        unmount()
        return label
      }

      expect(labelOf(0)).toBe(`1 / 5 · ${(-2).toLocaleString()} µm`)
      expect(labelOf(3)).toBe(`4 / 5 · +${(0.5).toLocaleString()} µm`)
      expect(labelOf(4)).toBe(`5 / 5 · +${(1000.25).toLocaleString()} µm`)
    })

    it('shows the offset of the plane being opened, and asks for the plane moved to', () => {
      const onZPlaneChange = vi.fn()
      render(
        <MorphologyZPlaneControl
          zStack={zStack}
          requestedZPlane={1}
          onZPlaneChange={onZPlaneChange}
        />,
      )

      expect(
        screen.getByText(`2 / 5 · ${(-1).toLocaleString()} µm …`),
      ).toBeInTheDocument()

      fireEvent.change(screen.getByRole('slider'), { target: { value: '4' } })
      expect(onZPlaneChange).toHaveBeenCalledWith(4)
    })

    it('does not name a centre when no plane is at 0', () => {
      render(
        <MorphologyZPlaneControl
          zStack={{ sizeZ: 2, zPlane: 0, planeOffsetsMicrometers: [-0.5, 1.5] }}
          requestedZPlane={null}
          onZPlaneChange={vi.fn()}
        />,
      )

      expect(
        screen.getByText(`1 / 2 · ${(-0.5).toLocaleString()} µm`),
      ).toBeInTheDocument()
    })
  })
})
