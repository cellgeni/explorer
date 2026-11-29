import { useEffect, useState } from 'react'
import { Disclosure } from '../../components/ui'
import {
  RUN_METRICS_FILE,
  formatRunMetricValue,
  type RunMetrics,
} from '../../data/runMetrics'
import type { RunMetricsSource } from './datasetInfoModel'

type RunMetricsState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly metrics: RunMetrics | null }
  | { readonly status: 'error'; readonly message: string }

// The info drawer's Run metrics: the run's metrics_summary.csv, read when the
// disclosure is first opened, so a run without one costs no request.
export function RunMetricsDisclosure({ source }: { readonly source: RunMetricsSource }) {
  const [openedUrl, setOpenedUrl] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<{
    readonly url: string
    readonly state: RunMetricsState
  } | null>(null)
  const opened = openedUrl === source.url
  const state: RunMetricsState =
    loaded?.url === source.url ? loaded.state : { status: 'loading' }

  useEffect(() => {
    if (!opened) {
      return
    }

    const controller = new AbortController()
    const { url } = source

    source.load(controller.signal).then(
      (metrics) => {
        setLoaded({ url, state: { status: 'ready', metrics } })
      },
      (error: unknown) => {
        if (controller.signal.aborted) {
          return
        }

        setLoaded({
          url,
          state: {
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          },
        })
      },
    )

    return () => {
      controller.abort()
    }
    // The source is rebuilt each render; its URL names the file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, source.url])

  return (
    <Disclosure
      title={`QC metrics from ${RUN_METRICS_FILE}`}
      summary="QC metrics"
      onOpenChange={(open) => {
        if (open) setOpenedUrl(source.url)
      }}
    >
      <RunMetricsBody state={state} />
    </Disclosure>
  )
}

function RunMetricsBody({ state }: { readonly state: RunMetricsState }) {
  if (state.status === 'loading') {
    return <p role="status">Reading {RUN_METRICS_FILE}…</p>
  }

  if (state.status === 'error') {
    return <p role="alert">{state.message}</p>
  }

  const rows = state.metrics?.filter((row) => row.length > 0) ?? []

  if (rows.length === 0) {
    return (
      <p className="shell-drawer-empty">
        {state.metrics === null
          ? `This run has no ${RUN_METRICS_FILE}.`
          : `${RUN_METRICS_FILE} lists no metrics.`}
      </p>
    )
  }

  return (
    <>
      {rows.map((row, index) => (
        <dl
          key={index}
          className="shell-dataset-facts run-metrics"
          aria-label={rows.length === 1 ? 'QC metrics' : `QC metrics, row ${index + 1}`}
        >
          {row.map((metric) => (
            <div key={metric.name}>
              <dt title={metric.name}>{metric.name}</dt>
              <dd title={metric.value}>{formatRunMetricValue(metric.value)}</dd>
            </div>
          ))}
        </dl>
      ))}
    </>
  )
}
