import { useEffect, useMemo, useRef, useState } from 'react'
import type { ImagePyramidVolumeLevel } from '../../data/imagePyramid'
import {
  volumeTextureData,
  type VolumeLeftOut,
  type VolumeTextureData,
} from '../../data/imageVolume'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { VolumeLayerChannel } from '../../rendering/volumeLayer'
import type { CustomMorphologyLayer } from './customMorphologyLayers'
import type { MorphologyChannelSetting } from './morphologyChannels'
import {
  IMAGE_VOLUME_ID,
  morphologyVolumeReader,
  planMorphologyVolumes,
  volumeImageKey,
  type MorphologyVolumeInput,
  type PlannedMorphologyVolume,
} from './morphologyVolumePlan'

export { morphologyVolumeReader } from './morphologyVolumePlan'

// A channel read for the 3D view, with its colour and contrast.
export interface MorphologyVolumeChannel extends VolumeLayerChannel {
  readonly id: string
}

interface MorphologyVolumeProgress {
  readonly planesRead: number
  readonly planesTotal: number
}

export interface MorphologyVolumeState {
  // The level read, or null when no level fits the 3D view.
  readonly level: ImagePyramidVolumeLevel | null
  readonly levelCount: number
  // The plane strides the image's stack can be read at, every plane first
  // (just that one for most stacks), and the one it is read at.
  readonly planeStrides: readonly number[]
  readonly planeStride: number
  // The enabled channels read so far, in channel order.
  readonly channels: readonly MorphologyVolumeChannel[]
  // Channels turned on in the image controls, including any past the
  // MAX_VOLUME_CHANNELS the 3D view draws.
  readonly enabledChannelCount: number
  // Planes read of the channels still loading.
  readonly progress: MorphologyVolumeProgress | null
  readonly error: string | null
  // The channels drawn are the image's time point's, all read: false while
  // another time point's are drawn as this one's are read (plan 28-D11).
  readonly frameShown: boolean
  // True when `level` is coarser than it would be with the 3D view's memory
  // to the image alone, because custom layers share it.
  readonly sharesBudget: boolean
  // The custom image layers the 3D view draws with the image.
  readonly layers: readonly MorphologyVolumeLayerState[]
}

// A custom image layer's volume: what the dataset image's has, and where and
// why it is, or is not, drawn.
export interface MorphologyVolumeLayerState {
  readonly id: string
  readonly label: string
  readonly level: ImagePyramidVolumeLevel | null
  readonly levelCount: number
  readonly channels: readonly MorphologyVolumeChannel[]
  readonly enabledChannelCount: number
  readonly progress: MorphologyVolumeProgress | null
  readonly error: string | null
  readonly sharesBudget: boolean
  // Why the layer is not drawn at all, when it is a z-stack with a channel on
  // that cannot be.
  readonly leftOut: VolumeLeftOut | null
  // The centre of the layer's volume against the image's, in the images'
  // units and the 3D view's axes (see volumeOffset).
  readonly offset: readonly [number, number, number]
}

// The dataset image's levels the 3D view can read: a z-stack's.
export function morphologyVolumeLevels(
  image: MorphologyImage | null,
): readonly ImagePyramidVolumeLevel[] {
  return morphologyVolumeReader(image)?.levels ?? []
}

interface LoadedVolumes {
  // The image, level and time point the volumes belong to.
  readonly key: string
  readonly volumes: ReadonlyMap<string, VolumeTextureData>
  // Planes read so far, by channel id.
  readonly progress: ReadonlyMap<string, number>
  // Why a channel could not be read; it is not read again for this source.
  readonly errors: ReadonlyMap<string, string>
  // The volumes of the time point drawn before, drawn until this one's are
  // all read (28-D11).
  readonly held: ReadonlyMap<string, VolumeTextureData> | null
}

const NO_VOLUMES: LoadedVolumes = {
  key: '',
  volumes: new Map(),
  progress: new Map(),
  errors: new Map(),
  held: null,
}

const NO_LAYERS: readonly CustomMorphologyLayer[] = []
const EVERY_PLANE: readonly number[] = [1]
const NO_LOADED: ReadonlyMap<string, LoadedVolumes> = new Map()

