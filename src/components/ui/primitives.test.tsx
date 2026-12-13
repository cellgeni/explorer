import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Button,
  Card,
  Checkbox,
  Chip,
  Disclosure,
  Drawer,
  IconButton,
  InfoTip,
  Kbd,
  NumberField,
  Popover,
  Segmented,
  Select,
  Slider,
  Switch,
  Tooltip,
} from '.'

afterEach(() => {
  vi.useRealTimers()
})

describe('UI primitives', () => {
  it('requires a title on every primitive', () => {
    // tsc fails on an unused @ts-expect-error, so each line proves that
    // leaving out title is a type error.
    const noop = () => {}
    const elements = [
      // @ts-expect-error title is required
      <Button>Go</Button>,
      // @ts-expect-error title is required
      <IconButton icon="x" />,
      // @ts-expect-error title is required
      <Segmented label="Unit" value="a" options={[]} onChange={noop} />,
      // @ts-expect-error title is required
      <Select label="Scale" value="a" options={[]} onChange={noop} />,
      // @ts-expect-error title is required
      <Checkbox label="Cells" checked onChange={noop} />,
      // @ts-expect-error title is required
      <Switch label="Tooltips" checked onChange={noop} />,
      // @ts-expect-error title is required
      <Slider label="Opacity" value={1} min={0} max={1} onChange={noop} />,
      // @ts-expect-error title is required
      <NumberField label="Budget" value={1} onChange={noop} />,
      // @ts-expect-error title is required
      <Chip>SNAP25</Chip>,
      // @ts-expect-error title is required
      <Disclosure summary="Advanced">Body</Disclosure>,
      // @ts-expect-error title is required
      <Popover trigger="Share">Body</Popover>,
      // @ts-expect-error title is required
      <Tooltip>
        <span>Swatch</span>
      </Tooltip>,
      // @ts-expect-error title is required
      <Kbd>L</Kbd>,
      // @ts-expect-error title is required
      <Card>Body</Card>,
      // @ts-expect-error title is required
      <Drawer open onClose={noop}>
        Body
      </Drawer>,
      // @ts-expect-error title is required
      <InfoTip>Explanation</InfoTip>,
    ]

    expect(elements).toHaveLength(16)
  })

  it('renders buttons with a title, a type and an icon label', () => {
    const onClick = vi.fn()
    render(
      <>
        <Button title="Load the dataset" variant="primary" onClick={onClick}>
          Load Dataset
        </Button>
        <IconButton title="Close panel" icon={<svg />} />
      </>,
    )

    const button = screen.getByRole('button', { name: 'Load Dataset' })
    expect(button).toHaveAttribute('title', 'Load the dataset')
    expect(button).toHaveAttribute('type', 'button')
    expect(button).toHaveClass('ui-button--primary')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
    // An icon button's name shows as the styled Tooltip on keyboard focus,
    // which a native title never does, and does not describe it again
    // (a11y-ui review ISS-029, ISS-030). Focus after the click above is not
    // :focus-visible, and shows nothing. jsdom matches :focus-visible
    // wherever :focus matches, so the button answers as a browser would.
    const close = screen.getByRole('button', { name: 'Close panel' })
    expect(close).not.toHaveAttribute('title')
    expect(close).not.toHaveAttribute('aria-describedby')
    const matches = close.matches.bind(close)
    const afterClick = vi
      .spyOn(close, 'matches')
      .mockImplementation(
        (selectors) => selectors !== ':focus-visible' && matches(selectors),
      )
    act(() => {
      close.focus()
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
    afterClick.mockRestore()
    act(() => {
      close.blur()
    })
    fireEvent.keyDown(document.body, { key: 'Tab' })
    act(() => {
      close.focus()
    })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Close panel')
    // Only a name: Escape hides it and goes on, as to close a window.
    expect(fireEvent.keyDown(close, { key: 'Escape' })).toBe(true)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  // a11y-ui review ISS-029: a tooltip says only what the name does not, and
  // the shortcut is aria-keyshortcuts.
  it('describes a tooltip child only by what its name does not say', () => {
    render(
      <>
        <Tooltip title="Pan" detail={<Kbd title="Pan shortcut">P</Kbd>}>
          <button type="button" aria-label="Pan" aria-keyshortcuts="P">
            P
          </button>
        </Tooltip>
        <Tooltip title="Box selection: needs cells">
          <button type="button" aria-label="Box selection">
            B
          </button>
        </Tooltip>
      </>,
    )

    expect(screen.getByRole('button', { name: 'Pan' })).not.toHaveAttribute(
      'aria-describedby',
    )
    expect(
      screen.getByRole('button', { name: 'Box selection' }),
    ).toHaveAccessibleDescription('needs cells')
  })

  it('presses one segment and reports only changes', () => {
    const onChange = vi.fn()
    render(
      <Segmented
        title="Mouse coordinate unit"
        label="Mouse coordinates"
        value="um"
        options={[
          { value: 'um', label: 'µm', title: 'Micrometres' },
          { value: 'px', label: 'px', title: 'Image pixels' },
        ]}
        onChange={onChange}
      />,
    )

    const group = screen.getByRole('group', { name: 'Mouse coordinates' })
    expect(within(group).getByRole('button', { name: 'µm' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(within(group).getByRole('button', { name: 'µm' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(within(group).getByRole('button', { name: 'px' }))
    expect(onChange).toHaveBeenCalledWith('px')
  })

  it('labels a select and returns the chosen option value', () => {
    const onChange = vi.fn()
    render(
      <Select
        title="Gene expression colour scale"
        label="Colour scale"
        value="plasma"
        options={[
          { value: 'plasma', label: 'Plasma' },
          { value: 'viridis', label: 'Viridis' },
        ]}
        onChange={onChange}
      />,
    )

    const select = screen.getByRole('combobox', { name: 'Colour scale' })
    expect(select).toHaveAttribute('title', 'Gene expression colour scale')
    fireEvent.change(select, { target: { value: 'viridis' } })
    expect(onChange).toHaveBeenCalledWith('viridis')
  })

  it('reports checkbox and switch changes', () => {
    const onCheck = vi.fn()
    const onSwitch = vi.fn()
    render(
      <>
        <Checkbox
          title="Show cell boundaries"
          label="Cell boundaries"
          checked={false}
          indeterminate
          onChange={onCheck}
        />
        <Switch
          title="Show hover tooltips"
          label="Tooltips"
          checked
          onChange={onSwitch}
        />
      </>,
    )

    const checkbox = screen.getByRole('checkbox', { name: 'Cell boundaries' })
    expect(checkbox).toHaveProperty('indeterminate', true)
    fireEvent.click(checkbox)
    expect(onCheck).toHaveBeenCalledWith(true)

    const toggle = screen.getByRole('switch', { name: 'Tooltips' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(toggle)
    expect(onSwitch).toHaveBeenCalledWith(false)
  })

  it('shows the slider value and reports numbers', () => {
    const onChange = vi.fn()
    render(
      <Slider
        title="Cell fill opacity"
        label="Fill opacity"
        value={0.5}
        min={0}
        max={1}
        step={0.05}
        formatValue={(value) => `${Math.round(value * 100)}%`}
        onChange={onChange}
      />,
    )

    const slider = screen.getByRole('slider', { name: 'Fill opacity' })
    expect(screen.getByText('50%')).toBeInTheDocument()
    fireEvent.change(slider, { target: { value: '0.75' } })
    expect(onChange).toHaveBeenCalledWith(0.75)
  })

  // A log-scale depth slider at -2 shows ×0.25 and must say so (EXP-061).
  it('announces the slider value as shown', () => {
    render(
      <Slider
        title="Depth scale"
        label="Depth"
        value={-2}
        min={-3}
        max={3}
        formatValue={(value) => `×${String(2 ** value)}`}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('slider', { name: 'Depth' })).toHaveAttribute(
      'aria-valuetext',
      '×0.25',
    )
    // The visible value is not a second live region (a11y-ui review ISS-006).
    expect(screen.getByText('×0.25')).toHaveAttribute('aria-live', 'off')
  })

  it('commits a number field on Enter or blur, clamped, and reverts on Escape', () => {
    function Harness({ onChange }: { readonly onChange: (value: number) => void }) {
      const [value, setValue] = useState(100)
      return (
        <NumberField
          title="Exact transcript budget"
          label="Exact budget"
          value={value}
          min={1}
          max={1000}
          onChange={(next) => {
            setValue(next)
            onChange(next)
          }}
        />
      )
    }
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const input = screen.getByRole('spinbutton', { name: 'Exact budget' })

    fireEvent.change(input, { target: { value: '5' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(5)

    fireEvent.change(input, { target: { value: '5000' } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenLastCalledWith(1000)
    expect(input).toHaveValue(1000)

    fireEvent.change(input, { target: { value: '7' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue(1000)

    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(input).toHaveValue(1000)
    // Putting the value back is said too (a11y-ui review ISS-004).
    expect(input).toHaveAccessibleDescription('Range 1 to 1,000 Not a number; kept 1,000')
  })

  // a11y-ui review ISS-196: the browser reports "1e" as an empty value, which
  // cleared a field that may be empty, with nothing said.
  it('keeps a number field that may be empty when its text cannot be read', () => {
    function Harness({ onChange }: { readonly onChange: (value: number) => void }) {
      const [value, setValue] = useState(Number.NaN)
      return (
        <NumberField
          title="Cell diameter"
          label="Diameter"
          value={value}
          emptyValue={Number.NaN}
          min={1}
          unit="px"
          onChange={(next) => {
            setValue(next)
            onChange(next)
          }}
        />
      )
    }
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const input = screen.getByRole('spinbutton', { name: 'Diameter' })
    const typeUnreadable = () => {
      Object.defineProperty(input, 'validity', {
        configurable: true,
        get: () => ({ badInput: true }),
      })
      fireEvent.change(input, { target: { value: '' } })
      Object.defineProperty(input, 'validity', {
        configurable: true,
        get: () => ({ badInput: false }),
      })
    }

    fireEvent.change(input, { target: { value: '20' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(20)

    typeUnreadable()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(input).toHaveValue(20)
    expect(input).toHaveAccessibleDescription('At least 1 px Not a number; kept 20 px')

    // Cleared on purpose, the field takes its empty value.
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(Number.NaN)
  })

  it('says when a number field clamps, with its range in the description', () => {
    function Harness() {
      const [value, setValue] = useState(10)
      return (
        <NumberField
          title="Point size"
          label="Size"
          value={value}
          min={1}
          max={100}
          unit="px"
          onChange={setValue}
        />
      )
    }
    render(<Harness />)
    const input = screen.getByRole('spinbutton', { name: 'Size' })
    expect(input).toHaveAccessibleDescription('Range 1 to 100 px')

    // A clamp is said, in a live region, not only seen (a11y-ui review
    // ISS-004).
    fireEvent.change(input, { target: { value: '150' } })
    fireEvent.blur(input)
    expect(input).toHaveValue(100)
    expect(input).toHaveAccessibleDescription(
      'Range 1 to 100 px Set to 100 px, the highest allowed',
    )
    expect(screen.getByText('Set to 100 px, the highest allowed')).toHaveAttribute(
      'aria-live',
      'polite',
    )
    expect(input).not.toHaveAttribute('aria-invalid')

    // Typing again replaces it with how to apply the text (ISS-145).
    fireEvent.change(input, { target: { value: '0' } })
    expect(input).toHaveAccessibleDescription('Range 1 to 100 px Press Enter to apply')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveAccessibleDescription(
      'Range 1 to 100 px Set to 1 px, the lowest allowed',
    )
  })

  // a11y-ui review ISS-003, ISS-145: a step applies at once; typed text waits
  // for Enter or blur, and says so.
  it('applies a number field step at once and asks for Enter after typing', () => {
    const onChange = vi.fn()
    function Harness() {
      const [value, setValue] = useState(50)
      return (
        <NumberField
          title="Point size"
          label="Size"
          value={value}
          onChange={(next) => {
            setValue(next)
            onChange(next)
          }}
        />
      )
    }
    render(<Harness />)
    const input = screen.getByRole('spinbutton', { name: 'Size' })

    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.change(input, { target: { value: '51' } })
    expect(onChange).toHaveBeenLastCalledWith(51)
    expect(input).toHaveValue(51)

    // The stepper buttons: a press, then a change that is not typing.
    fireEvent.pointerDown(input)
    fireEvent.change(input, { target: { value: '52' } })
    fireEvent.pointerUp(input)
    expect(onChange).toHaveBeenLastCalledWith(52)

    fireEvent.change(input, { target: { value: '7' } })
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Press Enter to apply')).toHaveAttribute(
      'aria-live',
      'polite',
    )
    // Enter applies it and is not also a form's submit.
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
    expect(onChange).toHaveBeenLastCalledWith(7)
    expect(screen.queryByText('Press Enter to apply')).toBeNull()
  })

  // a11y-ui review ISS-070: the browser counts steps from min, so a min of 0.1
  // would make 20 a step mismatch; such a min is the field's clamp alone.
  it('leaves a min that is not a whole number of steps off the input', () => {
    render(
      <>
        <NumberField
          title="Radius"
          label="Radius"
          value={20}
          min={0.1}
          onChange={vi.fn()}
        />
        <NumberField title="DPI" label="DPI" value={300} min={30} onChange={vi.fn()} />
      </>,
    )

    expect(screen.getByRole('spinbutton', { name: 'Radius' })).not.toHaveAttribute('min')
    expect(
      screen.getByRole('spinbutton', { name: 'Radius' }),
    ).toHaveAccessibleDescription('At least 0.1')
    expect(screen.getByRole('spinbutton', { name: 'DPI' })).toHaveAttribute('min', '30')
  })

  it('defines a number field term in an InfoTip outside its label (ISS-024)', () => {
    render(
      <NumberField
        title="Boundary cell limit"
        label="Boundary limit"
        info="Outlines drawn at most."
        value={2500}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('spinbutton', { name: 'Boundary limit' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'About Boundary limit' }),
    ).toHaveAccessibleDescription('Outlines drawn at most.')
  })

  it('marks a number field invalid for a problem it shares, described by the parent', () => {
    render(
      <>
        <NumberField
          title="From"
          label="From"
          value={5}
          invalid
          describedBy="crossed"
          onChange={() => undefined}
        />
        <p id="crossed">From is above To, so nothing can match</p>
      </>,
    )
    const input = screen.getByRole('spinbutton', { name: 'From' })

    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('From is above To, so nothing can match')
  })

  it('gives a chip a toggle and a named remove button', () => {
    const onClick = vi.fn()
    const onRemove = vi.fn()
    render(
      <Chip
        title="Colour cells by SNAP25"
        selected
        onClick={onClick}
        onRemove={onRemove}
        removeTitle="Remove SNAP25"
      >
        SNAP25
      </Chip>,
    )

    expect(screen.getByRole('button', { name: 'SNAP25' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    // Pressed shows a check mark, not colour alone (a11y-ui review ISS-007).
    expect(screen.getByRole('button', { name: 'SNAP25' })).toHaveTextContent('✓')
    fireEvent.click(screen.getByRole('button', { name: 'Remove SNAP25' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('keeps disclosure content mounted while closed', () => {
    const onOpenChange = vi.fn()
    const { container } = render(
      <Disclosure
        title="Show advanced settings"
        summary="Advanced"
        onOpenChange={onOpenChange}
      >
        <input title="Search" aria-label="Search" />
      </Disclosure>,
    )

    const details = container.querySelector('details')
    expect(details).not.toHaveAttribute('open')
    expect(screen.getByLabelText('Search')).toBeInTheDocument()

    if (details === null) throw new Error('missing details')
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(onOpenChange).toHaveBeenCalledWith(true)
    expect(details).toHaveAttribute('open')
  })

  it('opens a popover, moves focus in, and closes on Escape or an outside click', () => {
    render(
      <>
        <Popover title="Share this view" trigger="Share">
          <button type="button" title="Copy the link">
            Copy Link
          </button>
        </Popover>
        <p>Outside</p>
      </>,
    )

    const trigger = screen.getByRole('button', { name: 'Share' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Share this view' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy Link' })).toHaveFocus()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()

    fireEvent.click(trigger)
    fireEvent.pointerDown(screen.getByText('Outside'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('returns focus to the trigger when a pick inside closes it (15.5-D)', () => {
    function Menu() {
      const [open, setOpen] = useState(false)
      return (
        <Popover title="Tools" trigger="Tools" open={open} onOpenChange={setOpen}>
          <button type="button" title="Box selection" onClick={() => setOpen(false)}>
            Box
          </button>
        </Popover>
      )
    }
    render(<Menu />)

    const trigger = screen.getByRole('button', { name: 'Tools' })
    fireEvent.click(trigger)
    const item = screen.getByRole('button', { name: 'Box' })
    expect(item).toHaveFocus()
    fireEvent.click(item)

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('describes its child with a tooltip shown on focus or after a hover', () => {
    vi.useFakeTimers()
    render(
      <Tooltip title="Lasso selection" detail={<Kbd title="Lasso tool">L</Kbd>}>
        <button type="button">Lasso</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Lasso' })
    const tooltip = screen.getByRole('tooltip', { hidden: true })
    expect(button).toHaveAttribute('aria-describedby', tooltip.id)
    expect(button).toHaveAccessibleDescription('Lasso selectionL')
    expect(tooltip).not.toBeVisible()

    fireEvent.focus(button)
    expect(tooltip).toBeVisible()
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(tooltip).not.toBeVisible()

    fireEvent.pointerEnter(button)
    expect(tooltip).not.toBeVisible()
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(tooltip).toBeVisible()
    fireEvent.pointerLeave(button)
    expect(tooltip).not.toBeVisible()
  })

  // WCAG 1.4.13: a tooltip shown by hovering leaves focus elsewhere, and
  // Escape still hides it (EXP-306).
  it('hides a tooltip shown by hovering when Escape is pressed elsewhere', () => {
    vi.useFakeTimers()
    render(
      <>
        <input aria-label="Elsewhere" title="Elsewhere" />
        <Tooltip title="Box selection">
          <button type="button">Box</button>
        </Tooltip>
      </>,
    )
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' })
    elsewhere.focus()
    const tooltip = screen.getByRole('tooltip', { hidden: true })

    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Box' }))
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(tooltip).toBeVisible()

    // Handled, so the press does nothing else.
    expect(fireEvent.keyDown(elsewhere, { key: 'Escape' })).toBe(false)
    expect(tooltip).not.toBeVisible()
    expect(elsewhere).toHaveFocus()
    // Hidden, the tooltip leaves Escape alone.
    expect(fireEvent.keyDown(elsewhere, { key: 'Escape' })).toBe(true)
  })

  // a11y-ui review ISS-101: an icon button whose grid or window is open
  // shows no tooltip, so a hover does not take Escape from it.
  it('shows no tooltip on an icon button whose tooltip is suppressed', () => {
    vi.useFakeTimers()
    render(
      <IconButton
        title="Collapse: back to the view (Escape)"
        aria-label="Expand collection"
        icon={<svg />}
        tooltipSuppressed
      />,
    )
    const button = screen.getByRole('button', { name: 'Expand collection' })
    fireEvent.pointerEnter(button)
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
    // Still described, as its tooltip says more than its name.
    expect(button).toHaveAccessibleDescription('Collapse: back to the view (Escape)')
  })

  it('marks the Escape that closes a popover or a shown tooltip as handled', () => {
    render(
      <>
        <Popover title="Help" trigger="?">
          Body
        </Popover>
        <Tooltip title="Lasso selection">
          <button type="button">Lasso</button>
        </Tooltip>
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: '?' }))
    // fireEvent returns false when a handler called preventDefault.
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()

    const lasso = screen.getByRole('button', { name: 'Lasso' })
    expect(fireEvent.keyDown(lasso, { key: 'Escape' })).toBe(true)
    fireEvent.focus(lasso)
    expect(fireEvent.keyDown(lasso, { key: 'Escape' })).toBe(false)
  })

  it('explains a term from a small button, on focus or hover', () => {
    render(<InfoTip title="Min QV">Quality value, on the Phred scale.</InfoTip>)

    const button = screen.getByRole('button', { name: 'About Min QV' })
    expect(button).toHaveAccessibleDescription('Quality value, on the Phred scale.')
    const tooltip = screen.getByRole('tooltip', { hidden: true })
    expect(tooltip).toHaveClass('ui-tooltip--wide')
    // Drawn at the end of the page, so no scrolling panel cuts it off
    // (a11y-ui review ISS-019, ISS-020).
    expect(tooltip.parentElement).toBe(document.body)
    expect(tooltip).not.toBeVisible()

    fireEvent.focus(button)
    expect(tooltip).toBeVisible()
  })

  it('defines a select term in an InfoTip outside its label (ISS-149)', () => {
    render(
      <Select
        title="How values are shown"
        label="Scale"
        info="log1p shows log(1 + value)."
        value="log1p"
        options={[{ value: 'log1p', label: 'log1p' }]}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('combobox', { name: 'Scale' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'About Scale' }),
    ).toHaveAccessibleDescription('log1p shows log(1 + value).')
  })

  // A tap shows it where the browser does not focus the button, as Safari
  // does not (a11y-ui review ISS-021).
  it('shows an InfoTip on a click or tap until a second one or a press elsewhere', () => {
    render(
      <>
        <InfoTip title="Min QV">Quality value, on the Phred scale.</InfoTip>
        <p>Elsewhere</p>
      </>,
    )
    const button = screen.getByRole('button', { name: 'About Min QV' })
    const tooltip = screen.getByRole('tooltip', { hidden: true })

    // A tap: the pointer enters, leaves as the finger lifts, then clicks,
    // and the button never takes focus.
    fireEvent.pointerEnter(button)
    fireEvent.pointerLeave(button)
    fireEvent.click(button)
    expect(button).not.toHaveFocus()
    expect(tooltip).toBeVisible()
    // A click on the tooltip itself keeps it; a second tap hides it.
    fireEvent.click(tooltip)
    expect(tooltip).toBeVisible()
    fireEvent.click(button)
    expect(tooltip).not.toBeVisible()

    // A press on the tooltip that takes focus from the button, as in
    // Chromium and Firefox, keeps it too.
    fireEvent.click(button)
    fireEvent.pointerDown(tooltip)
    fireEvent.blur(button)
    fireEvent.click(tooltip)
    expect(tooltip).toBeVisible()
    fireEvent.pointerDown(screen.getByText('Elsewhere'))
    expect(tooltip).not.toBeVisible()

    // A plain tooltip, such as a tool's, does not stay after a click.
    render(
      <Tooltip title="Lasso selection">
        <button type="button">Lasso</button>
      </Tooltip>,
    )
    const lasso = screen.getByRole('button', { name: 'Lasso' })
    fireEvent.pointerEnter(lasso)
    fireEvent.pointerLeave(lasso)
    fireEvent.click(lasso)
    expect(screen.getByText('Lasso selection')).not.toBeVisible()
  })

  // A click on a tooltip drawn at the end of the page is not a click outside
  // the popover its anchor is in.
  it('keeps a popover open for a click on a tooltip shown inside it', () => {
    render(
      <Popover title="Settings" trigger="Settings">
        <InfoTip title="Boundary limit">Outlines drawn at most.</InfoTip>
      </Popover>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.getByRole('tooltip')).toBeVisible()
    fireEvent.pointerDown(screen.getByRole('tooltip'))
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()

    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  // One Escape stack, newest first (a11y-ui review ISS-022).
  it('hides a tooltip shown in a popover before the popover closes', () => {
    render(
      <Popover title="Settings" trigger="Settings">
        <InfoTip title="Boundary limit">Outlines drawn at most.</InfoTip>
      </Popover>,
    )

    const trigger = screen.getByRole('button', { name: 'Settings' })
    fireEvent.click(trigger)
    const tip = screen.getByRole('button', { name: 'About Boundary limit' })
    expect(tip).toHaveFocus()
    expect(screen.getByRole('tooltip')).toBeVisible()

    expect(fireEvent.keyDown(tip, { key: 'Escape' })).toBe(false)
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.getByRole('tooltip', { hidden: true })).not.toBeVisible()
    expect(tip).toHaveFocus()

    fireEvent.keyDown(tip, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  // In a popover, a text field takes the first Escape and leaves it, putting
  // back what was typed (ISS-005, ISS-023, ISS-031).
  it('gives a field in a popover the first Escape, without committing it', () => {
    function Harness({ onChange }: { readonly onChange: (value: number) => void }) {
      const [value, setValue] = useState(300)
      return (
        <Popover title="Screenshot" trigger="Screenshot">
          <NumberField
            title="Resolution"
            label="DPI"
            value={value}
            onChange={(next) => {
              setValue(next)
              onChange(next)
            }}
          />
          <select title="Format" aria-label="Format">
            <option>PNG</option>
          </select>
        </Popover>
      )
    }
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    const trigger = screen.getByRole('button', { name: 'Screenshot' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Screenshot' })
    const field = screen.getByRole('spinbutton', { name: 'DPI' })
    expect(field).toHaveFocus()
    fireEvent.change(field, { target: { value: '777' } })

    expect(fireEvent.keyDown(field, { key: 'Escape' })).toBe(false)
    expect(dialog).toBeInTheDocument()
    expect(dialog).toHaveFocus()
    expect(field).toHaveValue(300)
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()

    // A closed select has no use for Escape, so it closes the popover at
    // once, as in the drawer and the windows.
    fireEvent.click(trigger)
    screen.getByRole('combobox', { name: 'Format' }).focus()
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Format' }), {
      key: 'Escape',
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  // One popover at a time, so ? over Settings shows only Help (ISS-025).
  it('closes an open popover when another opens, except one it holds', () => {
    function Harness() {
      const [help, setHelp] = useState(false)
      return (
        <>
          <Popover title="Settings" trigger="Settings">
            <button type="button" title="Show Help" onClick={() => setHelp(true)}>
              Open Help
            </button>
            <Popover title="Units" trigger="Units">
              <button type="button" title="Micrometres">
                µm
              </button>
            </Popover>
          </Popover>
          <Popover title="Help" trigger="?" open={help} onOpenChange={setHelp}>
            <button type="button" title="Shortcuts">
              Shortcuts
            </button>
          </Popover>
        </>
      )
    }
    render(<Harness />)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    // A popover opened from inside Settings keeps Settings open; Escape
    // closes the newer one first.
    fireEvent.click(screen.getByRole('button', { name: 'Units' }))
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'µm' })).toHaveFocus()
    fireEvent.keyDown(screen.getByRole('button', { name: 'µm' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Units' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()

    // Help opening, as from its ? key, closes Settings and keeps focus.
    fireEvent.click(screen.getByRole('button', { name: 'Open Help' }))
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Help' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Shortcuts' })).toHaveFocus()

    fireEvent.keyDown(screen.getByRole('button', { name: 'Shortcuts' }), {
      key: 'Escape',
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: '?' })).toHaveFocus()
  })

  it('names a card by its title and closes it', () => {
    const onClose = vi.fn()
    render(
      <Card title="Selection 1" subtitle="6,229 cells" onClose={onClose}>
        Body
      </Card>,
    )

    expect(screen.getByRole('region', { name: 'Selection 1' })).toHaveTextContent(
      '6,229 cells',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close Selection 1' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('opens a drawer with focus inside and returns focus when it closes', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" title="Dataset info" onClick={() => setOpen(true)}>
            Info
          </button>
          <Drawer title="Dataset" open={open} onClose={() => setOpen(false)}>
            <input title="Dataset URL" aria-label="Dataset URL" />
          </Drawer>
        </>
      )
    }
    render(<Harness />)

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Dataset URL')).toBeInTheDocument()

    const opener = screen.getByRole('button', { name: 'Info' })
    opener.focus()
    fireEvent.click(opener)
    const drawer = screen.getByRole('dialog', { name: 'Dataset' })
    expect(within(drawer).getByRole('button', { name: 'Close Dataset' })).toHaveFocus()

    // Esc in a field leaves the field first (15.5-B).
    const field = within(drawer).getByLabelText('Dataset URL')
    field.focus()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(drawer).toBeVisible()
    expect(drawer).toHaveFocus()
    // Marked for its ring, in every browser (a11y-ui review ISS-033).
    expect(drawer).toHaveAttribute('data-key-focus')

    fireEvent.keyDown(drawer, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
    expect(drawer).not.toHaveAttribute('data-key-focus')
  })

  // a11y-ui review ISS-036: a click that leaves focus on the page, as in
  // Safari, opened the drawer from the button pressed.
  it('returns focus to the button pressed when the click did not focus it', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" title="Dataset info" onClick={() => setOpen(!open)}>
            Info
          </button>
          <Drawer title="Dataset" open={open} onClose={() => setOpen(false)}>
            <p>Facts</p>
          </Drawer>
        </>
      )
    }
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Info' })

    fireEvent.pointerDown(opener)
    fireEvent.click(opener)
    const drawer = screen.getByRole('dialog', { name: 'Dataset' })
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
    })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close Dataset' }))
    expect(opener).toHaveFocus()
  })

  // a11y-ui review ISS-034: a popover is left open behind the focus no more,
  // and an Escape from elsewhere does not pull focus back to its trigger.
  it('closes a popover when focus moves to a control outside it', () => {
    render(
      <>
        <Popover title="Help" trigger="Help">
          <a href="#guide">Guide</a>
        </Popover>
        <button type="button" title="Settings">
          Settings
        </button>
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    expect(screen.getByRole('link', { name: 'Guide' })).toHaveFocus()
    const settings = screen.getByRole('button', { name: 'Settings' })
    act(() => {
      settings.focus()
    })
    expect(screen.queryByRole('dialog', { name: 'Help' })).toBeNull()
    expect(settings).toHaveFocus()
  })
})
