import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GeneOptionList } from './GeneOptionList'

describe('GeneOptionList', () => {
  it('virtualizes all gene options while allowing scroll-through selection', () => {
    const genes = Array.from(
      { length: 200 },
      (_value, index) => `Gene${String(index).padStart(3, '0')}`,
    )
    const onToggleGene = vi.fn()

    render(
      <GeneOptionList genes={genes} selectedGenes={[]} onToggleGene={onToggleGene} />,
    )

    const list = screen.getByRole('list', { name: 'Gene options' })

    expect(within(list).getByRole('button', { name: 'Gene000' })).toBeInTheDocument()
    // Each rendered row says where it is among all 200.
    expect(within(list).getAllByRole('listitem')[0]).toHaveAttribute(
      'aria-setsize',
      '200',
    )
    expect(within(list).queryByRole('button', { name: 'Gene199' })).toBeNull()

    fireEvent.scroll(list, { target: { scrollTop: 200 * 28 } })

    const lastGene = within(list).getByRole('button', { name: 'Gene199' })
    fireEvent.click(lastGene, { detail: 1 })

    // A mouse click, not Enter or Space.
    expect(onToggleGene).toHaveBeenCalledWith('Gene199', false)
  })

  // One Tab stop, and keys move between options, rows not drawn included
  // (a11y-ui review ISS-086).
  it('is one Tab stop with arrow, Home, End and type-ahead movement', () => {
    const genes = [
      ...Array.from(
        { length: 50 },
        (_value, index) => `Gene${String(index).padStart(2, '0')}`,
      ),
      'Pecam1',
      'Ptprc',
    ]
    render(<GeneOptionList genes={genes} selectedGenes={[]} onToggleGene={vi.fn()} />)
    const list = screen.getByRole('list', { name: 'Gene options' })
    const tabStops = () =>
      within(list)
        .getAllByRole('button')
        .filter((button) => button.tabIndex === 0)
        .map((button) => button.textContent)

    expect(tabStops()).toEqual(['Gene00'])
    const first = within(list).getByRole('button', { name: 'Gene00' })
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(within(list).getByRole('button', { name: 'Gene01' })).toHaveFocus()
    expect(tabStops()).toEqual(['Gene01'])

    fireEvent.keyDown(document.activeElement ?? list, { key: 'End' })
    expect(within(list).getByRole('button', { name: 'Ptprc' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement ?? list, { key: 'Home' })
    expect(within(list).getByRole('button', { name: 'Gene00' })).toHaveFocus()

    fireEvent.keyDown(document.activeElement ?? list, { key: 'p' })
    expect(within(list).getByRole('button', { name: 'Pecam1' })).toHaveFocus()
    // A second letter in the same run narrows the match.
    fireEvent.keyDown(document.activeElement ?? list, { key: 't' })
    expect(within(list).getByRole('button', { name: 'Ptprc' })).toHaveFocus()
    expect(tabStops()).toEqual(['Ptprc'])
  })

  // The buttons grow with the font size and text spacing; the rows follow
  // the one measured rather than overlap (EXP-308).
  it('spaces the rows by the height of their buttons', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(31)
    const genes = Array.from({ length: 20 }, (_value, index) => `Gene${index}`)
    render(<GeneOptionList genes={genes} selectedGenes={[]} onToggleGene={vi.fn()} />)

    const list = screen.getByRole('list', { name: 'Gene options' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[1]).toHaveStyle({ top: '35px' })
    expect(list).toHaveStyle({ height: `${7 * 35}px` })
    vi.restoreAllMocks()
  })

  it('keeps the rows under the scroll position when a picked gene leaves the list', () => {
    const genes = Array.from(
      { length: 200 },
      (_value, index) => `Gene${String(index).padStart(3, '0')}`,
    )
    const { rerender } = render(
      <GeneOptionList genes={genes} selectedGenes={[]} onToggleGene={vi.fn()} />,
    )
    const list = screen.getByRole('list', { name: 'Gene options' })

    fireEvent.scroll(list, { target: { scrollTop: 150 * 28 } })
    expect(within(list).getByRole('button', { name: 'Gene150' })).toBeInTheDocument()

    // Picking Gene150 takes it out of the list; the list stays scrolled.
    rerender(
      <GeneOptionList
        genes={genes.filter((gene) => gene !== 'Gene150')}
        selectedGenes={['Gene150']}
        onToggleGene={vi.fn()}
      />,
    )

    expect(within(list).getByRole('button', { name: 'Gene151' })).toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: 'Gene000' })).toBeNull()
  })

  it('starts a new search at the top', () => {
    const genes = Array.from(
      { length: 200 },
      (_value, index) => `Gene${String(index).padStart(3, '0')}`,
    )
    const { rerender } = render(
      <GeneOptionList
        genes={genes}
        selectedGenes={[]}
        scrollResetKey=""
        onToggleGene={vi.fn()}
      />,
    )
    const list = screen.getByRole('list', { name: 'Gene options' })

    fireEvent.scroll(list, { target: { scrollTop: 150 * 28 } })
    rerender(
      <GeneOptionList
        genes={genes.slice(100)}
        selectedGenes={[]}
        scrollResetKey="gene1"
        onToggleGene={vi.fn()}
      />,
    )

    expect(list.scrollTop).toBe(0)
    expect(within(list).getByRole('button', { name: 'Gene100' })).toBeInTheDocument()
  })

  it('names a gene alias in the option tooltip', () => {
    render(
      <GeneOptionList
        genes={['ACTB', 'MYH7']}
        selectedGenes={[]}
        aliases={new Map([['MYH7', 'ENSG00000092054']])}
        onToggleGene={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'MYH7' })).toHaveAttribute(
      'title',
      'MYH7 (ENSG00000092054)',
    )
    expect(screen.getByRole('button', { name: 'ACTB' })).toHaveAttribute('title', 'ACTB')
  })

  it('shows an empty state when no genes match', () => {
    render(<GeneOptionList genes={[]} selectedGenes={[]} onToggleGene={vi.fn()} />)

    expect(screen.getByText('No matching genes')).toBeInTheDocument()
  })
})