// Reads the enabled channels of the dataset image's z-stack and of the custom
// layers' z-stacks, whole, each at a level chosen with the others to fit the
// 3D view's memory together (planMorphologyVolumes). Volumes are kept while
// the image, level and time point stay, so turning a channel off and on does
// not read it again; another z plane is the same image. Another time point is
// read whole while the last one stays drawn, as the 2D view swaps whole
// planes (28-D11). Volumes are dropped with the 3D view. The image's stack is
// read at `planeStride` when it can be (planMorphologyVolumes); another
// stride is another volume.
export function useMorphologyVolumeWorkflow({
  image,
  settings,
  layers = NO_LAYERS,
  planeStride = 1,
}: {
  readonly image: MorphologyImage | null
  readonly settings: readonly MorphologyChannelSetting[]
  readonly layers?: readonly CustomMorphologyLayer[]
  readonly planeStride?: number
}): MorphologyVolumeState {
  const inputs = useMemo(
    (): readonly MorphologyVolumeInput[] =>
      image === null
        ? []
        : [
            {
              id: IMAGE_VOLUME_ID,
              label: 'Image',
              image,
              channels: image.channelLoaders,
            },
            ...layers.map((layer) => ({
              id: layer.id,
              label: layer.label,
              image: layer.image,
              channels: layer.channels,
            })),
          ],
    [image, layers],
  )
  const plan = useMemo(
    () => planMorphologyVolumes(inputs, settings, planeStride),
    [inputs, planeStride, settings],
  )
  const [loaded, setLoaded] = useState<ReadonlyMap<string, LoadedVolumes>>(NO_LOADED)

  // Another image, level or time point, or a layer that is gone: drop the
  // volumes read for the last one, holding what was drawn for a time point.
  const reconciled = reconcile(loaded, plan)

  if (reconciled !== loaded) {
    setLoaded(reconciled)
  }

  // Reads in flight, by source and channel id, for the source key they read.
  const readsRef = useRef<{
    keys: Map<string, string | null>
    controllers: Map<string, AbortController>
  }>({ keys: new Map(), controllers: new Map() })
  const missing = useMemo(
    () => plan.map((source) => missingChannelIds(source, loaded)),
    [loaded, plan],
  )
  const missingKey = plan
    .flatMap((source, index) => (missing[index] ?? []).map((id) => `${source.id}\t${id}`))
    .join('\n')

  // The time point's volumes of a source are all read or failed: draw them
  // instead of the last one's.
  const settled = settleHeld(reconciled, plan, missing)

  if (settled !== reconciled) {
    setLoaded(settled)
  }

  useEffect(() => {
    const reads = readsRef.current
    const wanted = new Set(missingKey === '' ? [] : missingKey.split('\n'))

    // A source read for another key, or gone, stops its reads.
    for (const [sourceId, key] of reads.keys) {
      const source = plan.find((candidate) => candidate.id === sourceId)

      if (source?.sourceKey !== key) {
        stopReads(reads.controllers, sourceId)
        reads.keys.delete(sourceId)
      }
    }

    // Turning a channel off stops its read.
    for (const [readKey, controller] of reads.controllers) {
      if (!wanted.has(readKey)) {
        controller.abort()
        reads.controllers.delete(readKey)
      }
    }

    for (const source of plan) {
      const { reader, level, sourceKey } = source

      if (sourceKey === null || level === null || reader === null) {
        continue
      }

      reads.keys.set(source.id, sourceKey)

      for (const channel of source.drawnChannels) {
        const id = channel.info.id
        const readKey = `${source.id}\t${id}`

        if (!wanted.has(readKey) || reads.controllers.has(readKey)) {
          continue
        }

        const controller = new AbortController()
        // A stopped read can settle after a newer read of the same channel
        // has taken its place; only the read in flight reports or ends.
        const inFlight = () =>
          !controller.signal.aborted && reads.controllers.get(readKey) === controller
        const update = (change: (state: LoadedVolumes) => LoadedVolumes) => {
          if (!inFlight()) {
            return
          }

          setLoaded((current) => {
            const state = current.get(source.id) ?? NO_VOLUMES

            return new Map(current).set(
              source.id,
              change(state.key === sourceKey ? state : volumesFor(sourceKey, state)),
            )
          })
        }

        // An aborted read settles after the read that replaced it started, so
        // it forgets only itself.
        const forgetRead = () => {
          if (reads.controllers.get(readKey) === controller) {
            reads.controllers.delete(readKey)
          }
        }

        reads.controllers.set(readKey, controller)
        reader
          .load(channel, level.level, controller.signal, (planesRead) => {
            update((state) => ({
              ...state,
              progress: withEntry(state.progress, id, planesRead),
            }))
          })
          .then(
            (volume) => {
              if (!inFlight()) {
                return
              }

              const texture = volumeTextureData(volume)

              update((state) => ({
                ...state,
                volumes: withEntry(state.volumes, id, texture),
                progress: withoutEntry(state.progress, id),
              }))
              forgetRead()
            },
            (error: unknown) => {
              if (!inFlight()) {
                return
              }

              update((state) => ({
                ...state,
                progress: withoutEntry(state.progress, id),
                errors: withEntry(
                  state.errors,
                  id,
                  `Could not read ${channel.info.name} in 3D: ${errorMessage(error)}`,
                ),
              }))
              forgetRead()
            },
          )
      }
    }
  }, [missingKey, plan])

  useEffect(() => {
    const reads = readsRef.current

    return () => {
      for (const controller of reads.controllers.values()) {
        controller.abort()
      }

      reads.controllers.clear()
      reads.keys.clear()
    }
  }, [])

  // The same object while nothing it reports changes, so that the view
  // memoises on it.
  return useMemo(
    () => volumeState(plan, settled, missing, settings),
    [missing, plan, settings, settled],
  )
}

