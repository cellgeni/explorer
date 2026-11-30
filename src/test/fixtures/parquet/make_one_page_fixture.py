"""A Parquet file written as fastparquet writes it, for the row preview.

one-page.parquet: 2,000 rows in two row groups of 1,000, every column chunk
one page (fastparquet writes no more), PLAIN, ZSTD:
  id (int64, 0..1999), x (double, id / 4), label (string "cell-00000"),
  flag (bool, even ids).
pyarrow's writer splits chunks into pages of about 1 MB, so it cannot make
this file: a reader that wants the first rows of a column has to take all of
its chunk.

    uv run --no-project --python 3.12 --with fastparquet --with pandas \
        --with numpy --with zstandard \
        python src/test/fixtures/parquet/make_one_page_fixture.py
"""

from pathlib import Path

import fastparquet
import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROWS = 2000
ROW_GROUP_ROWS = 1000


def main():
    table = pd.DataFrame(
        {
            "id": np.arange(ROWS, dtype="int64"),
            "x": np.arange(ROWS, dtype="float64") / 4,
            "label": [f"cell-{i:05d}" for i in range(ROWS)],
            "flag": [i % 2 == 0 for i in range(ROWS)],
        }
    )
    fastparquet.write(
        HERE / "one-page.parquet",
        table,
        compression="ZSTD",
        row_group_offsets=list(range(0, ROWS, ROW_GROUP_ROWS)),
        stats=True,
    )


if __name__ == "__main__":
    main()
