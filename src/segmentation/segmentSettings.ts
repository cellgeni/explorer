import type {
  DatasetManifestSegment,
  DatasetManifestSegmentInput,
} from '../datasets/datasetManifest'
import type { ChannelNormalisation, InputMerge } from './cellposeSettings'
import { isSegmentModelId, type SegmentModelId } from './segmentModels'
import {
  STARDIST_CANDIDATE_FLOOR,
  STARDIST_MAX_THRESHOLD,
  STARDIST_MIN_NMS_THRESHOLD,
} from './stardistSettings'

// Segment Region's settings as a link, a manifest or a collection names them
// (plan 45, M2; plan 46, D13): the model, channels by name (any case) or ID,
// an RGB channel's red, green or blue as `<channel>@red`, and only what
// differs from the group's defaults. Opening them fills the group; nothing is
// downloaded or run.

export interface SegmentSettingsInput {
  // Channel names or IDs, with `@red`, `@green` or `@blue` for an RGB one.
  readonly channels: readonly string[]
  readonly merge: InputMerge
}

export interface SegmentSettings {
  // Cellpose-SAM without it.
  readonly model?: SegmentModelId
  readonly inputs?: readonly SegmentSettingsInput[]
  readonly level?: number
  readonly diameter?: number
  // By channel, as the inputs name it.
  readonly normalisation?: Readonly<Record<string, ChannelNormalisation>>
  readonly flowThreshold?: number
  readonly cellprobThreshold?: number
  readonly minSize?: number
  readonly niter?: number
  // StarDist's thresholds.
  readonly probThreshold?: number
  readonly nmsThreshold?: number
}

export const RGB_SAMPLE_NAMES = ['red', 'green', 'blue'] as const

const MAX_INPUTS = 3
// Cellpose's cell probability is a logit; the group's field allows -6 to 6.
const CELLPROB_RANGE = 6

// The characters the link's grammar uses, written as %XX inside a channel.
// An input's channels are joined by `|`, not `+`, which a link typed by hand
// would read as a space.
const ESCAPED = /[%;,|()@~]/g

function escapeChannel(value: string): string {
  return value.replace(
    ESCAPED,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  )
}

