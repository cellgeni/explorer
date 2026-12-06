// NumPy files for tests: `.npy` arrays as np.save writes them, and object
// `.npy` files whose pickle holds a dict of arrays, as Cellpose's `_seg.npy`
// does, written opcode for opcode as NumPy pickles them.

export interface TestNpyArray {
  // As a `.npy` header names it, such as `<u2`.
  readonly descr: string
  readonly shape: readonly number[]
  // The array's bytes, in the order `fortranOrder` says.
  readonly bytes: Uint8Array
  readonly fortranOrder?: boolean
}

// A 2D or 3D array of `values` (in C order) as `descr`, laid out in C or
// Fortran order.
export function testNpyArray(
  descr: string,
  shape: readonly number[],
  values: ArrayLike<number>,
  fortranOrder = false,
): TestNpyArray {
  const kind = descr.slice(1, 2)
  const itemSize = Number(descr.slice(2))
  const littleEndian = !descr.startsWith('>')
  const bytes = new Uint8Array(values.length * itemSize)
  const view = new DataView(bytes.buffer)
  const strides = fortranOrder
    ? shape.map((_size, axis) => shape.slice(0, axis).reduce((a, b) => a * b, 1))
    : shape.map((_size, axis) => shape.slice(axis + 1).reduce((a, b) => a * b, 1))
  const cStrides = shape.map((_size, axis) =>
    shape.slice(axis + 1).reduce((a, b) => a * b, 1),
  )

  for (let index = 0; index < values.length; index += 1) {
    const place = shape.reduce(
      (sum, size, axis) =>
        sum + (Math.floor(index / (cStrides[axis] ?? 1)) % size) * (strides[axis] ?? 1),
      0,
    )
    const value = values[index] ?? 0
    const offset = place * itemSize

    if (kind === 'f') {
      if (itemSize === 4) view.setFloat32(offset, value, littleEndian)
      else view.setFloat64(offset, value, littleEndian)
    } else if (itemSize === 1) {
      view.setUint8(offset, value & 0xff)
    } else if (itemSize === 2) {
      view.setUint16(offset, value & 0xffff, littleEndian)
    } else if (itemSize === 4) {
      view.setUint32(offset, value >>> 0, littleEndian)
    } else {
      view.setBigInt64(offset, BigInt(value), littleEndian)
    }
  }

  return { descr, shape, bytes, fortranOrder }
}

// A `.npy` file: version 1 unless the header needs more (or `version` says).
export function npyFile(
  array: TestNpyArray,
  options: { readonly version?: 1 | 2 } = {},
): Uint8Array<ArrayBuffer> {
  const shape =
    array.shape.length === 1
      ? `(${String(array.shape[0])},)`
      : `(${array.shape.join(', ')})`
  return npyBytes(
    `{'descr': '${array.descr}', 'fortran_order': ${array.fortranOrder === true ? 'True' : 'False'}, 'shape': ${shape}, }`,
    array.bytes,
    options.version ?? 1,
  )
}

export interface PickledNpyOptions {
  // The dict's entries: arrays, or other values the dict holds beside them.
  readonly entries: readonly (readonly [string, TestNpyArray | string | number])[]
  // 3 as NumPy 1 wrote, 4 as NumPy 2 writes; 5 writes arrays as `_frombuffer`.
  readonly protocol?: 3 | 4 | 5
  // NumPy's module names: `numpy.core` before NumPy 2, `numpy._core` after.
  readonly core?: 'numpy.core' | 'numpy._core'
}

// np.save of a dict: a 0-d object array holding it, pickled.
export function pickledDictNpy(options: PickledNpyOptions): Uint8Array<ArrayBuffer> {
  const protocol = options.protocol ?? 4
  const core = options.core ?? 'numpy._core'
  const pickle = new PickleWriter(protocol)

  pickle.op(0x80)
  pickle.u8(protocol)
  pickle.global(`${core}.multiarray`, '_reconstruct')
  pickle.memo()
  pickle.global('numpy', 'ndarray')
  pickle.memo()
  pickle.int(0)
  pickle.op(0x85) // TUPLE1
  pickle.bytes(Uint8Array.of(0x62))
  pickle.op(0x87) // TUPLE3
  pickle.op(0x52) // REDUCE
  pickle.op(0x28) // MARK
  pickle.int(1)
  pickle.op(0x29) // EMPTY_TUPLE
  pickle.dtype('O8', '|', 63)
  pickle.op(0x89) // NEWFALSE
  pickle.op(0x5d) // EMPTY_LIST
  pickle.op(0x7d) // EMPTY_DICT
  pickle.op(0x28) // MARK

  for (const [key, value] of options.entries) {
    pickle.string(key)

    if (typeof value === 'string') {
      pickle.string(value)
    } else if (typeof value === 'number') {
      pickle.op(0x47) // BINFLOAT
      pickle.float64BigEndian(value)
    } else {
      pickle.array(value, core)
    }
  }

  pickle.op(0x75) // SETITEMS
  pickle.op(0x61) // APPEND
  pickle.op(0x74) // TUPLE
  pickle.op(0x62) // BUILD
  pickle.op(0x2e) // STOP

  return npyBytes(
    "{'descr': '|O', 'fortran_order': False, 'shape': (), }",
    pickle.finish(),
    1,
  )
}

