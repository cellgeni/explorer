import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { RunMetricsDisclosure } from './RunMetrics'
import { runMetricsSource } from './datasetInfoModel'
import {
  IDLE_VISIUM_CONTROL_STATE,
  type VisiumControlState,
} from '../dataset/visiumModel'

describe('Run metrics', () => {
  it('reads metrics_summary.csv only once the disclosure is opened', async () => {
    const load = vi.fn(async () => [
      [
        { name: 'num_cells_detected', value: '1414155' },
        { name: 'panel_name', value: 'Xenium Human 5K' },
      ],
    ])
    render(
      <RunMetricsDisclosure source={{ url: 'https://example.test/run/m.csv', load }} />,
    )

    expect(load).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('QC metrics'))

    const metrics = await screen.findByLabelText('QC metrics')
    expect(load).toHaveBeenCalledOnce()
    expect(within(metrics).getByText('num_cells_detected')).toBeInTheDocument()
    expect(within(metrics).getByTitle('1414155')).toHaveTextContent(
      (1414155).toLocaleString(),
    )
    expect(within(metrics).getByText('Xenium Human 5K')).toBeInTheDocument()
  })

  it('says when the run has no metrics file, or it cannot be read', async () => {
    const { unmount } = render(
      <RunMetricsDisclosure source={{ url: 'a', load: async () => null }} />,
    )
    fireEvent.click(screen.getByText('QC metrics'))
    expect(
      await screen.findByText('This run has no metrics_summary.csv.'),
    ).toBeInTheDocument()
    unmount()

    render(
      <RunMetricsDisclosure
        source={{
          url: 'b',
          load: async () => {
            throw new Error('Unable to load metrics_summary.csv: HTTP 500.')
          },
        }}
      />,
    )
    fireEvent.click(screen.getByText('QC metrics'))
    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 500')
  })

  it('is offered for run folders only', () => {
    const url = 'https://example.test/outs'
    const spaceRanger = {
      status: 'ready',
      source: 'space-ranger',
    } as unknown as VisiumControlState
    const h5ad = { status: 'ready', source: 'h5ad' } as unknown as VisiumControlState

    expect(
      runMetricsSource({ platform: 'xenium', url }, IDLE_VISIUM_CONTROL_STATE)?.url,
    ).toBe(`${url}/metrics_summary.csv`)
    expect(
      runMetricsSource({ platform: 'visium-hd', url }, IDLE_VISIUM_CONTROL_STATE),
    ).not.toBeNull()
    expect(runMetricsSource({ platform: 'visium', url }, spaceRanger)).not.toBeNull()
    // A Visium AnnData file has no run folder beside it.
    expect(runMetricsSource({ platform: 'visium', url }, h5ad)).toBeNull()
    expect(
      runMetricsSource({ platform: 'merscope', url }, IDLE_VISIUM_CONTROL_STATE),
    ).toBeNull()
    expect(runMetricsSource(null, IDLE_VISIUM_CONTROL_STATE)).toBeNull()
  })
})
