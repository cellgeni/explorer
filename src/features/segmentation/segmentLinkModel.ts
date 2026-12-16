import {
  DEFAULT_CELLPOSE_MASK_SETTINGS,
  type CellposeMaskSettings,
  type ChannelNormalisation,
} from '../../segmentation/cellposeSettings'
import {
  DEFAULT_SEGMENT_MODEL,
  SEGMENT_MODELS,
  type SegmentInputSpec,
  type SegmentModelId,
} from '../../segmentation/segmentModels'
import {
  RGB_SAMPLE_NAMES,
  type SegmentSettings,
} from '../../segmentation/segmentSettings'
import {
  DEFAULT_STARDIST_MASK_SETTINGS,
  type StardistMaskSettings,
} from '../../segmentation/stardistSettings'
import type { SegmentChannelOption } from './segmentRegionModel'

// Segment Region's settings in a link, a manifest or a collection (plan 45,
// M2; plan 46, D13): the model, and channels named as a link names them,
// resolved against the open image.

// A channel option as a link names it: the channel's name, or its ID when
// another channel has the same name or it has none, and an RGB channel's
// sample after `@`.
export function segmentChannelSelector(
  option: SegmentChannelOption,
  options: readonly SegmentChannelOption[],
): string {
  const { id, name } = option.channel.info
  const sameName = new Set(
    options
      .filter((other) => other.channel.info.name.toLowerCase() === name.toLowerCase())
      .map((other) => other.channel.info.id),
  )
  // A name that is another channel's ID would open that channel.
  const nameIsAnId = options.some(
    (other) => other.channel.info.id === name && other.channel.info.id !== id,
  )
  const channel = sameName.size > 1 || name.trim() === '' || nameIsAnId ? id : name

  return option.rgb ? `${channel}@${RGB_SAMPLE_NAMES[option.sample] ?? 'red'}` : channel
}

// The option a link's channel names: by ID, else by name in any case, as
// `channels` and `channelSets` match (plan 45, D6). An RGB channel is named
// with its sample (`HE@red`); null when nothing matches.
export function resolveSegmentChannel(
  selector: string,
  options: readonly SegmentChannelOption[],
): string | null {
  const plain = matchChannel(
    selector,
    options.filter((option) => !option.rgb),
  )

  if (plain !== undefined) return plain.key

  const at = selector.lastIndexOf('@')
  const sample = RGB_SAMPLE_NAMES.indexOf(
    selector.slice(at + 1).toLowerCase() as (typeof RGB_SAMPLE_NAMES)[number],
  )

  if (at < 0 || sample < 0) return null

  const rgb = matchChannel(
    selector.slice(0, at),
    options.filter((option) => option.rgb && option.sample === sample),
  )

  return rgb?.key ?? null
}

function matchChannel(
  selector: string,
  options: readonly SegmentChannelOption[],
): SegmentChannelOption | undefined {
  const lower = selector.toLowerCase()

  return (
    options.find((option) => option.channel.info.id === selector) ??
    options.find((option) => option.channel.info.name.toLowerCase() === lower)
  )
}

// What the settings set in the group, for the open image.
export interface ResolvedSegmentSettings {
  readonly model: SegmentModelId
  // The model's inputs; null keeps the inputs the group starts from.
  readonly inputs: readonly SegmentInputSpec[] | null
  readonly level: number
  readonly diameter: number | null
  readonly normalisation: Readonly<Record<string, ChannelNormalisation>>
  readonly masks: CellposeMaskSettings
  readonly stardist: StardistMaskSettings
  // What the image does not have, for a notice.
  readonly missing: readonly string[]
}

