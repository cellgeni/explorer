// The NumPy `.npy` format: a magic string, a version, and a header that is a
// Python dict literal naming the array's dtype, order and shape, followed by
// the array's bytes. See numpy/lib/format.py.

export const NPY_MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59] as const // \x93NUMPY

// Magic, version and the version 1 header length: what is read to know how
// long the header is.
export const NPY_PREAMBLE_BYTES = 10
// Headers are padded to a multiple of 64 bytes and are a few hundred bytes
// for any array; a structured dtype with many fields can be longer.
export const NPY_MAX_HEADER_BYTES = 1024 * 1024

export class NpyFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NpyFormatError'
  }
}

// A dtype the masks are read in: one value a pixel.
export interface NpyDtype {
  // `u` unsigned, `i` signed, `b` bool, `f` float.
  readonly kind: 'u' | 'i' | 'b' | 'f'
  readonly itemSize: 1 | 2 | 4 | 8
  readonly littleEndian: boolean
  // As NumPy writes it, such as `<u2`.
  readonly descr: string
}

export interface NpyHeader {
  readonly version: number
  // Where the array's bytes start in the file.
  readonly dataOffset: number
  // The dtype as written, which may be one not read (`|O`, a structured dtype).
  readonly descr: string
  readonly fortranOrder: boolean
  readonly shape: readonly number[]
}

// How long the whole header is, from the first ten bytes.
export function npyHeaderByteLength(preamble: Uint8Array): number {
  checkMagic(preamble)
  const view = new DataView(preamble.buffer, preamble.byteOffset, preamble.byteLength)
  const major = preamble[6] ?? 0

  if (major === 1) {
    return NPY_PREAMBLE_BYTES + view.getUint16(8, true)
  }

  if (major === 2 || major === 3) {
    if (preamble.byteLength < 12) {
      throw new NpyFormatError('The .npy header is cut short.')
    }

    return 12 + view.getUint32(8, true)
  }

  throw new NpyFormatError(
    `The .npy file is format version ${major.toString()}; versions 1 to 3 are read.`,
  )
}

export function parseNpyHeader(bytes: Uint8Array): NpyHeader {
  const dataOffset = npyHeaderByteLength(bytes)
  const major = bytes[6] ?? 0
  const start = major === 1 ? NPY_PREAMBLE_BYTES : 12

  if (bytes.byteLength < dataOffset) {
    throw new NpyFormatError('The .npy header is cut short.')
  }

  // Versions 1 and 2 write latin-1, version 3 UTF-8; the keys and values
  // read are ASCII in all three.
  const text = new TextDecoder(major === 3 ? 'utf-8' : 'latin1').decode(
    bytes.subarray(start, dataOffset),
  )
  const value = parsePythonLiteral(text)

  if (!(value instanceof Map)) {
    throw new NpyFormatError('The .npy header is not a dictionary.')
  }

  const descr = value.get('descr')
  const fortranOrder = value.get('fortran_order')
  const shape = value.get('shape')

  if (typeof fortranOrder !== 'boolean' || !Array.isArray(shape)) {
    throw new NpyFormatError('The .npy header has no fortran_order or shape.')
  }

  if (!shape.every((size) => typeof size === 'number' && Number.isSafeInteger(size))) {
    throw new NpyFormatError('The .npy shape is not a tuple of whole numbers.')
  }

  return {
    version: major,
    dataOffset,
    // A structured dtype is a list of fields; it is kept as text to name it.
    descr: typeof descr === 'string' ? descr : 'a structured dtype',
    fortranOrder,
    shape: shape as number[],
  }
}

// The dtype, when it is one value of a kind masks hold; null otherwise.
export function npyDtype(descr: string): NpyDtype | null {
  const match = /^([<>|=]?)([uibf])(\d+)$/.exec(descr)

  if (match === null) {
    return null
  }

  const [, order = '', kind, size] = match
  const itemSize = Number(size)

  if (itemSize !== 1 && itemSize !== 2 && itemSize !== 4 && itemSize !== 8) {
    return null
  }

  if ((kind === 'b' && itemSize !== 1) || (kind === 'f' && itemSize < 4)) {
    return null
  }

  return {
    kind: kind as NpyDtype['kind'],
    itemSize,
    // `=` is the writing machine's order, little-endian on any machine NumPy
    // runs on today; `|` is a single byte.
    littleEndian: order !== '>',
    descr,
  }
}

// A dtype's name as NumPy prints it, for messages.
export function npyDtypeName(descr: string): string {
  const dtype = npyDtype(descr)

  if (dtype === null) {
    return descr === '|O' ? 'object' : descr
  }

  const bits = (dtype.itemSize * 8).toString()

  switch (dtype.kind) {
    case 'u':
      return `uint${bits}`
    case 'i':
      return `int${bits}`
    case 'b':
      return 'bool'
    case 'f':
      return `float${bits}`
  }
}

function checkMagic(bytes: Uint8Array) {
  if (
    bytes.byteLength < NPY_PREAMBLE_BYTES ||
    NPY_MAGIC.some((byte, index) => bytes[index] !== byte)
  ) {
    throw new NpyFormatError(
      'This is not a NumPy .npy file: it does not start \\x93NUMPY.',
    )
  }
}

export type PythonLiteral =
  | string
  | number
  | boolean
  | null
  | readonly PythonLiteral[]
  | ReadonlyMap<string, PythonLiteral>

// The Python literals a header holds: dicts with string keys, strings,
// whole numbers (with Python 2's `L`), True, False, None, tuples and lists
// (both read as arrays).
export function parsePythonLiteral(text: string): PythonLiteral {
  let position = 0

  const fail = (what: string): never => {
    throw new NpyFormatError(
      `The .npy header cannot be read: ${what} at character ${position.toString()}.`,
    )
  }
  const skipSpace = () => {
    while (position < text.length && /\s/.test(text[position] ?? '')) position += 1
  }
  const value = (): PythonLiteral => {
    skipSpace()
    const char = text[position]

    if (char === '{') {
      position += 1
      const map = new Map<string, PythonLiteral>()

      for (;;) {
        skipSpace()
        if (text[position] === '}') {
          position += 1
          return map
        }
        const key = value()
        if (typeof key !== 'string') fail('a key that is not a string')
        skipSpace()
        if (text[position] !== ':') fail('a missing colon')
        position += 1
        map.set(key as string, value())
        skipSpace()
        if (text[position] === ',') position += 1
        else if (text[position] !== '}') fail('a missing comma')
      }
    }

    if (char === '(' || char === '[') {
      const close = char === '(' ? ')' : ']'
      position += 1
      const items: PythonLiteral[] = []

      for (;;) {
        skipSpace()
        if (text[position] === close) {
          position += 1
          return items
        }
        items.push(value())
        skipSpace()
        if (text[position] === ',') position += 1
        else if (text[position] !== close) fail('a missing comma')
      }
    }

    if (char === "'" || char === '"') {
      const end = text.indexOf(char, position + 1)
      if (end < 0) fail('an unclosed string')
      const string = text.slice(position + 1, end)
      position = end + 1
      return string
    }

    const word = /^(?:True|False|None|-?\d+L?)/.exec(text.slice(position))?.[0]

    if (word === undefined) {
      return fail('an unexpected character')
    }

    position += word.length

    if (word === 'True') return true
    if (word === 'False') return false
    if (word === 'None') return null
    return Number(word.replace(/L$/, ''))
  }

  const result = value()
  skipSpace()

  if (position < text.length) {
    fail('text after the dictionary')
  }

  return result
}