function volumeState(
  plan: readonly PlannedMorphologyVolume[],
  loaded: ReadonlyMap<string, LoadedVolumes>,
  missing: readonly (readonly string[])[],
  settings: readonly MorphologyChannelSetting[],
): MorphologyVolumeState {
  const states = plan.map((source, index) =>
    sourceState(source, loaded, missing[index] ?? [], settings),
  )
  const [imageState, ...layerStates] = states
  const [imagePlan, ...layerPlans] = plan

  if (imageState === undefined || imagePlan === undefined) {
    return {
      level: null,
      levelCount: 0,
      planeStrides: EVERY_PLANE,
      planeStride: 1,
      channels: [],
      enabledChannelCount: 0,
      progress: null,
      error: null,
      frameShown: true,
      sharesBudget: false,
      layers: [],
    }
  }

  return {
    level: imagePlan.level,
    levelCount: imagePlan.levels.length,
    planeStrides: imagePlan.planeStrides,
    planeStride: imagePlan.planeStride,
    channels: imageState.channels,
    enabledChannelCount: imagePlan.enabledChannels.length,
    progress: imageState.progress,
    error: imageState.error,
    // Nothing is read when no level fits the 3D view.
    frameShown: imagePlan.level === null || imageState.settled,
    sharesBudget: imagePlan.sharesBudget,
    layers: layerPlans.map((layer, index) => ({
      id: layer.id,
      label: layer.label,
      level: layer.level,
      levelCount: layer.levels.length,
      channels: layerStates[index]?.channels ?? [],
      enabledChannelCount: layer.enabledChannels.length,
      progress: layerStates[index]?.progress ?? null,
      error: layerStates[index]?.error ?? null,
      sharesBudget: layer.sharesBudget,
      leftOut: layer.leftOut,
      offset: layer.offset,
    })),
  }
}

interface SourceState {
  readonly channels: readonly MorphologyVolumeChannel[]
  readonly progress: MorphologyVolumeProgress | null
  readonly error: string | null
  // Every channel drawn is read (or failed) for the source's own time point.
  readonly settled: boolean
}

// What a source's channels have read so far.
function sourceState(
  source: PlannedMorphologyVolume,
  loaded: ReadonlyMap<string, LoadedVolumes>,
  missingIds: readonly string[],
  settings: readonly MorphologyChannelSetting[],
): SourceState {
  const current = currentVolumes(loaded, source)
  const volumes = current.held ?? current.volumes
  const channels = source.drawnChannels.flatMap((channel) => {
    const id = channel.info.id
    const texture = volumes.get(id)
    const setting = settings.find((candidate) => candidate.id === id)

    return texture === undefined || setting === undefined
      ? []
      : [volumeChannel(id, texture, setting)]
  })
  const error = source.drawnChannels
    .map((channel) => current.errors.get(channel.info.id))
    .find((message) => message !== undefined)

  return {
    channels,
    progress:
      source.level === null || missingIds.length === 0
        ? null
        : {
            planesRead: missingIds.reduce(
              (sum, id) => sum + (current.progress.get(id) ?? 0),
              0,
            ),
            planesTotal: missingIds.length * source.level.depth,
          },
    error: error ?? null,
    settled: current.held === null && missingIds.length === 0,
  }
}

