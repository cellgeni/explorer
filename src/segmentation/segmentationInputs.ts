import { CELLPOSE_INPUT_COUNT, type ChannelNormalisation } from './cellposeSettings'
import type { SegmentInputSpec } from './segmentModels'

// Cellpose-SAM's inputs from an image's channels (plan 45, D4, D5, D7): each
// channel normalised by fixed values, the channels of an input merged, and
// the inputs interleaved, three to a pixel, as cellpose-js takes them.

// NumPy's `np.percentile` with linear interpolation, on sorted values.
export function sortedPercentile(sorted: ArrayLike<number>, percent: number): number {
  const count = sorted.length

  if (count === 0) {
    return Number.NaN
  }

  const position = (percent / 100) * (count - 1)
  const below = Math.floor(position)
  const above = Math.min(count - 1, below + 1)
  const fraction = position - below
  const low = sorted[below] ?? 0
  const high = sorted[above] ?? 0

  return low + (high - low) * fraction
}

// A channel's normalisation from samples of it: their `low` and `high`
// percentiles, leaving out values that are not finite (no-data pixels).
export function channelNormalisation(
  samples: ArrayLike<number>,
  low: number,
  high: number,
): ChannelNormalisation | null {
  const finite = new Float64Array(samples.length)
  let count = 0

  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index] ?? Number.NaN

    if (Number.isFinite(value)) {
      finite[count] = value
      count += 1
    }
  }

  if (count === 0) {
    return null
  }

  const sorted = finite.subarray(0, count).sort()

  return {
    low: sortedPercentile(sorted, low),
    high: sortedPercentile(sorted, high),
  }
}

// Cellpose's normalize99 with fixed values, in float32 as NumPy computes it
// on a float32 array: (x - low) / (high - low), or 0 everywhere when the
// range is 0.001 or less.
export function normaliseChannel(
  values: ArrayLike<number>,
  normalisation: ChannelNormalisation,
): Float32Array {
  const output = new Float32Array(values.length)
  const range = normalisation.high - normalisation.low

  if (!(range > 1e-3)) {
    return output
  }

  const low = Math.fround(normalisation.low)
  const divisor = Math.fround(range)

  for (let index = 0; index < values.length; index += 1) {
    output[index] = Math.fround(Math.fround((values[index] ?? 0) - low) / divisor)
  }

  return output
}

// The channels of an input, each normalised, merged by maximum or sum.
export function mergeInput(
  spec: SegmentInputSpec,
  channelValues: ReadonlyMap<string, ArrayLike<number>>,
  normalisation: Readonly<Record<string, ChannelNormalisation>>,
  pixelCount: number,
): Float32Array {
  let merged: Float32Array | null = null

  for (const channel of spec.channels) {
    const values = channelValues.get(channel)
    const channelNormalisation = normalisation[channel]

    if (values === undefined || channelNormalisation === undefined) {
      throw new Error(`No pixels or normalisation for channel ${channel}.`)
    }

    if (values.length !== pixelCount) {
      throw new Error(
        `Channel ${channel} has ${values.length} pixels, not ${pixelCount}.`,
      )
    }

    const normalised = normaliseChannel(values, channelNormalisation)

    if (merged === null) {
      merged = normalised
      continue
    }

    for (let index = 0; index < pixelCount; index += 1) {
      const current = merged[index] ?? 0
      const next = normalised[index] ?? 0
      merged[index] =
        spec.merge === 'max' ? Math.max(current, next) : Math.fround(current + next)
    }
  }

  return merged ?? new Float32Array(pixelCount)
}

// The inputs interleaved `channels` to a pixel: three for Cellpose-SAM (in
// the network's red, green, blue order, missing inputs 0, as Cellpose pads
// them), one for StarDist.
export function interleaveInputs(
  inputs: readonly Float32Array[],
  pixelCount: number,
  channels: number = CELLPOSE_INPUT_COUNT,
): Float32Array {
  if (inputs.length > channels) {
    throw new Error(`The model takes at most ${channels.toString()} inputs.`)
  }

  if (channels === 1) return inputs[0] ?? new Float32Array(pixelCount)

  const output = new Float32Array(pixelCount * channels)

  inputs.forEach((input, channel) => {
    for (let index = 0; index < pixelCount; index += 1) {
      output[index * channels + channel] = input[index] ?? 0
    }
  })

  return output
}

// The channels the inputs read, each once, in the order first named.
export function inputChannels(inputs: readonly SegmentInputSpec[]): readonly string[] {
  return [...new Set(inputs.flatMap((input) => input.channels))]
}
