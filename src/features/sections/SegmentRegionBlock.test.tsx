import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { testSegmentRegionModel as segmentRegion } from '../../test/sectionModels'
import { runAnnouncement } from '../segmentation/segmentRegionModel'
import type { SegmentRegionModel } from '../segmentation/useSegmentRegion'
import { SegmentRegionBlock } from './SegmentRegionBlock'

const RESULT = {
  cellCount: 25,
  previewLabel: 'Cellpose-SAM preview',
  summary: '25 cells · 800 × 600 px at level 0 · Cellpose-SAM 4.2 s, 1 tile',
  stale: false,
  updating: false,
}

// The live region an element is announced through, or null.
function liveRegion(element: HTMLElement): Element | null {
  return element.closest('[role="status"], [role="alert"]')
}

function downloading(progress: number): SegmentRegionModel['status'] {
  return {
    kind: 'running',
    step: 'Downloading Cellpose-SAM',
    detail: `Downloading Cellpose-SAM: ${Math.round(progress * 617).toString()} of 617 MB`,
    progress,
  }
}

describe('SegmentRegionBlock', () => {
  it('announces a run at its steps and every 10%, not each megabyte', () => {
    const { rerender } = render(
      <SegmentRegionBlock model={segmentRegion({ status: downloading(0.41) })} />,
    )
    const live = screen.getByRole('status')

    expect(live).toHaveTextContent('Downloading Cellpose-SAM, 40%')
    rerender(<SegmentRegionBlock model={segmentRegion({ status: downloading(0.43) })} />)

    // The line on screen gives the megabytes; the announcement waits for 50%.
    expect(screen.getByText(/265 of 617 MB/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toBe(live)
    expect(live).toHaveTextContent('Downloading Cellpose-SAM, 40%')
    rerender(<SegmentRegionBlock model={segmentRegion({ status: downloading(0.5) })} />)

    expect(live).toHaveTextContent('Downloading Cellpose-SAM, 50%')
    rerender(<SegmentRegionBlock model={segmentRegion()} />)

    expect(live).toBeEmptyDOMElement()
  })

  it('announces a step without progress by its name', () => {
    expect(
      runAnnouncement({
        kind: 'running',
        step: 'Computing masks',
        detail: 'Computing masks',
      }),
    ).toBe('Computing masks')
    expect(runAnnouncement({ kind: 'idle' })).toBe('')
  })

  it('announces the stale notice through a region that was already there', () => {
    const { rerender } = render(
      <SegmentRegionBlock model={segmentRegion({ result: RESULT })} />,
    )
    const regions = within(screen.getByRole('group', { name: 'Preview' })).getAllByRole(
      'status',
    )
    rerender(
      <SegmentRegionBlock
        model={segmentRegion({ result: { ...RESULT, stale: true } })}
      />,
    )
    const notice = screen.getByText(/changed since this run/)

    expect(regions).toContain(liveRegion(notice))
  })

  it("announces the run's outlines over the limit where it said it was reading them", () => {
    const compared = (comparison: SegmentRegionModel['comparison']) =>
      segmentRegion({
        result: RESULT,
        compareOptions: [{ value: 'cells', label: 'Cells' }],
        compare: 'cells',
        comparison,
      })
    const { rerender } = render(
      <SegmentRegionBlock model={compared({ kind: 'reading' })} />,
    )
    const region = liveRegion(screen.getByText(/Reading the run's cells/))

    expect(region).not.toBeNull()
    rerender(
      <SegmentRegionBlock model={compared({ kind: 'over-limit', count: 120_000 })} />,
    )

    expect(liveRegion(screen.getByText(/over the boundary limit/))).toBe(region)
  })

  it('names what a link lacks above the inputs it names', () => {
    render(
      <SegmentRegionBlock
        model={segmentRegion({
          linkNotice: 'The link or manifest names what this image does not have: CD8.',
        })}
      />,
    )
    const notice = screen.getByText(/does not have: CD8/)
    const input = screen.getByRole('group', { name: 'Input 1' })

    expect(notice).toHaveAttribute('role', 'status')
    expect(
      notice.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('says why Run is off when no input has a channel', () => {
    const { rerender } = render(<SegmentRegionBlock model={segmentRegion()} />)

    expect(screen.getByRole('button', { name: 'Run' })).toHaveAccessibleDescription(
      'Run Cellpose-SAM on the region',
    )
    rerender(<SegmentRegionBlock model={segmentRegion({ inputs: [] })} />)
    const run = screen.getByRole('button', { name: 'Run' })

    expect(run).toBeDisabled()
    expect(run).toHaveAccessibleDescription('Add a channel to an input to run.')
  })

  it('names the preview colour on screen', () => {
    render(<SegmentRegionBlock model={segmentRegion({ result: RESULT })} />)
    const color = screen.getByLabelText('Preview colour')

    expect(color).toHaveAttribute('type', 'color')
    expect(color).not.toHaveAttribute('aria-label')
    // Its one label (a11y-ui review ISS-198).
    expect((color as HTMLInputElement).labels).toHaveLength(1)
    expect(screen.getByText('Preview colour', { selector: 'label' })).toBeVisible()
  })

  it('draws its remove buttons as a cross, not the letter x', () => {
    render(<SegmentRegionBlock model={segmentRegion({ result: RESULT })} />)
    const buttons = [
      screen.getByRole('button', { name: 'Remove DAPI from input 1' }),
      screen.getByRole('button', { name: 'Remove the preview' }),
    ]

    for (const button of buttons) {
      expect(button).toHaveTextContent(/^$/)
      expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
    }
  })

  // Controls that took themselves away left focus on the page (a11y-ui
  // review ISS-185).
  describe('hands focus on', () => {
    function press(name: string) {
      const button = screen.getByRole('button', { name })
      button.focus()
      fireEvent.click(button)
    }

    it('from Run to the question, the progress, and the preview', () => {
      const { rerender } = render(<SegmentRegionBlock model={segmentRegion()} />)
      const show = (changes: Partial<SegmentRegionModel>) => {
        rerender(<SegmentRegionBlock model={segmentRegion(changes)} />)
      }

      press('Run')
      show({ status: { kind: 'confirm-download' } })
      expect(screen.getByRole('button', { name: 'Download' })).toHaveFocus()

      press('Download')
      show({ status: downloading(0) })
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()

      show({ status: downloading(0.5) })
      show({ result: RESULT })
      expect(screen.getByRole('checkbox', { name: 'Cellpose-SAM preview' })).toHaveFocus()
    })

    it('back to Run from Cancel, the preview, the replace question and Remove Model', () => {
      const { rerender } = render(
        <SegmentRegionBlock model={segmentRegion({ status: downloading(0.2) })} />,
      )
      const show = (changes: Partial<SegmentRegionModel>) => {
        rerender(<SegmentRegionBlock model={segmentRegion(changes)} />)
      }
      const run = () => screen.getAllByRole('button', { name: 'Run' })[0]

      press('Cancel')
      show({})
      expect(run()).toHaveFocus()

      show({ status: { kind: 'confirm-size', width: 3_000, height: 3_000 } })
      press('Cancel')
      show({})
      expect(run()).toHaveFocus()

      show({ result: RESULT })
      press('Remove the preview')
      show({})
      expect(run()).toHaveFocus()

      show({ result: RESULT, confirmingReplace: true })
      press('Cancel')
      show({ result: RESULT })
      expect(screen.getByRole('button', { name: 'Use as Segmentation' })).toHaveFocus()

      show({ result: RESULT, confirmingReplace: true })
      press('Replace')
      show({})
      expect(run()).toHaveFocus()

      press('Remove Model')
      show({ modelKept: false })
      expect(run()).toHaveFocus()
    })

    // Inputs as the hook gives them: one with no channel is removed.
    it("within an input, from an `x` to the next, and from Add to the channel's `x`", () => {
      const { rerender } = render(
        <SegmentRegionBlock
          model={segmentRegion({
            inputs: [{ channels: ['dapi', 'cd45'], merge: 'max' }],
          })}
        />,
      )
      const show = (channels: string[]) => {
        rerender(
          <SegmentRegionBlock
            model={segmentRegion({ inputs: [{ channels, merge: 'max' }] })}
          />,
        )
      }

      press('Remove DAPI from input 1')
      show(['cd45'])
      expect(
        screen.getByRole('button', { name: 'Remove CD45 from input 1' }),
      ).toHaveFocus()

      const add = screen.getByRole('combobox', { name: 'Add to input 1' })
      add.focus()
      fireEvent.change(add, { target: { value: 'dapi' } })
      show(['cd45', 'dapi'])
      expect(
        screen.getByRole('button', { name: 'Remove DAPI from input 1' }),
      ).toHaveFocus()
    })

    // The input went with its only channel, and its own hand-off with it
    // (a11y-ui review RT-401).
    it("from an input's only channel to the next input, the one before, or Add Input", () => {
      const input = (key: string) => ({ channels: [key], merge: 'max' as const })
      const { rerender } = render(
        <SegmentRegionBlock
          model={segmentRegion({ inputs: [input('dapi'), input('cd45')] })}
        />,
      )
      const show = (inputs: SegmentRegionModel['inputs']) => {
        rerender(<SegmentRegionBlock model={segmentRegion({ inputs })} />)
      }

      press('Remove CD45 from input 2')
      show([input('dapi')])
      expect(
        screen.getByRole('button', { name: 'Remove DAPI from input 1' }),
      ).toHaveFocus()

      show([input('dapi'), input('cd45')])
      press('Remove DAPI from input 1')
      show([input('cd45')])
      expect(
        screen.getByRole('button', { name: 'Remove CD45 from input 1' }),
      ).toHaveFocus()

      press('Remove CD45 from input 1')
      show([])
      expect(screen.getByRole('button', { name: 'Add Input' })).toHaveFocus()
    })

    it('from Add Input, once it has gone, to the new input', () => {
      const two = [
        { channels: ['dapi'], merge: 'max' as const },
        { channels: ['cd45'], merge: 'max' as const },
      ]
      const { rerender } = render(
        <SegmentRegionBlock model={segmentRegion({ inputs: two })} />,
      )

      press('Add Input')
      rerender(
        <SegmentRegionBlock
          model={segmentRegion({
            inputs: [...two, { channels: ['dapi'], merge: 'max' }],
          })}
        />,
      )

      expect(screen.queryByRole('button', { name: 'Add Input' })).not.toBeInTheDocument()
      expect(screen.getByRole('combobox', { name: 'Add to input 3' })).toHaveFocus()
    })
  })

  // The group ran to some 40 controls before Run (a11y-ui review ISS-195).
  it('folds the diameter, normalisation, thresholds and export away', () => {
    const { rerender } = render(<SegmentRegionBlock model={segmentRegion()} />)
    const part = (name: string) =>
      screen.getByText(name, { selector: 'summary span' }).closest('details')

    expect(part('Diameter and normalisation')).not.toHaveAttribute('open')
    expect(part('Diameter and normalisation')).toHaveTextContent('Defaults')
    expect(screen.getByLabelText('Diameter')).not.toBeVisible()
    expect(part('Thresholds')).not.toHaveAttribute('open')
    expect(screen.queryByText('Export')).not.toBeInTheDocument()

    // Once there is a preview, Thresholds opens to tune it; Export waits.
    rerender(
      <SegmentRegionBlock
        model={segmentRegion({
          result: RESULT,
          diameter: 24,
          masks: { flowThreshold: 0.6, cellprobThreshold: 0, minSize: 15, niter: null },
        })}
      />,
    )

    expect(part('Diameter and normalisation')).toHaveTextContent('Diameter 24 px')
    expect(part('Thresholds')).toHaveAttribute('open')
    expect(part('Thresholds')).toHaveTextContent('Flow 0.6')
    expect(screen.getByLabelText('Flow threshold')).toBeVisible()
    expect(screen.getByText('Export').closest('details')).not.toHaveAttribute('open')
    expect(screen.getByRole('button', { name: 'Copy Script' })).not.toBeVisible()
  })

  // plan 46, D1, D6, D7.
  describe('with StarDist', () => {
    const stardist = (changes: Partial<SegmentRegionModel> = {}) =>
      segmentRegion({ modelId: 'stardist', modelKept: false, ...changes })

    it('offers the models and says which is chosen', () => {
      const onModelChange = vi.fn()
      render(<SegmentRegionBlock model={segmentRegion({ onModelChange })} />)
      const choice = screen.getByRole('combobox', { name: 'Model' })

      expect(
        within(choice)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['Cellpose-SAM · cells', 'StarDist · fluorescent nuclei'])
      fireEvent.change(choice, { target: { value: 'stardist' } })
      expect(onModelChange).toHaveBeenCalledWith('stardist')
    })

    it('takes one input, with no diameter, and its own percentiles', () => {
      render(<SegmentRegionBlock model={stardist()} />)

      expect(screen.queryByRole('button', { name: 'Add Input' })).not.toBeInTheDocument()
      expect(screen.queryByLabelText('Diameter')).not.toBeInTheDocument()
      expect(
        screen.getByText('Normalisation', { selector: 'summary span' }),
      ).toBeInTheDocument()
      expect(screen.getByText(/1st and 99\.8th percentiles/)).toBeInTheDocument()
      expect(
        screen.getByText(
          /Runs StarDist on a region in this browser, to find the settings for segmenting the whole image with StarDist elsewhere/,
        ),
      ).toBeInTheDocument()
      expect(
        screen.getByText('StarDist downloads 6 MB the first time it runs.'),
      ).toBeInTheDocument()
    })

    it('sets its probability and overlap thresholds', () => {
      const onStardistMasksChange = vi.fn()
      render(
        <SegmentRegionBlock
          model={stardist({
            result: { ...RESULT, previewLabel: 'StarDist preview' },
            stardistMasks: { probThreshold: 0.6, nmsThreshold: 0.3 },
            onStardistMasksChange,
          })}
        />,
      )

      expect(screen.queryByLabelText('Flow threshold')).not.toBeInTheDocument()
      expect(
        screen.getByText('Thresholds', { selector: 'summary span' }).closest('details'),
      ).toHaveTextContent('Probability 0.6')
      const overlap = screen.getByLabelText('Overlap threshold')
      expect(screen.getByLabelText('Probability threshold')).toHaveAttribute('min', '0.1')
      fireEvent.change(overlap, { target: { value: '0.5' } })
      fireEvent.blur(overlap)
      expect(onStardistMasksChange).toHaveBeenCalledWith({ nmsThreshold: 0.5 })
      expect(
        screen.getByRole('checkbox', { name: 'StarDist preview' }),
      ).toBeInTheDocument()
    })

    it('asks before its download', () => {
      render(
        <SegmentRegionBlock model={stardist({ status: { kind: 'confirm-download' } })} />,
      )

      expect(
        screen.getByText(
          'StarDist downloads 6 MB once, from Hugging Face, and is kept in this browser. Download?',
        ),
      ).toBeInTheDocument()
    })
  })
})
