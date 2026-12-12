"""Write the SpatialData points test fixture in this folder.

points.parquet/ is laid out as spatialdata writes a points element with Dask:
a folder of parts named part.0.parquet, part.1.parquet, with Dask's
`__null_dask_index__` column. Columns:

- x, y, z: float64 coordinates. Row 2 has no x.
- gene: the feature column, a pandas categorical (dictionary-encoded).
  Row 6 has none.
- cell: the instance column, nullable int64. Row 3 has none.
- score: a column spatialdata does not define, which readers leave out.

Rows (x, y, z, gene, cell), part 0 then part 1:

    0: (1, 1, 0.5, Actb, 10)
    1: (2, 3, 1.5, Gad1, 10)
    2: (-, 5, 2.0, Actb, 11)
    3: (8, 9, 2.5, Sst, -)
    4: (9, 9, 3.0, Actb, 11)
    5: (50, 40, 4.0, Gad1, 12)
    6: (0, 0, -, -, 12)

points_row_groups.parquet/ holds the same rows in row groups of two
(part 0: rows 0-1 and 2-3; part 1: rows 4-5 and 6), each with the x and y
minimum and maximum pyarrow records, for reads by row group.
points_no_statistics.parquet/ holds them in one part written without
statistics.

Usage (from the repository root):
    uv run --no-project --python 3.12 --with "pyarrow>=15" \
        python src/test/fixtures/spatialdata/make_points_fixtures.py
"""

from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
ROWS = [
    (1.0, 1.0, 0.5, "Actb", 10, 0.9),
    (2.0, 3.0, 1.5, "Gad1", 10, 0.8),
    (None, 5.0, 2.0, "Actb", 11, 0.7),
    (8.0, 9.0, 2.5, "Sst", None, 0.6),
    (9.0, 9.0, 3.0, "Actb", 11, 0.5),
    (50.0, 40.0, 4.0, "Gad1", 12, 0.4),
    (0.0, 0.0, None, None, 12, 0.3),
]
GENES = ["Actb", "Gad1", "Sst"]


def part(rows, first_row):
    genes = pa.DictionaryArray.from_arrays(
        pa.array([None if row[3] is None else GENES.index(row[3]) for row in rows], pa.int8()),
        pa.array(GENES),
    )
    return pa.table(
        {
            "x": pa.array([row[0] for row in rows], pa.float64()),
            "y": pa.array([row[1] for row in rows], pa.float64()),
            "z": pa.array([row[2] for row in rows], pa.float64()),
            "gene": genes,
            "cell": pa.array([row[4] for row in rows], pa.int64()),
            "score": pa.array([row[5] for row in rows], pa.float64()),
            "__null_dask_index__": pa.array(
                range(first_row, first_row + len(rows)), pa.int64()
            ),
        }
    )


def main():
    folder = HERE / "points.parquet"
    folder.mkdir(exist_ok=True)
    pq.write_table(part(ROWS[:4], 0), folder / "part.0.parquet", compression="snappy")
    pq.write_table(part(ROWS[4:], 4), folder / "part.1.parquet", compression="snappy")
    write_row_group_fixtures()


def write_row_group_fixtures():
    folder = HERE / "points_row_groups.parquet"
    folder.mkdir(exist_ok=True)
    for name, rows, first in (("part.0.parquet", ROWS[:4], 0), ("part.1.parquet", ROWS[4:], 4)):
        pq.write_table(part(rows, first), folder / name, compression="snappy", row_group_size=2)
    folder = HERE / "points_no_statistics.parquet"
    folder.mkdir(exist_ok=True)
    pq.write_table(
        part(ROWS, 0), folder / "part.0.parquet", compression="snappy", write_statistics=False
    )


if __name__ == "__main__":
    main()
