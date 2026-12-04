# /// script
# requires-python = ">=3.10"
# dependencies = ["h5py==3.15.1", "hdf5plugin==7.1.0", "numpy==2.3.5"]
# ///
"""Writes the BigDataViewer fixtures for src/bdv and src/hdf5 tests, with the
HDF5 C library through h5py:

    uv run src/test/fixtures/bdv/make_bdv_fixtures.py src/test/fixtures/bdv

- tiny.h5 / tiny.xml: the layout BigStitcher and Fiji write (superblock 0,
  symbol-table groups, version 1 B-tree chunk indexes). Setups 0-3 are two
  channels on two tiles; timepoints 0 and 2; two levels. Cells are int16, so
  read as uint16 (BDV's legacy rule), with values above 32767. Each setup has
  its own filters: deflate after shuffle, scale-offset then deflate, none,
  and Fletcher-32 after deflate. Timepoint 2 has no setup 3 (a MissingView),
  and setup 2's first level at timepoint 0 has only some chunks written.
- uint8.h5 / uint8.xml: HDF5 1.8 format (superblock 2, version 2 object
  headers, groups of link messages), with the setup's `dataType` attribute
  as a variable-length string and uint8 cells.
- latest.h5 / latest.xml: HDF5 1.10+ format (superblock 3, version 4
  layouts): a fixed array chunk index on level 0, a single-chunk index on
  level 1, an implicit index on level 2; `dataType` as a fixed-length string.
- many-timepoints.h5: 40 timepoint groups, so the root group's symbol table
  spans several nodes; timepoints 0, 17 and 39 hold cells of setup 0.
- paged-fixed-array.h5: a dataset of 1,100 chunks in HDF5 1.10+ format,
  whose fixed array index is split into pages of 1,024 entries.
- spread-btree.h5: a dataset of 800 chunks in the BDV layout's format, whose
  version 1 B-tree leaves sit between the chunks, past the first 256 KiB.
- zstd.h5: two setups with no XML, compressed with the Zstandard plugin
  filter (hdf5plugin's build of H5Zzstd): setup 0 alone, setup 1 after
  shuffle. Each chunk is 160 KiB, more than one Zstandard block holds.

Cell values follow `value()` below, which the tests repeat.
"""

import sys
from pathlib import Path

import h5py
import hdf5plugin
import numpy as np


def value(setup, timepoint, level, z, y, x):
    return 5000 + setup * 10000 + timepoint * 1000 + level * 500 + z * 50 + y * 2 + x


def cells(setup, timepoint, level, shape):
    z, y, x = np.indices(shape)
    return value(setup, timepoint, level, z, y, x)


def write_setup_info(f, setup, resolutions, subdivisions):
    group = f.require_group(f"s{setup:02d}")
    group["resolutions"] = np.array(resolutions, dtype=np.float64)
    group["subdivisions"] = np.array(subdivisions, dtype=np.int32)
    return group


