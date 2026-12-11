"""Write plugin-filters.h5: one small dataset per HDF5 plugin filter the H5
file worker installs from h5wasm-plugins (src/workers/h5FilterPlugins.ts).

Each dataset holds 0, 1, 2, ... as int32 (the same values for every filter),
in chunks of 32, so a test can check every value after decoding:

- lzf: LZF (32000), as h5py writes it
- blosc_lz4: Blosc (32001) with LZ4 and byte shuffle
- blosc2_zstd: Blosc2 (32026) with Zstandard
- bitshuffle_lz4: Bitshuffle (32008) with LZ4
- lz4: LZ4 (32004)
- zstd: Zstandard (32015)
- bzip2: BZip2 (307)
- gzip: deflate, built into h5wasm, for comparison

Usage (from the repository root):
    uv run --no-project --python 3.12 --with h5py --with hdf5plugin --with numpy \
        python src/test/fixtures/h5/make_plugin_filters.py
"""

from pathlib import Path

import h5py
import hdf5plugin
import numpy as np

OUT = Path(__file__).with_name("plugin-filters.h5")
VALUES = np.arange(100, dtype="<i4")
CHUNKS = (32,)

FILTERS = {
    "lzf": {"compression": "lzf"},
    "blosc_lz4": hdf5plugin.Blosc(cname="lz4", shuffle=hdf5plugin.Blosc.SHUFFLE),
    "blosc2_zstd": hdf5plugin.Blosc2(cname="zstd"),
    "bitshuffle_lz4": hdf5plugin.Bitshuffle(cname="lz4"),
    "lz4": hdf5plugin.LZ4(),
    "zstd": hdf5plugin.Zstd(),
    "bzip2": hdf5plugin.BZip2(),
    "gzip": {"compression": "gzip"},
}

with h5py.File(OUT, "w") as file:
    for name, options in FILTERS.items():
        file.create_dataset(name, data=VALUES, chunks=CHUNKS, **options)

with h5py.File(OUT, "r") as file:
    for name in FILTERS:
        assert (file[name][()] == VALUES).all(), name
        print(name, file[name]._filters)
