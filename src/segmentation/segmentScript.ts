import type { ChannelNormalisation, InputMerge } from './cellposeSettings'
import type { PixelRect } from './regionGeometry'

// What every model's exported script shares (plan 45, D13; plan 46, D11):
// the image read at the preview's level and plane, the inputs built with the
// same fixed normalisation, and the region the preview segmented.

// How the script reads the image: tifffile for TIFF formats, zarr for
// OME-Zarr; for other formats the read is left to fill in.
export type ScriptImageReader = 'tifffile' | 'zarr' | 'other'

export interface SegmentExportChannel {
  // The key the preview's normalisation is under.
  readonly key: string
  readonly name: string
  // The channel's place in the image, from 0.
  readonly index: number
  // For an RGB channel: 0 red, 1 green, 2 blue; null otherwise.
  readonly sample: number | null
}

export interface SegmentExportImage {
  readonly imageUrl: string
  readonly imageFormat: string
  readonly reader: ScriptImageReader
  readonly level: number
  readonly plane: { readonly z?: number; readonly t?: number; readonly p?: number }
  // The preview's region in the level's pixels.
  readonly region: PixelRect
  readonly inputs: readonly {
    readonly merge: InputMerge
    readonly channels: readonly SegmentExportChannel[]
  }[]
  readonly normalisation: Readonly<Record<string, ChannelNormalisation>>
  // Files beside the image that hold picked channels (a multi-file OME-TIFF,
  // as a Xenium or Atera run's stains): tifffile reads them only from a local
  // copy, and over HTTP fills them with zeros (plan 45, D22).
  readonly otherFiles: readonly string[]
}

// The image and inputs, as the settings JSON gives them.
export function exportImageJson(settings: SegmentExportImage): {
  readonly image: unknown
  readonly inputs: unknown
} {
  return {
    image: {
      url: settings.imageUrl,
      format: settings.imageFormat,
      level: settings.level,
      plane: settings.plane,
      region: settings.region,
    },
    inputs: settings.inputs.map((input) => ({
      merge: input.merge,
      channels: input.channels.map((channel) => ({
        name: channel.name,
        index: channel.index,
        sample: channel.sample,
        normalisation: settings.normalisation[channel.key] ?? null,
      })),
    })),
  }
}

