"""Write the PNG and JPEG reader test fixtures in this folder, each with the
samples it holds as the reference (raw samples, row by row, interleaved;
16-bit ones little-endian).

PNGs are written by pypng, an encoder independent of the app's decoder, so
that interlacing, bit depths and palettes are checked against another
reading of the specification:

- rgb8_interlaced.png / rgb8.u8: 37 x 29 RGB, 8-bit, Adam7.
- gray16_interlaced.png / gray16.u16: 37 x 29 grey, 16-bit, Adam7.
- gray2.png / gray2.u8: 37 x 29 grey, 2-bit (values 0-3, unscaled).
- rgba16.png / rgba16.u16: 21 x 13 RGB with alpha, 16-bit.
- palette_trns.png / palette_trns.u8: 21 x 13 palette image (Pillow) whose
  tRNS makes two entries transparent, as RGBA.

JPEGs are written by Pillow (libjpeg-turbo), with Pillow's decoded samples:

- gray.jpg / gray.u8: 45 x 37 grey, baseline.
- rgb444.jpg / rgb444.u8: 45 x 37 RGB, 4:4:4, JFIF at 300 dpi.
- rgb420_exif6.jpg / rgb420.u8: 45 x 37 RGB, 4:2:0, Exif orientation 6 and
  a resolution of 2000 pixels per centimetre; the samples are as stored
  (not turned).
- progressive.jpg: 45 x 37 RGB, progressive.

Usage (from the repository root):
    uv run --no-project --python 3.12 --with numpy --with pillow \\
        --with pypng python src/test/fixtures/raster/make_fixtures.py
"""

import io
from pathlib import Path

import numpy as np
import png
from PIL import Image

HERE = Path(__file__).resolve().parent


def pattern(height, width, channels, peak, seed):
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:height, 0:width]
    planes = []
    for channel in range(channels):
        base = peak / 2 + peak * 0.45 * np.sin((x + 3 * channel) / 4.0) * np.cos(
            (y - 2 * channel) / 5.0
        )
        planes.append(base + rng.normal(0, peak * 0.02, (height, width)))
    image = np.stack(planes, axis=-1).clip(0, peak)
    return image.round().astype(np.uint16 if peak > 255 else np.uint8)


def write_png(name, array, bitdepth, greyscale, alpha, interlace):
    height, width = array.shape[:2]
    channels = array.shape[2] if array.ndim == 3 else 1
    writer = png.Writer(
        width,
        height,
        greyscale=greyscale,
        alpha=alpha,
        bitdepth=bitdepth,
        interlace=interlace,
    )
    rows = array.reshape(height, width * channels)
    with open(HERE / name, "wb") as handle:
        writer.write(handle, rows.tolist())


def write_samples(name, array):
    data = array.astype("<u2") if array.dtype == np.uint16 else array
    (HERE / name).write_bytes(data.tobytes())


def pngs():
    rgb8 = pattern(29, 37, 3, 255, 1)
    write_png("rgb8_interlaced.png", rgb8, 8, False, False, True)
    write_samples("rgb8.u8", rgb8)

    gray16 = pattern(29, 37, 1, 65535, 2)[..., 0]
    write_png("gray16_interlaced.png", gray16, 16, True, False, True)
    write_samples("gray16.u16", gray16)

    gray2 = (pattern(29, 37, 1, 255, 3)[..., 0] // 64).astype(np.uint8)
    write_png("gray2.png", gray2, 2, True, False, False)
    write_samples("gray2.u8", gray2)

    rgba16 = pattern(13, 21, 4, 65535, 4)
    write_png("rgba16.png", rgba16, 16, False, True, False)
    write_samples("rgba16.u16", rgba16)

    indices = (pattern(13, 21, 1, 255, 5)[..., 0] // 32).astype(np.uint8)
    palette = [
        (10, 20, 30),
        (200, 0, 0),
        (0, 180, 0),
        (0, 0, 160),
        (255, 255, 0),
        (0, 255, 255),
        (255, 0, 255),
        (128, 128, 128),
    ]
    alpha = [255, 0, 255, 128, 255, 255, 255, 255]
    image = Image.fromarray(indices, mode="P")
    image.putpalette([value for colour in palette for value in colour])
    image.save(HERE / "palette_trns.png", transparency=bytes(alpha))
    rgba = np.array(
        [[(*palette[index], alpha[index]) for index in row] for row in indices],
        dtype=np.uint8,
    )
    write_samples("palette_trns.u8", rgba)


def decoded(path):
    return np.asarray(Image.open(path))


def jpegs():
    grey = pattern(37, 45, 1, 255, 6)[..., 0]
    Image.fromarray(grey, mode="L").save(HERE / "gray.jpg", quality=95)
    write_samples("gray.u8", decoded(HERE / "gray.jpg"))

    rgb = pattern(37, 45, 3, 255, 7)
    Image.fromarray(rgb, mode="RGB").save(
        HERE / "rgb444.jpg", quality=95, subsampling=0, dpi=(300, 300)
    )
    write_samples("rgb444.u8", decoded(HERE / "rgb444.jpg"))

    exif = Image.Exif()
    exif[0x0112] = 6
    exif[0x011A] = 2000.0
    exif[0x011B] = 2000.0
    exif[0x0128] = 3
    buffer = io.BytesIO()
    # No JFIF density, so the resolution is Exif's.
    Image.fromarray(rgb, mode="RGB").save(
        buffer, format="JPEG", quality=95, subsampling=2, exif=exif.tobytes()
    )
    (HERE / "rgb420_exif6.jpg").write_bytes(buffer.getvalue())
    write_samples("rgb420.u8", decoded(HERE / "rgb420_exif6.jpg"))

    Image.fromarray(rgb, mode="RGB").save(
        HERE / "progressive.jpg", quality=90, progressive=True
    )


if __name__ == "__main__":
    pngs()
    jpegs()