function npyBytes(
  dict: string,
  body: Uint8Array,
  version: 1 | 2,
): Uint8Array<ArrayBuffer> {
  const preamble = version === 1 ? 10 : 12
  const unpadded = preamble + dict.length + 1
  const padded = Math.ceil(unpadded / 64) * 64
  const header = `${dict}${' '.repeat(padded - unpadded)}\n`
  const output = new Uint8Array(preamble + header.length + body.byteLength)
  output.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, version, 0])
  const view = new DataView(output.buffer)

  if (version === 1) view.setUint16(8, header.length, true)
  else view.setUint32(8, header.length, true)

  for (let index = 0; index < header.length; index += 1) {
    output[preamble + index] = header.charCodeAt(index)
  }

  output.set(body, preamble + header.length)
  return output
}

class PickleWriter {
  private readonly parts: number[] = []
  private readonly bodies: Uint8Array[] = []
  private memoCount = 0

  constructor(private readonly protocol: 3 | 4 | 5) {}

  op(code: number) {
    this.parts.push(code)
  }

  u8(value: number) {
    this.parts.push(value & 0xff)
  }

  u32(value: number) {
    for (let shift = 0; shift < 32; shift += 8) this.parts.push((value >>> shift) & 0xff)
  }

  u64(value: number) {
    this.u32(value)
    this.u32(Math.floor(value / 2 ** 32))
  }

  float64BigEndian(value: number) {
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setFloat64(0, value, false)
    this.parts.push(...bytes)
  }

  int(value: number) {
    if (value >= 0 && value < 256) {
      this.op(0x4b)
      this.u8(value)
    } else {
      this.op(0x4a)
      this.u32(value)
    }
  }

  string(text: string) {
    const bytes = new TextEncoder().encode(text)
    if (bytes.length < 256 && this.protocol >= 4) {
      this.op(0x8c)
      this.u8(bytes.length)
    } else {
      this.op(0x58)
      this.u32(bytes.length)
    }
    this.parts.push(...bytes)
  }

  bytes(bytes: Uint8Array, bytearray = false) {
    if (bytearray) {
      this.op(0x96)
      this.u64(bytes.length)
    } else if (bytes.length < 256) {
      this.op(0x43)
      this.u8(bytes.length)
    } else {
      this.op(0x42)
      this.u32(bytes.length)
    }
    this.flush()
    this.bodies.push(bytes)
  }

  // Stores the top of the stack, as MEMOIZE (protocol 4) or BINPUT does.
  memo() {
    if (this.protocol >= 4) {
      this.op(0x94)
    } else {
      this.op(0x71)
      this.u8(this.memoCount)
    }
    this.memoCount += 1
  }

  global(module: string, name: string) {
    if (this.protocol >= 4) {
      this.string(module)
      this.string(name)
      this.op(0x93)
    } else {
      this.op(0x63)
      this.parts.push(...new TextEncoder().encode(`${module}\n${name}\n`))
    }
  }

  dtype(kind: string, order: string, flags = 0) {
    this.global('numpy', 'dtype')
    this.string(kind)
    this.op(0x89)
    this.op(0x88)
    this.op(0x87) // TUPLE3
    this.op(0x52) // REDUCE
    this.op(0x28) // MARK
    this.int(3)
    this.string(order)
    this.op(0x4e)
    this.op(0x4e)
    this.op(0x4e)
    this.op(0x4a)
    this.u32(-1)
    this.op(0x4a)
    this.u32(-1)
    this.int(flags)
    this.op(0x74) // TUPLE
    this.op(0x62) // BUILD
  }

  array(array: TestNpyArray, core: string) {
    const order = array.descr.slice(0, 1)
    const kind = array.descr.slice(1)

    if (this.protocol === 5) {
      this.global(`${core}.numeric`, '_frombuffer')
      this.op(0x28) // MARK
      this.bytes(array.bytes, true)
      this.dtype(kind, order)
      this.tuple(array.shape)
      this.string(array.fortranOrder === true ? 'F' : 'C')
      this.op(0x74) // TUPLE
      this.op(0x52) // REDUCE
      return
    }

    this.global(`${core}.multiarray`, '_reconstruct')
    this.global('numpy', 'ndarray')
    this.int(0)
    this.op(0x85)
    this.bytes(Uint8Array.of(0x62))
    this.op(0x87)
    this.op(0x52)
    this.op(0x28) // MARK
    this.int(1)
    this.tuple(array.shape)
    this.dtype(kind, order)
    this.op(array.fortranOrder === true ? 0x88 : 0x89)
    this.bytes(array.bytes)
    this.op(0x74) // TUPLE
    this.op(0x62) // BUILD
  }

  tuple(values: readonly number[]) {
    this.op(0x28)
    for (const value of values) this.int(value)
    this.op(0x74)
  }

  finish(): Uint8Array {
    this.flush()
    const output = new Uint8Array(this.bodies.reduce((sum, body) => sum + body.length, 0))
    let offset = 0
    for (const body of this.bodies) {
      output.set(body, offset)
      offset += body.length
    }
    return output
  }

  private flush() {
    if (this.parts.length > 0) {
      this.bodies.push(Uint8Array.from(this.parts))
      this.parts.length = 0
    }
  }
}