export function resolveSegmentSettings(
  settings: SegmentSettings,
  options: readonly SegmentChannelOption[],
  levelCount: number,
): ResolvedSegmentSettings {
  const model = settings.model ?? DEFAULT_SEGMENT_MODEL
  const missingChannels = new Set<string>()
  const resolve = (selector: string): string | null => {
    const key = resolveSegmentChannel(selector, options)
    if (key === null) missingChannels.add(selector)
    return key
  }
  const inputs = (settings.inputs ?? [])
    .map((input): SegmentInputSpec => {
      const channels: string[] = []

      for (const selector of input.channels) {
        const key = resolve(selector)
        if (key !== null && !channels.includes(key)) channels.push(key)
      }

      return { channels, merge: input.merge }
    })
    .filter((input) => input.channels.length > 0)
    .slice(0, SEGMENT_MODELS[model].inputCount)
  const normalisation: Record<string, ChannelNormalisation> = {}

  for (const [selector, values] of Object.entries(settings.normalisation ?? {})) {
    const key = resolve(selector)
    if (key !== null) normalisation[key] = values
  }

  const missing = [...missingChannels]
  const level = settings.level ?? 0

  if (level >= levelCount) {
    missing.push(`level ${level.toString()}`)
  }

  return {
    model,
    inputs: inputs.length > 0 ? inputs : null,
    level: level < levelCount ? level : 0,
    diameter: settings.diameter ?? null,
    normalisation,
    masks: {
      flowThreshold:
        settings.flowThreshold ?? DEFAULT_CELLPOSE_MASK_SETTINGS.flowThreshold,
      cellprobThreshold:
        settings.cellprobThreshold ?? DEFAULT_CELLPOSE_MASK_SETTINGS.cellprobThreshold,
      minSize: settings.minSize ?? DEFAULT_CELLPOSE_MASK_SETTINGS.minSize,
      niter: settings.niter ?? DEFAULT_CELLPOSE_MASK_SETTINGS.niter,
    },
    stardist: {
      probThreshold:
        settings.probThreshold ?? DEFAULT_STARDIST_MASK_SETTINGS.probThreshold,
      nmsThreshold: settings.nmsThreshold ?? DEFAULT_STARDIST_MASK_SETTINGS.nmsThreshold,
    },
    missing,
  }
}

export interface SegmentLinkState {
  readonly model: SegmentModelId
  // The model's; null while the group keeps the inputs it starts from.
  readonly chosenInputs: readonly SegmentInputSpec[] | null
  readonly level: number
  readonly diameter: number | null
  // The picked channels' values, computed or edited.
  readonly normalisation: Readonly<Record<string, ChannelNormalisation>>
  readonly masks: CellposeMaskSettings
  readonly stardist: StardistMaskSettings
}

// The group's settings for its link: the model's, what differs from where
// the group starts, with every picked channel's normalisation, so that a
// link runs on the same values. The model is named only when it is not
// Cellpose-SAM, so that Phase 45's links read as they did (plan 46, D13).
export function segmentSettingsForLink(
  state: SegmentLinkState,
  options: readonly SegmentChannelOption[],
): SegmentSettings {
  const selector = (key: string): string | null => {
    const option = options.find((candidate) => candidate.key === key)
    return option === undefined ? null : segmentChannelSelector(option, options)
  }
  const inputs = (state.chosenInputs ?? [])
    .map((input) => ({
      channels: input.channels.flatMap((key) => {
        const name = selector(key)
        return name === null ? [] : [name]
      }),
      merge: input.merge,
    }))
    .filter((input) => input.channels.length > 0)
  const normalisation = Object.fromEntries(
    Object.entries(state.normalisation).flatMap(([key, values]) => {
      const name = selector(key)
      return name === null ? [] : [[name, values]]
    }),
  )
  const shared: SegmentSettings = {
    ...(inputs.length > 0 ? { inputs } : {}),
    ...(state.level > 0 ? { level: state.level } : {}),
    ...(Object.keys(normalisation).length > 0 ? { normalisation } : {}),
  }

  if (state.model === 'stardist') {
    const { stardist } = state
    const defaults = DEFAULT_STARDIST_MASK_SETTINGS

    return {
      model: 'stardist',
      ...shared,
      ...(stardist.probThreshold === defaults.probThreshold
        ? {}
        : { probThreshold: stardist.probThreshold }),
      ...(stardist.nmsThreshold === defaults.nmsThreshold
        ? {}
        : { nmsThreshold: stardist.nmsThreshold }),
    }
  }

  const { masks } = state
  const defaults = DEFAULT_CELLPOSE_MASK_SETTINGS

  return {
    ...shared,
    ...(state.diameter === null ? {} : { diameter: state.diameter }),
    ...(masks.flowThreshold === defaults.flowThreshold
      ? {}
      : { flowThreshold: masks.flowThreshold }),
    ...(masks.cellprobThreshold === defaults.cellprobThreshold
      ? {}
      : { cellprobThreshold: masks.cellprobThreshold }),
    ...(masks.minSize === defaults.minSize ? {} : { minSize: masks.minSize }),
    ...(masks.niter === null ? {} : { niter: masks.niter }),
  }
}
