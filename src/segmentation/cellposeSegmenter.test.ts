import { describe, expect, it } from 'vitest'
import { cellposeAdapterProblem, cellposeUnsupportedReason } from './cellposeSegmenter'

describe('Cellpose-SAM in this browser', () => {
  it('needs WebGPU and Float16Array', () => {
    expect(
      cellposeUnsupportedReason({ navigator: {}, Float16Array: Float32Array }),
    ).toMatch(/needs WebGPU/)
    expect(cellposeUnsupportedReason({ navigator: { gpu: {} } })).toMatch(
      /needs Float16Array/,
    )
    expect(
      cellposeUnsupportedReason({ navigator: { gpu: {} }, Float16Array: Float32Array }),
    ).toBeNull()
  })

  // a11y-ui review ISS-194: Firefox and Chromium without a GPU offer
  // navigator.gpu, but requestAdapter() gives null.
  it('finds whether WebGPU has an adapter', async () => {
    const withAdapter = (adapter: Promise<unknown>) => ({
      navigator: { gpu: { requestAdapter: () => adapter } },
    })

    expect(await cellposeAdapterProblem(withAdapter(Promise.resolve({})))).toBeNull()
    expect(await cellposeAdapterProblem(withAdapter(Promise.resolve(null)))).toMatch(
      /found no graphics adapter/,
    )
    expect(
      await cellposeAdapterProblem(withAdapter(Promise.reject(new Error('GPU lost')))),
    ).toMatch(/found no graphics adapter.*\(GPU lost\)$/)
    expect(await cellposeAdapterProblem({ navigator: {} })).toBeNull()
  })
})
