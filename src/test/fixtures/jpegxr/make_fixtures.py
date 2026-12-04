"""Write the JPEG XR decoder test fixtures in this folder: JPEG XR images (as
Zeiss CZI subblocks store them), encoded losslessly by imagecodecs (jxrlib),
with the source pixels as the reference (raw little-endian samples, row by
row, components interleaved, red first).

- gradient_gray8.jxr / .u8: 45 x 37 8-bit grey (8bppGray).
- gradient_gray16.jxr / .u16: 45 x 37 16-bit grey with a 12-bit range
  (16bppGray), like a Zeiss Gray16 fluorescence frame.
- gradient_bgr24.jxr / .u8: 45 x 37 8-bit colour stored blue-green-red
  (24bppBGR), as Zeiss stores Bgr24 frames. imagecodecs writes 24bppRGB, so
  the pixel format GUID is changed to 24bppBGR, its last byte 0x0D to 0x0C;
  jxrlib then decodes the same image with blue first, which imagecodecs turns
  back to the source's red first.
- gradient_rgb48.jxr / .u16: 45 x 37 16-bit colour (48bppRGB), as Zeiss
  stores Bgr48 frames.
- small_rgba32.jxr: 8 x 8 8-bit colour with alpha (32bppRGBA), which the
  viewer refuses.

Odd sizes exercise partial 16 x 16 macroblocks.

Usage (from the repository root):
    uv run --no-project --python 3.12 --with numpy --with imagecodecs \\
        python src/test/fixtures/jpegxr/make_fixtures.py
"""

from pathlib import Path

import imagecodecs
import numpy as np

HERE = Path(__file__).resolve().parent
PIXEL_FORMAT_24BPP_RGB = bytes.fromhex("24c3dd6f034efe4bb1853d77768dc90d")
PIXEL_FORMAT_24BPP_BGR = bytes.fromhex("24c3dd6f034efe4bb1853d77768dc90c")


def gradient(height, width, peak, noise, seed):
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:height, 0:width]
    image = peak / 2 + peak * 0.4 * np.sin(x / 5.0) * np.cos(y / 7.0)
    return (image + rng.normal(0, noise, (height, width))).clip(0, peak)


def colour(peak, noise, dtype):
    return np.stack(
        [gradient(37, 45, peak, noise, seed) for seed in (1, 2, 3)], axis=-1
    ).astype(dtype)


def write(name, image, suffix, encoded=None):
    if encoded is None:
        encoded = imagecodecs.jpegxr_encode(image)
    assert np.array_equal(imagecodecs.jpegxr_decode(encoded), image)
    (HERE / f"{name}.jxr").write_bytes(encoded)
    little_endian = image.astype(image.dtype.newbyteorder("<"))
    (HERE / f"{name}.{suffix}").write_bytes(little_endian.tobytes())


def main():
    write("gradient_gray8", gradient(37, 45, 255, 10, 1).astype(np.uint8), "u8")
    write("gradient_gray16", gradient(37, 45, 4095, 60, 1).astype(np.uint16), "u16")
    bgr = colour(255, 10, np.uint8)
    encoded = imagecodecs.jpegxr_encode(bgr)
    assert encoded.count(PIXEL_FORMAT_24BPP_RGB) == 1
    write(
        "gradient_bgr24",
        bgr,
        "u8",
        encoded.replace(PIXEL_FORMAT_24BPP_RGB, PIXEL_FORMAT_24BPP_BGR),
    )
    write("gradient_rgb48", colour(65535, 2000, np.uint16), "u16")
    rgba = np.full((8, 8, 4), 255, np.uint8)
    (HERE / "small_rgba32.jxr").write_bytes(imagecodecs.jpegxr_encode(rgba))


if __name__ == "__main__":
    main()