function unescapeChannel(value: string): string {
  return value.replace(/%(25|3B|2C|7C|28|29|40|7E)/gi, (_match, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  )
}

// A channel as written in a link: the name or ID escaped, then the sample.
function formatChannel(selector: string): string {
  const at = selector.lastIndexOf('@')
  const sample = at >= 0 ? selector.slice(at + 1) : ''

  return RGB_SAMPLE_NAMES.includes(sample as (typeof RGB_SAMPLE_NAMES)[number])
    ? `${escapeChannel(selector.slice(0, at))}@${sample}`
    : escapeChannel(selector)
}

function parseChannel(token: string): string {
  const at = token.indexOf('@')

  return at >= 0
    ? `${unescapeChannel(token.slice(0, at))}@${token.slice(at + 1).toLowerCase()}`
    : unescapeChannel(token)
}

// Exact for any value the group shows, without float noise such as
// 8655.849999999962.
function formatNumber(value: number): string {
  return String(Number(value.toPrecision(10)))
}

// `segment=`: entries joined by `;`, each `key:value`, in this order and
// only those set:
//   model:stardist                 the model, when not Cellpose-SAM
//   inputs:DAPI,sum(CD20|CD3)      inputs joined by `,`; an input's channels
//                                  by `|`, merged by maximum unless written
//                                  `sum(…)`
//   level:1  diameter:30  flow:0.6  cellprob:-1  minsize:20  niter:300
//   prob:0.5  nms:0.4              StarDist's thresholds
//   norm:DAPI~120~3011.5,CD3~0~90  each channel's low and high
export function formatSegmentSettings(settings: SegmentSettings): string {
  const entries: string[] = []
  const { inputs, normalisation } = settings

  if (settings.model !== undefined) entries.push(`model:${settings.model}`)

  if (inputs !== undefined && inputs.length > 0) {
    entries.push(
      `inputs:${inputs
        .map((input) => {
          const channels = input.channels.map(formatChannel).join('|')
          return input.merge === 'sum' ? `sum(${channels})` : channels
        })
        .join(',')}`,
    )
  }

  const numbers: readonly [string, number | undefined][] = [
    ['level', settings.level],
    ['diameter', settings.diameter],
    ['flow', settings.flowThreshold],
    ['cellprob', settings.cellprobThreshold],
    ['minsize', settings.minSize],
    ['niter', settings.niter],
    ['prob', settings.probThreshold],
    ['nms', settings.nmsThreshold],
  ]

  for (const [key, value] of numbers) {
    if (value !== undefined) entries.push(`${key}:${formatNumber(value)}`)
  }

  const bounds = Object.entries(normalisation ?? {})

  if (bounds.length > 0) {
    entries.push(
      `norm:${bounds
        .map(
          ([channel, { low, high }]) =>
            `${formatChannel(channel)}~${formatNumber(low)}~${formatNumber(high)}`,
        )
        .join(',')}`,
    )
  }

  return entries.join(';')
}

// The settings a link names. A link may be written by hand, so a part that
// cannot be read is left out rather than failing the link.
export function parseSegmentSettings(value: string | undefined): SegmentSettings {
  const settings: {
    -readonly [Key in keyof SegmentSettings]: SegmentSettings[Key]
  } = {}

  for (const entry of (value ?? '').split(';')) {
    const colon = entry.indexOf(':')

    if (colon <= 0) continue

    const key = entry.slice(0, colon).trim().toLowerCase()
    const text = entry.slice(colon + 1).trim()
    const number = Number(text)

    switch (key) {
      case 'model': {
        const model = text.toLowerCase()
        if (isSegmentModelId(model)) settings.model = model
        break
      }
      case 'inputs': {
        const inputs = parseInputs(text)
        if (inputs.length > 0) settings.inputs = inputs
        break
      }
      case 'level':
        if (text !== '' && Number.isInteger(number) && number >= 0)
          settings.level = number
        break
      case 'diameter':
        if (text !== '' && number > 0 && Number.isFinite(number))
          settings.diameter = number
        break
      case 'flow':
        if (text !== '' && number >= 0 && Number.isFinite(number)) {
          settings.flowThreshold = number
        }
        break
      case 'cellprob':
        if (text !== '' && Math.abs(number) <= CELLPROB_RANGE) {
          settings.cellprobThreshold = number
        }
        break
      case 'minsize':
        if (text !== '' && Number.isInteger(number) && number >= 0)
          settings.minSize = number
        break
      case 'niter':
        if (text !== '' && Number.isInteger(number) && number >= 1)
          settings.niter = number
        break
      case 'prob':
        if (
          text !== '' &&
          number >= STARDIST_CANDIDATE_FLOOR &&
          number <= STARDIST_MAX_THRESHOLD
        ) {
          settings.probThreshold = number
        }
        break
      case 'nms':
        if (
          text !== '' &&
          number >= STARDIST_MIN_NMS_THRESHOLD &&
          number <= STARDIST_MAX_THRESHOLD
        ) {
          settings.nmsThreshold = number
        }
        break
      case 'norm': {
        const normalisation = parseNormalisation(text)
        if (Object.keys(normalisation).length > 0) settings.normalisation = normalisation
        break
      }
    }
  }

  return settings
}

function parseInputs(text: string): readonly SegmentSettingsInput[] {
  const inputs: SegmentSettingsInput[] = []

  for (const part of text.split(',')) {
    const token = part.trim()
    const merged = /^(sum|max)\((.*)\)$/i.exec(token)
    const merge: InputMerge = merged?.[1]?.toLowerCase() === 'sum' ? 'sum' : 'max'
    const channels = (merged?.[2] ?? token)
      .split('|')
      .map((channel) => parseChannel(channel.trim()))
      .filter((channel) => channel.trim() !== '')

    if (channels.length > 0 && inputs.length < MAX_INPUTS) {
      inputs.push({ channels, merge })
    }
  }

  return inputs
}

function parseNormalisation(text: string): Record<string, ChannelNormalisation> {
  const normalisation: Record<string, ChannelNormalisation> = {}

  for (const part of text.split(',')) {
    const [channel = '', lowText = '', highText = ''] = part.split('~')
    const low = Number(lowText)
    const high = Number(highText)

    if (
      channel.trim() !== '' &&
      lowText.trim() !== '' &&
      highText.trim() !== '' &&
      Number.isFinite(low) &&
      Number.isFinite(high)
    ) {
      normalisation[parseChannel(channel.trim())] = { low, high }
    }
  }

  return normalisation
}

// A manifest's or collection's `defaults.segment` as settings.
export function manifestSegmentSettings(
  segment: DatasetManifestSegment,
): SegmentSettings {
  return {
    ...(segment.model === undefined ? {} : { model: segment.model }),
    ...(segment.inputs === undefined
      ? {}
      : {
          inputs: segment.inputs.map((input: DatasetManifestSegmentInput) => ({
            channels: input.channels,
            merge: input.merge ?? 'max',
          })),
        }),
    ...(segment.level === undefined ? {} : { level: segment.level }),
    ...(segment.diameter === undefined ? {} : { diameter: segment.diameter }),
    ...(segment.normalisation === undefined
      ? {}
      : {
          normalisation: Object.fromEntries(
            Object.entries(segment.normalisation).map(([channel, [low, high]]) => [
              channel,
              { low, high },
            ]),
          ),
        }),
    ...(segment.flowThreshold === undefined
      ? {}
      : { flowThreshold: segment.flowThreshold }),
    ...(segment.cellprobThreshold === undefined
      ? {}
      : { cellprobThreshold: segment.cellprobThreshold }),
    ...(segment.minSize === undefined ? {} : { minSize: segment.minSize }),
    ...(segment.niter === undefined ? {} : { niter: segment.niter }),
    ...(segment.probThreshold === undefined
      ? {}
      : { probThreshold: segment.probThreshold }),
    ...(segment.nmsThreshold === undefined ? {} : { nmsThreshold: segment.nmsThreshold }),
  }
}
