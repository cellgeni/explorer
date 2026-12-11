import { describe, expect, it, vi } from 'vitest'
import {
  H5_FILTER_UNAVAILABLE_ERROR_NAME,
  prepareH5FilterPlugins,
  type H5PluginModule,
} from './h5FilterPlugins'

function fakeModule() {
  const files = new Map<string, Uint8Array>()
  const module: H5PluginModule = {
    FS: {
      mkdirTree: vi.fn(),
      writeFile: (path, data) => {
        files.set(path, data)
      },
    },
    get_plugin_search_paths: () => ['/plugins', '/usr/local/hdf5/lib/plugin'],
  }
  return { module, files }
}

describe('prepareH5FilterPlugins (plan 21)', () => {
  it('writes each plugin a dataset needs to the first plugin folder, once', async () => {
    const { module, files } = fakeModule()
    const load = vi.fn(async () => Uint8Array.of(1, 2, 3))

    // Shuffle and deflate are built in; LZF and bitshuffle are plugins.
    await prepareH5FilterPlugins(module, '/X/data', [2, 32008, 1], load)
    await prepareH5FilterPlugins(module, '/X/indices', [32000, 32008], load)

    expect([...files.keys()].sort()).toEqual([
      '/plugins/libH5Zbshuf.so',
      '/plugins/libH5Zlzf.so',
    ])
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('refuses a plugin filter no plugin decodes, before reading anything', async () => {
    const { module, files } = fakeModule()
    const load = vi.fn(async () => Uint8Array.of(1))

    await expect(
      prepareH5FilterPlugins(module, '/X', [32000, 40000], load),
    ).rejects.toMatchObject({
      name: H5_FILTER_UNAVAILABLE_ERROR_NAME,
      message:
        "H5 dataset /X is compressed with HDF5 filter 40000, a plugin the browser's HDF5 library has no decoder for.",
    })
    expect(load).not.toHaveBeenCalled()
    expect(files.size).toBe(0)
  })

  it('tries a plugin that failed to load again on the next read', async () => {
    const { module, files } = fakeModule()
    const load = vi
      .fn<() => Promise<Uint8Array>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Uint8Array.of(7))

    await expect(prepareH5FilterPlugins(module, '/X', [32015], load)).rejects.toThrow(
      'offline',
    )
    await prepareH5FilterPlugins(module, '/X', [32015], load)

    expect([...files.keys()]).toEqual(['/plugins/libH5Zzstd.so'])
  })
})