// The drawn channel for a volume and its settings. Kept while they stay, so
// that deck.gl does not redraw a volume when only another one's progress
// moves.
const volumeChannels = new WeakMap<VolumeTextureData, MorphologyVolumeChannel>()

function volumeChannel(
  id: string,
  texture: VolumeTextureData,
  setting: MorphologyChannelSetting,
): MorphologyVolumeChannel {
  const kept = volumeChannels.get(texture)

  if (
    kept !== undefined &&
    kept.id === id &&
    kept.contrastMin === setting.contrastMin &&
    kept.contrastMax === setting.contrastMax &&
    kept.color[0] === setting.color[0] &&
    kept.color[1] === setting.color[1] &&
    kept.color[2] === setting.color[2]
  ) {
    return kept
  }

  const channel = {
    id,
    texture,
    color: setting.color,
    contrastMin: setting.contrastMin,
    contrastMax: setting.contrastMax,
  }

  volumeChannels.set(texture, channel)
  return channel
}

// The source's volumes, for the key it is read for now.
function currentVolumes(
  loaded: ReadonlyMap<string, LoadedVolumes>,
  source: PlannedMorphologyVolume,
): LoadedVolumes {
  const state = loaded.get(source.id)
  return state !== undefined && state.key === source.sourceKey ? state : NO_VOLUMES
}

// The drawn channels of a source still to read: not read, and not failed.
function missingChannelIds(
  source: PlannedMorphologyVolume,
  loaded: ReadonlyMap<string, LoadedVolumes>,
): readonly string[] {
  if (source.sourceKey === null) {
    return []
  }

  const current = currentVolumes(loaded, source)

  return source.drawnChannels
    .map((channel) => channel.info.id)
    .filter((id) => !current.volumes.has(id) && !current.errors.has(id))
}

// The loaded volumes with those of sources whose image, level or time point
// changed dropped (held for another time point), and of sources that are
// gone. The same map when nothing changed.
function reconcile(
  loaded: ReadonlyMap<string, LoadedVolumes>,
  plan: readonly PlannedMorphologyVolume[],
): ReadonlyMap<string, LoadedVolumes> {
  let next: Map<string, LoadedVolumes> | null = null

  for (const [id, state] of loaded) {
    const source = plan.find((candidate) => candidate.id === id)

    if (source !== undefined && state.key === source.sourceKey) {
      continue
    }

    next ??= new Map(loaded)
    const replacement = volumesFor(source?.sourceKey ?? null, state)

    if (replacement === NO_VOLUMES) {
      next.delete(id)
    } else {
      next.set(id, replacement)
    }
  }

  return next ?? loaded
}

// Sources whose time point's channels are all read or failed draw them
// instead of the last time point's.
function settleHeld(
  loaded: ReadonlyMap<string, LoadedVolumes>,
  plan: readonly PlannedMorphologyVolume[],
  missing: readonly (readonly string[])[],
): ReadonlyMap<string, LoadedVolumes> {
  let next: Map<string, LoadedVolumes> | null = null

  plan.forEach((source, index) => {
    const current = currentVolumes(loaded, source)

    if (current.held !== null && (missing[index] ?? []).length === 0) {
      next ??= new Map(loaded)
      next.set(source.id, { ...current, held: null })
    }
  })

  return next ?? loaded
}

function stopReads(controllers: Map<string, AbortController>, sourceId: string): void {
  for (const [readKey, controller] of controllers) {
    if (readKey.startsWith(`${sourceId}\t`)) {
      controller.abort()
      controllers.delete(readKey)
    }
  }
}

// The volumes for a source: none, or for another time point of the image and
// level, the last time point's drawn volumes, held while this one's are read.
function volumesFor(key: string | null, last: LoadedVolumes): LoadedVolumes {
  if (key === null || volumeImageKey(key) !== volumeImageKey(last.key)) {
    return key === null ? NO_VOLUMES : { ...NO_VOLUMES, key }
  }

  const held = last.held ?? last.volumes
  return { ...NO_VOLUMES, key, held: held.size === 0 ? null : held }
}

function withEntry<T>(map: ReadonlyMap<string, T>, key: string, value: T) {
  return new Map(map).set(key, value)
}

function withoutEntry<T>(map: ReadonlyMap<string, T>, key: string) {
  const next = new Map(map)
  next.delete(key)
  return next
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
