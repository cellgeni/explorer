import { describe, expect, it, vi } from 'vitest'
import { formatRunMetricValue, loadRunMetrics, parseRunMetrics } from './runMetrics'

describe('run metrics', () => {
  it('pairs each value with its name and leaves blank values out', () => {
    // As XOA writes it: snake_case names, a predesigned panel's custom
    // metrics blank.
    expect(
      parseRunMetrics(
        'region_name,num_cells_detected,fraction_custom_transcripts_decoded_q20,median_genes_per_cell\r\n' +
          'Sob23-BRA,1414155,,211\r\n',
      ),
    ).toEqual([
      [
        { name: 'region_name', value: 'Sob23-BRA' },
        { name: 'num_cells_detected', value: '1414155' },
        { name: 'median_genes_per_cell', value: '211' },
      ],
    ])
    // Space Ranger's quoted names with commas and units.
    expect(
      parseRunMetrics(
        '"Sample ID","Median Cell Area (μm²)","Reads, Total"\n' + 's1,42.5,"1,000"\n',
      ),
    ).toEqual([
      [
        { name: 'Sample ID', value: 's1' },
        { name: 'Median Cell Area (μm²)', value: '42.5' },
        { name: 'Reads, Total', value: '1,000' },
      ],
    ])
    expect(parseRunMetrics('')).toEqual([])
  })

  it('formats plain numbers for reading and leaves other values as written', () => {
    expect(formatRunMetricValue('1414155')).toBe((1414155).toLocaleString())
    expect(formatRunMetricValue('167537227.69062498')).toBe(
      (167537227.69).toLocaleString(undefined, { maximumFractionDigits: 2 }),
    )
    expect(formatRunMetricValue('0.8805764296996729')).toBe(
      (0.8806).toLocaleString(undefined, { maximumSignificantDigits: 4 }),
    )
    expect(formatRunMetricValue('7.610139164771116e-05')).toBe(
      (0.0000761).toLocaleString(undefined, { maximumSignificantDigits: 4 }),
    )
    expect(formatRunMetricValue('93.1%')).toBe('93.1%')
    expect(formatRunMetricValue('1,000')).toBe('1,000')
    expect(formatRunMetricValue('hAtlas_v1.1')).toBe('hAtlas_v1.1')
  })

  it('reads the file, and finds none where the host answers 403 or 404', async () => {
    const url = 'https://example.test/run/metrics_summary.csv'
    const ok = vi.fn<typeof fetch>(async () => new Response('a,b\n1,2\n'))

    await expect(loadRunMetrics(url, { fetcher: ok })).resolves.toEqual([
      [
        { name: 'a', value: '1' },
        { name: 'b', value: '2' },
      ],
    ])
    expect(ok).toHaveBeenCalledWith(url, {})

    for (const status of [403, 404]) {
      await expect(
        loadRunMetrics(url, { fetcher: async () => new Response(null, { status }) }),
      ).resolves.toBeNull()
    }

    await expect(
      loadRunMetrics(url, { fetcher: async () => new Response(null, { status: 500 }) }),
    ).rejects.toThrow('Unable to load metrics_summary.csv: HTTP 500.')
    await expect(
      loadRunMetrics(url, {
        fetcher: async () =>
          new Response('x', { headers: { 'Content-Length': String(1024 * 1024) } }),
      }),
    ).rejects.toThrow('larger than 256 KiB')
  })
})
