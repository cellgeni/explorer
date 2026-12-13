import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CELLPOSE_MASK_SETTINGS } from '../../segmentation/cellposeSettings'
import { runAnnouncement } from '../segmentation/segmentRegionModel'
import type { SegmentRegionModel } from '../segmentation/useSegmentRegion'
import { SegmentRegionBlock } from './SegmentRegionBlock'

// An image's group with one channel picked, ready to run.
function segmentRegion(changes: Partial<SegmentRegionModel> = {}): SegmentRegionModel {
  return {
    unsupported: null,
    channelOptions: [
      { key: 'dapi', label: 'DAPI' },
      { key: 'cd45', label: 'CD45' },
    ],
    inputs: [{ channels: ['dapi'], merge: 'max' }],
    onAddInputChannel: vi.fn(),
    onRemoveInputChannel: vi.fn(),
    onInputMergeChange: vi.fn(),
    onAddInput: vi.fn(),
    regionOptions: [{ value: 'viewport', label: 'Viewport' }],
    region: 'viewport',
    onRegionChange: vi.fn(),
    levelOptions: [{ value: 0, label: 'Full (0.21 µm/px)' }],
    level: 0,
    onLevelChange: vi.fn(),
    regionSize: { width: 800, height: 600 },
    sizeDecision: 'run',
    normalisation: [],
    onNormalisationChange: vi.fn(),
    diameter: null,
    onDiameterChange: vi.fn(),
    masks: DEFAULT_CELLPOSE_MASK_SETTINGS,
    onMasksChange: vi.fn(),
    status: { kind: 'idle' },
    onRun: vi.fn(),
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    result: null,
    previewShown: true,
    onPreviewShownChange: vi.fn(),
    previewColor: '#22d3ee',
    onPreviewColorChange: vi.fn(),
    onClearPreview: vi.fn(),
    onUseAsSegmentation: vi.fn(),
    confirmingReplace: false,
    onConfirmReplace: vi.fn(),
    onCancelReplace: vi.fn(),
    modelKept: true,
    onRemoveModel: vi.fn(),
    compareOptions: [],
    compare: null,
    onCompareChange: vi.fn(),
    comparison: null,
    compareLimit: 100_000,
    onCopyScript: vi.fn(),
    onDownloadScript: vi.fn(),
    onDownloadSettings: vi.fn(),
    onDownloadMask: vi.fn(),
    notice: null,
    ...changes,
  }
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
})
