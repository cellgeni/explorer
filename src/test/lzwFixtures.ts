// Test encoders for TIFF-style LZW (MSB first, codes 256 clear and 257
// end), which TIFF strips and CZI subblocks use.

// TIFF LZW as tifffile (imagecodecs) writes it: the code table fills to the
// last 12-bit code before a clear code.
export function encodeTiffLzw(input: Uint8Array): { bytes: Uint8Array; maxCode: number } {
  const codes: (readonly [code: number, width: number])[] = []
  let table = new Map<number, number>()
  let nextCode = 258
  let width = 9
  let current = -1
  let maxCode = 0
  const emit = (code: number) => {
    codes.push([code, width])
    maxCode = code < 256 ? maxCode : Math.max(maxCode, code === 257 ? 0 : code)
  }
  const grow = () => {
    nextCode += 1

    if (nextCode === 4096) {
      emit(256)
      table = new Map()
      nextCode = 258
      width = 9
    } else if (nextCode > 2 ** width - 1) {
      width += 1
    }
  }

  emit(256)

  for (const byte of input) {
    const known = current < 0 ? byte : table.get(current * 256 + byte)

    if (known !== undefined) {
      current = known
      continue
    }

    emit(current)
    table.set(current * 256 + byte, nextCode)
    grow()
    current = byte
  }

  emit(current)
  grow()
  emit(257)

  const packed = new Uint8Array(
    Math.ceil(codes.reduce((sum, [, bits]) => sum + bits, 0) / 8),
  )
  let bitOffset = 0

  for (const [code, bits] of codes) {
    for (let bit = bits - 1; bit >= 0; bit -= 1) {
      if (((code >> bit) & 1) !== 0) {
        const byteIndex = bitOffset >> 3
        packed[byteIndex] = (packed[byteIndex] ?? 0) | (1 << (7 - (bitOffset & 7)))
      }

      bitOffset += 1
    }
  }

  return { bytes: packed, maxCode }
}