// A value as Python source: strings and numbers as JSON writes them, which
// Python reads the same, null as None.
export function py(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Cannot write ${value} for Python.`)
    return JSON.stringify(value)
  }
  return JSON.stringify(value)
}

const READERS: Readonly<Record<ScriptImageReader, string>> = {
  tifffile: `def read_channel(index, sample):
    """One channel (or one sample of an RGB channel) at LEVEL and PLANE, 2D."""
    import tifffile

    if IMAGE.startswith(("http://", "https://")):
        import fsspec

        handle = fsspec.open(IMAGE, mode="rb", block_size=4 * 1024 * 1024).open()
    else:
        handle = open(IMAGE, "rb")
    with handle, tifffile.TiffFile(handle) as tif:
        series = tif.series[0]
        level = series.levels[LEVEL]
        data = level.asarray()
        axes = level.axes
    picks = {"C": index, "S": sample, "Z": PLANE.get("z"), "T": PLANE.get("t")}
    for axis in "CSZTQIR":
        if axis in axes and len(axes) > 2:
            position = axes.index(axis)
            data = np.take(data, picks.get(axis) or 0, axis=position)
            axes = axes[:position] + axes[position + 1:]
    return data`,
  zarr: `def read_channel(index, sample):
    """One channel (or one sample of an RGB channel) at LEVEL and PLANE, 2D."""
    import zarr

    root = zarr.open_group(IMAGE, mode="r")
    attrs = root.attrs.get("ome", root.attrs)
    if "multiscales" not in attrs and "bioformats2raw.layout" in attrs:
        # bioformats2raw writes each series to a group of its own, listed in
        # the OME group's series (0 without it); the first is the image.
        series = "0"
        try:
            ome = root["OME"].attrs
            series = (ome.get("ome", ome).get("series") or [series])[0]
        except KeyError:
            pass
        root = root[series]
        attrs = root.attrs.get("ome", root.attrs)
    multiscales = attrs["multiscales"][0]
    array = root[multiscales["datasets"][LEVEL]["path"]]
    axes = [axis["name"] if isinstance(axis, dict) else axis for axis in multiscales["axes"]]
    picks = {"c": index, "z": PLANE.get("z"), "t": PLANE.get("t"), "p": PLANE.get("p")}
    selection = tuple(
        slice(None) if axis in ("y", "x") else (picks.get(axis) or 0) for axis in axes
    )
    return np.asarray(array[selection])`,
  other: `def read_channel(index, sample):
    """One channel (or one sample of an RGB channel) at LEVEL and PLANE, 2D."""
    # FILL IN: read channel \`index\` (and RGB sample \`sample\`) of IMAGE at
    # LEVEL and PLANE as a 2D array, with the reader for this format.
    raise NotImplementedError("Read the image with the reader for its format.")`,
}

// The pip install line's readers: tifffile or zarr, nothing for a format
// left to fill in.
export function readerPackage(reader: ScriptImageReader): string {
  return reader === 'other' ? '' : ` ${reader}`
}

// The picked channels' other files, and a stop where tifffile cannot read
// them; nothing for an image in one file.
function otherFilesBlock(files: readonly string[]): string {
  if (files.length === 0) return ''

  return `# Picked channels are in other files beside IMAGE, which tifffile reads
# only from a local copy of the folder: over HTTP it fills them with zeros.
OTHER_FILES = [${files.map(py).join(', ')}]
if IMAGE.startswith(("http://", "https://")):
    raise SystemExit(
        "Picked channels are in other files beside the image ("
        + ", ".join(OTHER_FILES)
        + "). Download them with the image and set IMAGE to the local copy."
    )
`
}

// The constants every script starts with: IMAGE, LEVEL, PLANE, REGION,
// INPUTS and NORMALISATION; then `settings`, the model's own; then the
// picked channels' other files.
export function scriptImageConstants(
  settings: SegmentExportImage,
  modelSettings: string,
): string {
  const inputs = settings.inputs
    .map((input) => {
      const channels = input.channels
        .map(
          (channel) =>
            `{"name": ${py(channel.name)}, "index": ${py(channel.index)}, "sample": ${py(channel.sample)}}`,
        )
        .join(', ')
      return `    {"merge": ${py(input.merge)}, "channels": [${channels}]},`
    })
    .join('\n')
  const normalisation = settings.inputs
    .flatMap((input) => input.channels)
    .filter(
      (channel, index, all) =>
        all.findIndex((other) => other.key === channel.key) === index,
    )
    .map((channel) => {
      const values = settings.normalisation[channel.key]

      if (values === undefined) {
        throw new Error(`No normalisation for ${channel.name}.`)
      }

      return `    (${py(channel.index)}, ${py(channel.sample)}): (${py(values.low)}, ${py(values.high)}),`
    })
    .join('\n')
  const plane: Record<string, number> = {}

  if (settings.plane.z !== undefined) plane.z = settings.plane.z
  if (settings.plane.t !== undefined) plane.t = settings.plane.t
  if (settings.plane.p !== undefined) plane.p = settings.plane.p

  const { region } = settings

  return `IMAGE = ${py(settings.imageUrl)}  # or a local copy of the file
LEVEL = ${py(settings.level)}
PLANE = ${py(plane).replace(/:/g, ': ')}
# The preview's region at LEVEL (y0, y1, x0, x1): image[y0:y1, x0:x1]
# segments the same pixels as the preview.
REGION = (${region.y0}, ${region.y1}, ${region.x0}, ${region.x1})
# Each input merges its channels (by index; sample 0, 1, 2 for the red,
# green and blue of an RGB channel) after normalising each.
INPUTS = [
${inputs}
]
# (low, high) of each channel, from the whole image: x -> (x - low) / (high - low).
NORMALISATION = {
${normalisation}
}
${modelSettings}
${otherFilesBlock(settings.otherFiles)}

${READERS[settings.reader]}`
}

// normalise() and build_inputs(), the preview's input building: each input
// is its channels normalised with the fixed values and merged.
export function scriptBuildInputs(normaliseDoc: string): string {
  return `def normalise(x, low, high):
    """${normaliseDoc}"""
    x = np.asarray(x, dtype=np.float32)
    if high - low > 1e-3:
        return (x - np.float32(low)) / np.float32(high - low)
    return np.zeros_like(x)


def build_inputs():
    inputs = []
    for spec in INPUTS:
        merged = None
        for channel in spec["channels"]:
            key = (channel["index"], channel["sample"])
            x = normalise(read_channel(*key), *NORMALISATION[key])
            if merged is None:
                merged = x
            elif spec["merge"] == "max":
                merged = np.maximum(merged, x)
            else:
                merged = merged + x
        inputs.append(merged)
    return inputs`
}
