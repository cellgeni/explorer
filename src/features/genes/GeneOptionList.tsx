import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { geneMatchedByAlias } from './geneControlsModel'

// The row pitch at the default font size: 24 px buttons 4 px apart. The
// buttons grow with the font size and text spacing, and the pitch follows
// the first one drawn (EXP-308).
const GENE_OPTION_ROW_HEIGHT = 28
const GENE_OPTION_ROW_GAP = 4
const GENE_OPTION_VISIBLE_ROWS = 7
const GENE_OPTION_OVERSCAN_ROWS = 4
// How long typing pauses before the result is announced.
const GENE_OPTION_ANNOUNCE_DELAY_MS = 500
// How long a pause ends a type-ahead run of letters.
const GENE_OPTION_TYPE_AHEAD_MS = 500

interface GeneOptionListProps {
  readonly genes: readonly string[]
  readonly selectedGenes: readonly string[]
  readonly aliases?: ReadonlyMap<string, string> | undefined
  readonly ariaLabel?: string
  // Empty hides the line.
  readonly emptyMessage?: string
  // The search the list answers: announced as it settles, and an option it
  // found by its alias shows the alias.
  readonly search?: string
  // A change, such as a new search, scrolls the list back to the top.
  readonly scrollResetKey?: string
  // `keyboard` when the pick came from Enter or Space.
  readonly onToggleGene: (gene: string, keyboard: boolean) => void
}