def tiny(folder):
    # Level 0 is z, y, x = 6, 24, 72 in chunks of 2, 8, 8: 81 chunks, more
    # than one B-tree leaf holds.
    shapes = [(6, 24, 72), (6, 12, 36)]
    resolutions = [[1, 1, 1], [2, 2, 1]]
    subdivisions = [[8, 8, 2], [8, 8, 2]]
    filters = {
        0: dict(compression="gzip", compression_opts=4, shuffle=True),
        1: dict(scaleoffset=0, compression="gzip"),
        2: dict(),
        3: dict(fletcher32=True, compression="gzip"),
    }
    with h5py.File(folder / "tiny.h5", "w") as f:
        for setup in range(4):
            write_setup_info(f, setup, resolutions, subdivisions)
        for timepoint in (0, 2):
            for setup in range(4):
                if timepoint == 2 and setup == 3:
                    continue
                for level, shape in enumerate(shapes):
                    data = cells(setup, timepoint, level, shape)
                    stored = data.astype(np.uint16).view(np.int16)
                    path = f"t{timepoint:05d}/s{setup:02d}/{level}/cells"
                    dataset = f.create_dataset(
                        path,
                        shape=shape,
                        dtype=np.int16,
                        chunks=(2, 8, 8),
                        fillvalue=0,
                        **filters[setup],
                    )
                    if setup == 2 and timepoint == 0 and level == 0:
                        # Only the first z chunk and the left half are written.
                        dataset[0:2, :, 0:32] = stored[0:2, :, 0:32]
                    else:
                        dataset[...] = stored
    write_xml(
        folder / "tiny.xml",
        "tiny.h5",
        setups=[
            dict(id=s, name=f"setup {s}", size=(72, 24, 6), voxel=(0.5, 0.5, 2.0),
                 channel=s % 2, tile=s // 2)
            for s in range(4)
        ],
        channels=[(0, "488 nm"), (1, "561 nm")],
        tiles=[(0, "0"), (1, "1")],
        timepoints='<Timepoints type="pattern"><integerpattern>0, 2</integerpattern></Timepoints>',
        missing='<MissingViews><MissingView timepoint="2" setup="3" /></MissingViews>',
        unit="µm",
    )


def uint8(folder):
    with h5py.File(folder / "uint8.h5", "w", libver=("v108", "v108")) as f:
        group = write_setup_info(f, 0, [[1, 1, 1]], [[16, 16, 4]])
        group.attrs["dataType"] = "uint8"
        data = (cells(0, 0, 0, (4, 16, 20)) % 251).astype(np.uint8)
        f.create_dataset("t00000/s00/0/cells", data=data, chunks=(4, 16, 16),
                         compression="gzip")
    write_xml(
        folder / "uint8.xml",
        "uint8.h5",
        setups=[dict(id=0, name="only", size=(20, 16, 4), voxel=(100, 100, 400),
                     channel=0, tile=0)],
        channels=[(0, "0")],
        tiles=[(0, "0")],
        timepoints='<Timepoints type="range"><first>0</first><last>0</last></Timepoints>',
        unit="nm",
    )


def latest(folder):
    with h5py.File(folder / "latest.h5", "w", libver="latest") as f:
        group = write_setup_info(f, 0, [[1, 1, 1], [2, 2, 2], [4, 4, 4]],
                                 [[8, 8, 4], [16, 16, 4], [8, 8, 2]])
        group.attrs.create("dataType", np.bytes_("uint16"))
        level0 = cells(0, 0, 0, (4, 16, 24)).astype(np.uint16)
        f.create_dataset("t00000/s00/0/cells", data=level0, chunks=(4, 8, 8),
                         compression="gzip", shuffle=True)
        level1 = cells(0, 0, 1, (2, 8, 12)).astype(np.uint16)
        f.create_dataset("t00000/s00/1/cells", data=level1, chunks=(2, 8, 12),
                         compression="gzip")
        # Early allocation without filters gives an implicit index.
        level2 = cells(0, 0, 2, (1, 4, 6)).astype(np.uint16)
        space = h5py.h5s.create_simple((1, 4, 6))
        dcpl = h5py.h5p.create(h5py.h5p.DATASET_CREATE)
        dcpl.set_chunk((1, 2, 2))
        dcpl.set_alloc_time(h5py.h5d.ALLOC_TIME_EARLY)
        f.require_group("t00000/s00/2")
        dataset = h5py.h5d.create(f.id, b"t00000/s00/2/cells", h5py.h5t.NATIVE_UINT16,
                                  space, dcpl=dcpl)
        dataset.write(h5py.h5s.ALL, h5py.h5s.ALL, level2)
    write_xml(
        folder / "latest.xml",
        "latest.h5",
        setups=[dict(id=0, name="latest", size=(24, 16, 4), voxel=(1, 1, 1),
                     channel=0, tile=0)],
        channels=[(0, "0")],
        tiles=[(0, "0")],
        timepoints='<Timepoints type="range"><first>0</first><last>0</last></Timepoints>',
        unit="um",
    )


def many_timepoints(folder):
    with h5py.File(folder / "many-timepoints.h5", "w") as f:
        write_setup_info(f, 0, [[1, 1, 1]], [[4, 4, 1]])
        for timepoint in range(40):
            f.create_group(f"t{timepoint:05d}")
        # Only some timepoints hold cells, which keeps the file small.
        for timepoint in (0, 17, 39):
            data = cells(0, timepoint, 0, (1, 4, 4)).astype(np.uint16).view(np.int16)
            f.create_dataset(f"t{timepoint:05d}/s00/0/cells", data=data, chunks=(1, 4, 4))


def paged_fixed_array(folder):
    with h5py.File(folder / "paged-fixed-array.h5", "w", libver="latest") as f:
        data = (np.arange(8800) % 256).astype(np.uint8).reshape(1, 1, 8800)
        f.create_dataset("data", data=data, chunks=(1, 1, 8))


def spread_btree(folder):
    with h5py.File(folder / "spread-btree.h5", "w") as f:
        data = (np.arange(800 * 512) % 251).astype(np.uint8).reshape(1, 1, 800 * 512)
        f.create_dataset("data", data=data, chunks=(1, 1, 512))


def zstd(folder):
    shape = (4, 128, 320)
    filters = {
        0: dict(**hdf5plugin.Zstd()),
        1: dict(shuffle=True, **hdf5plugin.Zstd(clevel=9)),
    }
    with h5py.File(folder / "zstd.h5", "w") as f:
        for setup in range(2):
            write_setup_info(f, setup, [[1, 1, 1]], [[160, 128, 4]])
            data = cells(setup, 0, 0, shape).astype(np.uint16).view(np.int16)
            f.create_dataset(f"t00000/s{setup:02d}/0/cells", data=data,
                             chunks=(4, 128, 160), **filters[setup])


def write_xml(path, h5, setups, channels, tiles, timepoints, unit, missing=""):
    setup_xml = "\n".join(
        f"""      <ViewSetup>
        <id>{s['id']}</id>
        <name>{s['name']}</name>
        <size>{' '.join(str(v) for v in s['size'])}</size>
        <voxelSize>
          <unit>{unit}</unit>
          <size>{' '.join(str(v) for v in s['voxel'])}</size>
        </voxelSize>
        <attributes>
          <illumination>0</illumination>
          <channel>{s['channel']}</channel>
          <tile>{s['tile']}</tile>
          <angle>0</angle>
        </attributes>
      </ViewSetup>"""
        for s in setups
    )

    def attributes(name, tag, entries):
        items = "".join(
            f"<{tag}><id>{i}</id><name>{n}</name></{tag}>" for i, n in entries
        )
        return f'      <Attributes name="{name}">{items}</Attributes>'

    registrations = "\n".join(
        f'    <ViewRegistration timepoint="0" setup="{s["id"]}"><ViewTransform type="affine">'
        f"<Name>calibration</Name><affine>1.0 0.0 0.0 0.0 0.0 1.0 0.0 0.0 0.0 0.0 4.0 0.0</affine>"
        f"</ViewTransform></ViewRegistration>"
        for s in setups
    )
    path.write_text(
        f"""<?xml version="1.0" encoding="UTF-8"?>
<SpimData version="0.2">
  <BasePath type="relative">.</BasePath>
  <SequenceDescription>
    <ImageLoader format="bdv.hdf5">
      <hdf5 type="relative">{h5}</hdf5>
    </ImageLoader>
    <ViewSetups>
{setup_xml}
{attributes("illumination", "Illumination", [(0, "0")])}
{attributes("channel", "Channel", channels)}
{attributes("tile", "Tile", tiles)}
{attributes("angle", "Angle", [(0, "0")])}
    </ViewSetups>
    {timepoints}
    {missing}
  </SequenceDescription>
  <ViewRegistrations>
{registrations}
  </ViewRegistrations>
</SpimData>
""",
        encoding="utf-8",
    )


if __name__ == "__main__":
    out = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
    out.mkdir(parents=True, exist_ok=True)
    tiny(out)
    uint8(out)
    latest(out)
    many_timepoints(out)
    paged_fixed_array(out)
    spread_btree(out)
    zstd(out)
