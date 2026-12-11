import bloscUrl from 'h5wasm-plugins/plugins/libH5Zblosc.so?url'
import blosc2Url from 'h5wasm-plugins/plugins/libH5Zblosc2.so?url'
import bshufUrl from 'h5wasm-plugins/plugins/libH5Zbshuf.so?url'
import bz2Url from 'h5wasm-plugins/plugins/libH5Zbz2.so?url'
import bitgroomUrl from 'h5wasm-plugins/plugins/libH5Zbitgroom.so?url'
import bitroundUrl from 'h5wasm-plugins/plugins/libH5Zbitround.so?url'
import jpegUrl from 'h5wasm-plugins/plugins/libH5Zjpeg.so?url'
import lz4Url from 'h5wasm-plugins/plugins/libH5Zlz4.so?url'
import lzfUrl from 'h5wasm-plugins/plugins/libH5Zlzf.so?url'
import zfpUrl from 'h5wasm-plugins/plugins/libH5Zzfp.so?url'
import zstdUrl from 'h5wasm-plugins/plugins/libH5Zzstd.so?url'
import {
  H5_FILTER_PLUGINS,
  isUndecodableH5Filter,
  type H5FilterPlugin,
  type H5FilterPluginName,
} from '../hdf5/hdf5PluginFilters'

// HDF5 plugin filters for the H5 file worker (plan 21). h5wasm reads a chunk
// under a filter it has no plugin for as zeros, with no error, so a dataset's
// filters are checked before its values are read: a plugin h5wasm-plugins has
// (built for h5wasm 0.10) is fetched and written to the module's plugin folder,
// once a worker, and HDF5 loads it when a chunk first needs it; any other
// plugin filter is refused.

const PLUGIN_URLS: Readonly<Record<H5FilterPluginName, string>> = {
  blosc: bloscUrl,
  blosc2: blosc2Url,
  bshuf: bshufUrl,
  bz2: bz2Url,
  bitgroom: bitgroomUrl,
  bitround: bitroundUrl,
  jpeg: jpegUrl,
  lz4: lz4Url,
  lzf: lzfUrl,
  zfp: zfpUrl,
  zstd: zstdUrl,
}

export type H5FilterPluginLoader = (plugin: H5FilterPlugin) => Promise<Uint8Array>

// The part of h5wasm's module the plugins are written through.
export interface H5PluginModule {
  readonly FS: {
    mkdirTree(path: string): void
    writeFile(path: string, data: Uint8Array): void
  }
  get_plugin_search_paths(): string[]
}

export const H5_FILTER_UNAVAILABLE_ERROR_NAME = 'H5FilterUnavailableError'

export class H5FilterUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = H5_FILTER_UNAVAILABLE_ERROR_NAME
  }
}

export const fetchH5FilterPlugin: H5FilterPluginLoader = async (plugin) => {
  const response = await fetch(PLUGIN_URLS[plugin.name])

  if (!response.ok) {
    throw new H5FilterUnavailableError(
      `The HDF5 ${plugin.label} plugin did not load: HTTP ${response.status.toString()}.`,
    )
  }

  return new Uint8Array(await response.arrayBuffer())
}

// By module, then by plugin: each written once.
const installed = new WeakMap<H5PluginModule, Map<H5FilterPluginName, Promise<void>>>()

// Makes the dataset at `path`, under these filter IDs, readable: its plugins
// written to the module's plugin folder, or an error naming a filter no plugin
// decodes.
export async function prepareH5FilterPlugins(
  module: H5PluginModule,
  path: string,
  filterIds: readonly number[],
  load: H5FilterPluginLoader = fetchH5FilterPlugin,
): Promise<void> {
  const undecodable = filterIds.find(isUndecodableH5Filter)

  if (undecodable !== undefined) {
    throw new H5FilterUnavailableError(
      `H5 dataset ${path} is compressed with HDF5 filter ${undecodable.toString()}, a plugin the browser's HDF5 library has no decoder for.`,
    )
  }

  const plugins = filterIds.flatMap((id) => H5_FILTER_PLUGINS.get(id) ?? [])

  if (plugins.length === 0) {
    return
  }

  let byName = installed.get(module)

  if (byName === undefined) {
    byName = new Map()
    installed.set(module, byName)
  }

  const modulePlugins = byName

  await Promise.all(
    plugins.map((plugin) => {
      let install = modulePlugins.get(plugin.name)

      if (install === undefined) {
        install = load(plugin).then((bytes) => {
          const folder = module.get_plugin_search_paths()[0]

          if (folder === undefined) {
            throw new H5FilterUnavailableError(
              `The HDF5 ${plugin.label} plugin has no folder to go in.`,
            )
          }

          module.FS.mkdirTree(folder)
          module.FS.writeFile(`${folder}/libH5Z${plugin.name}.so`, bytes)
        })
        // A failed load is tried again on the next read.
        install.catch(() => {
          modulePlugins.delete(plugin.name)
        })
        modulePlugins.set(plugin.name, install)
      }

      return install
    }),
  )
}