export function GeneOptionList({
  genes,
  selectedGenes,
  aliases,
  ariaLabel = 'Gene options',
  emptyMessage = 'No matching genes',
  search = '',
  scrollResetKey = '',
  onToggleGene,
}: GeneOptionListProps) {
  // A search's result, said once typing pauses: the empty text, or how many
  // genes it found (a11y-ui review ISS-075).
  const result =
    search.trim() === ''
      ? ''
      : genes.length === 0
        ? emptyMessage
        : `${genes.length.toLocaleString()} ${genes.length === 1 ? 'gene' : 'genes'}`
  const [announced, setAnnounced] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAnnounced(result)
    }, GENE_OPTION_ANNOUNCE_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [result])
  // There from the first key, so the text it gets is announced.
  const status =
    result === '' && announced === '' ? null : (
      <p className="visually-hidden" role="status">
        {announced}
      </p>
    )
  const listRef = useRef<HTMLDivElement>(null)
  const scrollResetKeyRef = useRef(scrollResetKey)
  const [scrollTop, setScrollTop] = useState(0)
  const [rowHeight, setRowHeight] = useState(GENE_OPTION_ROW_HEIGHT)
  const measureRow = useCallback((button: HTMLButtonElement | null) => {
    if (button === null) return
    const measure = () => {
      const height = button.offsetHeight
      if (height > 0) setRowHeight(height + GENE_OPTION_ROW_GAP)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(button)
    return () => {
      observer.disconnect()
    }
  }, [])
  const selectedGeneSet = useMemo(() => new Set(selectedGenes), [selectedGenes])
  // Where a gene was picked, so focus can stay in the list when the gene
  // leaves it with its button (EXP-294).
  const pickedIndexRef = useRef<number | null>(null)
  // The list is one Tab stop: the option last focused takes it, and arrows,
  // Home, End, Page Up, Page Down and typed letters move between options,
  // rows not drawn included (a11y-ui review ISS-086).
  const [activeIndex, setActiveIndex] = useState(0)
  const focusIndexRef = useRef<number | null>(null)
  const typeAheadRef = useRef({ text: '', at: 0 })

  // The rows drawn follow the list's own scroll position whenever the genes
  // change. Picking a gene takes it out of the list but leaves the list
  // scrolled, so rows drawn for the top would leave the box looking empty.
  useLayoutEffect(() => {
    const list = listRef.current

    const pickedIndex = pickedIndexRef.current
    pickedIndexRef.current = null

    if (scrollResetKeyRef.current !== scrollResetKey) {
      scrollResetKeyRef.current = scrollResetKey
      if (list !== null) list.scrollTop = 0
      setActiveIndex(0)
    } else if (
      pickedIndex !== null &&
      genes.length > 0 &&
      (document.activeElement === null || document.activeElement === document.body)
    ) {
      // The gene now in the picked one's place, which is drawn, as the list
      // has not scrolled.
      const index = Math.min(pickedIndex, genes.length - 1)
      list
        ?.querySelector<HTMLButtonElement>(`[aria-posinset="${index + 1}"] button`)
        ?.focus()
    }

    setScrollTop(list?.scrollTop ?? 0)
  }, [genes, scrollResetKey])

  // An option moved to by key is drawn once the list has scrolled to it.
  useLayoutEffect(() => {
    const index = focusIndexRef.current
    if (index === null) return
    focusIndexRef.current = null
    listRef.current
      ?.querySelector<HTMLButtonElement>(`[aria-posinset="${index + 1}"] button`)
      ?.focus()
  })

  if (genes.length === 0) {
    return (
      <>
        {status}
        {emptyMessage === '' ? null : (
          <div className="gene-option-list">
            <span className="option-empty">{emptyMessage}</span>
          </div>
        )}
      </>
    )
  }

  const viewportHeight = Math.min(genes.length, GENE_OPTION_VISIBLE_ROWS) * rowHeight
  const totalHeight = genes.length * rowHeight
  const maxScrollTop = Math.max(0, totalHeight - viewportHeight)
  const currentScrollTop = Math.min(scrollTop, maxScrollTop)
  const startIndex = Math.max(
    0,
    Math.floor(currentScrollTop / rowHeight) - GENE_OPTION_OVERSCAN_ROWS,
  )
  const endIndex = Math.min(
    genes.length,
    startIndex +
      GENE_OPTION_VISIBLE_ROWS +
      GENE_OPTION_OVERSCAN_ROWS +
      GENE_OPTION_OVERSCAN_ROWS,
  )
  const visibleGenes = genes.slice(startIndex, endIndex)
  // The Tab stop: the active option where it is drawn, else the first row in
  // view, so Tab never skips the list after a scroll.
  const active = Math.min(activeIndex, genes.length - 1)
  const firstInView = Math.min(genes.length - 1, Math.floor(currentScrollTop / rowHeight))
  const tabIndexAt = active >= startIndex && active < endIndex ? active : firstInView

  const moveTo = (index: number) => {
    const next = Math.max(0, Math.min(genes.length - 1, index))
    const list = listRef.current
    if (list !== null) {
      const top = next * rowHeight
      if (top < list.scrollTop) list.scrollTop = top
      else if (top + rowHeight > list.scrollTop + viewportHeight) {
        list.scrollTop = top + rowHeight - viewportHeight
      }
      setScrollTop(list.scrollTop)
    }
    focusIndexRef.current = next
    setActiveIndex(next)
  }

  // The next gene starting with the letters typed in a run, after the
  // focused one for a first letter.
  const typeAhead = (key: string, from: number) => {
    const now = Date.now()
    const run = typeAheadRef.current
    const text = now - run.at > GENE_OPTION_TYPE_AHEAD_MS ? key : `${run.text}${key}`
    typeAheadRef.current = { text, at: now }
    const prefix = text.toLocaleLowerCase()
    const start = text.length === 1 ? from + 1 : from
    for (let step = 0; step < genes.length; step += 1) {
      const index = (start + step) % genes.length
      if (genes[index]?.toLocaleLowerCase().startsWith(prefix)) return index
    }
    return null
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = Number(
      event.target instanceof HTMLElement
        ? event.target.closest('[aria-posinset]')?.getAttribute('aria-posinset')
        : undefined,
    )
    if (!Number.isFinite(from) || from < 1) return
    const index = from - 1
    const page = GENE_OPTION_VISIBLE_ROWS - 1
    const next =
      event.key === 'ArrowDown'
        ? index + 1
        : event.key === 'ArrowUp'
          ? index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? genes.length - 1
              : event.key === 'PageDown'
                ? index + page
                : event.key === 'PageUp'
                  ? index - page
                  : event.key.length === 1 &&
                      event.key !== ' ' &&
                      !event.ctrlKey &&
                      !event.metaKey &&
                      !event.altKey
                    ? typeAhead(event.key, index)
                    : undefined
    if (next === undefined) return
    // Taken from the app's single-key shortcuts, which skip a handled key.
    event.preventDefault()
    if (next !== null) moveTo(next)
  }

  return (
    <>
      {status}
      {/* A list, so each option says where it is among all the genes, as
        only some rows are rendered (15.5-D: a button cannot carry that). */}
      <div
        ref={listRef}
        className="gene-option-list is-virtualized"
        role="list"
        aria-label={ariaLabel}
        onKeyDown={handleKeyDown}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop)
        }}
        style={{ height: `${viewportHeight}px` }}
      >
        <div className="gene-option-list-spacer" style={{ height: `${totalHeight}px` }}>
          {visibleGenes.map((gene, visibleIndex) => {
            const geneIndex = startIndex + visibleIndex
            const alias = aliases?.get(gene)
            const byAlias = geneMatchedByAlias(gene, search, alias)

            return (
              <div
                key={gene}
                role="listitem"
                className="gene-option-item"
                aria-setsize={genes.length}
                aria-posinset={geneIndex + 1}
                style={{ top: `${geneIndex * rowHeight}px` }}
              >
                <button
                  ref={visibleIndex === 0 ? measureRow : undefined}
                  type="button"
                  className={selectedGeneSet.has(gene) ? 'selected' : undefined}
                  title={alias === undefined ? gene : `${gene} (${alias})`}
                  tabIndex={geneIndex === tabIndexAt ? 0 : -1}
                  onFocus={() => {
                    setActiveIndex(geneIndex)
                  }}
                  onClick={(event) => {
                    pickedIndexRef.current = geneIndex
                    // A click from Enter or Space has no click count.
                    onToggleGene(gene, event.detail === 0)
                  }}
                >
                  {gene}
                  {byAlias ? (
                    <>
                      {' '}
                      <small className="gene-option-alias">{alias}</small>
                    </>
                  ) : null}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
