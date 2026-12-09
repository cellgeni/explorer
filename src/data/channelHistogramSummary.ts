import type { ChannelHistogram } from './morphologyContrast'

// What a channel histogram shows, for its accessible name: its range, how
// many samples, and the bin with the most (a11y-ui review ISS-127). Kept out
// of morphologyContrast.ts, which loads only when auto-contrast first runs.
export function channelHistogramSummary(
  histogram: ChannelHistogram,
  format: (value: number) => string = formatHistogramValue,
): string {
  const { bins, min, max } = histogram
  const width = bins.length === 0 ? 0 : (max - min) / bins.length
  let peak = 0
  for (let index = 1; index < bins.length; index += 1) {
    if ((bins[index] ?? 0) > (bins[peak] ?? 0)) peak = index
  }
  const most =
    bins.length === 0 || (bins[peak] ?? 0) === 0
      ? ''
      : `; most from ${format(min + peak * width)} to ${format(min + (peak + 1) * width)}`

  return `from ${format(min)} to ${format(max)}, ${histogram.sampleCount.toLocaleString('en')} samples${most}`
}

function formatHistogramValue(value: number): string {
  return Number(value.toPrecision(4)).toLocaleString('en')
}
