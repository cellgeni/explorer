// HDF5 plugin filters h5wasm can decode once given their plugin (plan 21),
// by registered filter ID: the plugins h5wasm-plugins builds for h5wasm. Any
// other filter past the built-in ones (deflate, shuffle, Fletcher-32, SZIP,
// N-bit, scale-offset) cannot be decoded.

export type H5FilterPluginName =
  | 'bz2'
  | 'lzf'
  | 'blosc'
  | 'lz4'
  | 'bshuf'
  | 'zfp'
  | 'zstd'
  | 'jpeg'
  | 'bitgroom'
  | 'bitround'
  | 'blosc2'

export interface H5FilterPlugin {
  readonly id: number
  readonly name: H5FilterPluginName
  readonly label: string
}

// IDs from the HDF Group's registry of filter plugins.
export const H5_FILTER_PLUGINS: ReadonlyMap<number, H5FilterPlugin> = new Map(
  (
    [
      [307, 'bz2', 'BZip2'],
      [32000, 'lzf', 'LZF'],
      [32001, 'blosc', 'Blosc'],
      [32004, 'lz4', 'LZ4'],
      [32008, 'bshuf', 'bitshuffle'],
      [32013, 'zfp', 'ZFP'],
      [32015, 'zstd', 'Zstandard'],
      [32019, 'jpeg', 'JPEG'],
      [32022, 'bitgroom', 'BitGroom'],
      [32023, 'bitround', 'BitRound'],
      [32026, 'blosc2', 'Blosc2'],
    ] as const
  ).map(([id, name, label]) => [id, { id, name, label }]),
)

// Filters up to this ID are built into HDF5; past it they are plugins.
export const H5_BUILT_IN_FILTER_MAX = 255

export function isH5PluginFilter(id: number): boolean {
  return id > H5_BUILT_IN_FILTER_MAX
}

// A plugin filter no plugin here decodes.
export function isUndecodableH5Filter(id: number): boolean {
  return isH5PluginFilter(id) && !H5_FILTER_PLUGINS.has(id)
}
