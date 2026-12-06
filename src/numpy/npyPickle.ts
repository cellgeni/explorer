import { NpyFormatError } from './npyFormat'
import type { NpyByteSource } from './npyByteSource'

// The pickle an object `.npy` holds (`np.save` of a dict, such as Cellpose's
// `_seg.npy`), read as data: no Python is run and no class is made. The
// opcodes that build tuples, lists, dicts, strings and numbers are followed;
// NumPy's arrays (`numpy.core.multiarray._reconstruct` and the `BUILD` that
// sets their shape, dtype, order and bytes, or `_frombuffer` at protocol 5)
// and dtypes are recognised; anything else a pickle names becomes an opaque
// value. An array's bytes are not read: each is kept as its place in the
// file, so a dict of large arrays is read in a few requests, and the one
// array used is then read in parts as a plain `.npy` array is.

// A run of bytes in the pickle: its place in the file, or the bytes (small
// runs, and bytes rebuilt from Python 2's latin-1 strings).
export class PickleBytes {
  constructor(
    readonly length: number,
    readonly offset?: number,
    readonly bytes?: Uint8Array,
  ) {}
}

// A NumPy dtype: `descr` as `.npy` headers write it, such as `<u2`.
export class PickleDtype {
  constructor(public descr: string) {}
}

export class PickleArray {
  shape: readonly number[] = []
  dtype: PickleDtype | null = null
  fortranOrder = false
  // The bytes, or the items of an object array.
  data: PickleBytes | readonly PickleValue[] | null = null
}

// A class, function or object the pickle names that is not read.
export class PickleOpaque {
  constructor(readonly name: string) {}
}

export type PickleValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | PickleBytes
  | PickleDtype
  | PickleArray
  | PickleOpaque
  | readonly PickleValue[]
  | Map<PickleValue, PickleValue>

// A class or function a GLOBAL names, until it is called.
class PickleGlobal {
  constructor(
    readonly module: string,
    readonly name: string,
  ) {}
}

type StackValue = PickleValue | PickleGlobal

// Bytes longer than this are kept as their place in the file, not read.
const INLINE_BYTES = 64 * 1024
// How much is read at a time while the opcodes are followed: after an
// array's bytes are skipped, the next opcodes are usually a few hundred bytes
// before the next array's.
const READ_AHEAD_BYTES = 32 * 1024
// The most the pickle's own structure (strings, small bytes) may take; a
// mask's dict is a few kilobytes beside its arrays.
const MAX_INLINE_TOTAL_BYTES = 64 * 1024 * 1024

const MULTIARRAY_MODULES = new Set(['numpy.core.multiarray', 'numpy._core.multiarray'])
const NUMERIC_MODULES = new Set(['numpy.core.numeric', 'numpy._core.numeric'])

// The value pickled from `start` to its STOP opcode.
export async function readPickle(
  source: NpyByteSource,
  start: number,
  signal?: AbortSignal,
): Promise<PickleValue> {
  const reader = new BufferedReader(source, start, signal)
  const stack: StackValue[] = []
  const marks: number[] = []
  const memo = new Map<number, StackValue>()
  let inlineTotal = 0

  const pop = (): StackValue => {
    if (stack.length === 0) throw corrupt('pops an empty stack')
    return stack.pop() as StackValue
  }
  const top = (): StackValue => {
    if (stack.length === 0) throw corrupt('reads an empty stack')
    return stack[stack.length - 1] as StackValue
  }
  const popMark = (): StackValue[] => {
    const mark = marks.pop()
    if (mark === undefined) throw corrupt('has no mark')
    return stack.splice(mark)
  }
  const data = (value: StackValue): PickleValue =>
    value instanceof PickleGlobal ? new PickleOpaque(globalName(value)) : value
  const readBytes = async (length: number): Promise<PickleBytes> => {
    const offset = reader.position

    if (length > INLINE_BYTES) {
      reader.skip(length)
      return new PickleBytes(length, offset)
    }

    inlineTotal += length
    if (inlineTotal > MAX_INLINE_TOTAL_BYTES) throw tooLarge()
    return new PickleBytes(length, offset, await reader.bytes(length))
  }
  const readText = async (length: number): Promise<string> => {
    inlineTotal += length
    if (inlineTotal > MAX_INLINE_TOTAL_BYTES) throw tooLarge()
    return new TextDecoder().decode(await reader.bytes(length))
  }

  for (;;) {
    const opcode = await reader.uint8()

    switch (opcode) {
      case 0x80: // PROTO
        await reader.uint8()
        break
      case 0x95: // FRAME: frames only group opcodes.
        await reader.uint64()
        break
      case 0x2e: // STOP
        return data(pop())
      case 0x28: // MARK
        marks.push(stack.length)
        break
      case 0x30: // POP
        if (marks.at(-1) === stack.length) marks.pop()
        else pop()
        break
      case 0x31: // POP_MARK
        popMark()
        break
      case 0x32: // DUP
        stack.push(top())
        break
      case 0x4e: // NONE
        stack.push(null)
        break
      case 0x88: // NEWTRUE
        stack.push(true)
        break
      case 0x89: // NEWFALSE
        stack.push(false)
        break
      case 0x4a: // BININT
        stack.push(await reader.int32())
        break
      case 0x4b: // BININT1
        stack.push(await reader.uint8())
        break
      case 0x4d: // BININT2
        stack.push(await reader.uint16())
        break
      case 0x8a: // LONG1
        stack.push(longValue(await reader.bytes(await reader.uint8())))
        break
      case 0x8b: // LONG4
        stack.push(longValue(await reader.bytes(await reader.int32())))
        break
      case 0x47: // BINFLOAT
        stack.push(await reader.float64BigEndian())
        break
      case 0x58: // BINUNICODE
        stack.push(await readText(await reader.uint32()))
        break
      case 0x8c: // SHORT_BINUNICODE
        stack.push(await readText(await reader.uint8()))
        break
      case 0x8d: // BINUNICODE8
        stack.push(await readText(await reader.uint64()))
        break
      case 0x42: // BINBYTES
      case 0x54: // BINSTRING (Python 2's str)
        stack.push(await readBytes(await reader.uint32()))
        break
      case 0x43: // SHORT_BINBYTES
      case 0x55: // SHORT_BINSTRING
        stack.push(await readBytes(await reader.uint8()))
        break
      case 0x8e: // BINBYTES8
      case 0x96: // BYTEARRAY8
        stack.push(await readBytes(await reader.uint64()))
        break
      case 0x29: // EMPTY_TUPLE
        stack.push([])
        break
      case 0x74: // TUPLE
        stack.push(popMark().map(data))
        break
      case 0x85: // TUPLE1
        stack.push([data(pop())])
        break
      case 0x86: {
        // TUPLE2
        const second = data(pop())
        stack.push([data(pop()), second])
        break
      }
      case 0x87: {
        // TUPLE3
        const third = data(pop())
        const second = data(pop())
        stack.push([data(pop()), second, third])
        break
      }
      case 0x5d: // EMPTY_LIST
      case 0x8f: // EMPTY_SET (read as a list)
        stack.push([])
        break
      case 0x6c: // LIST
      case 0x91: // FROZENSET
        stack.push(popMark().map(data))
        break
      case 0x61: {
        // APPEND
        const item = data(pop())
        listOf(top()).push(item)
        break
      }
      case 0x65: // APPENDS
      case 0x90: {
        // ADDITEMS
        const items = popMark().map(data)
        listOf(top()).push(...items)
        break
      }
      case 0x7d: // EMPTY_DICT
        stack.push(new Map())
        break
      case 0x64: {
        // DICT
        const items = popMark()
        const map = new Map<PickleValue, PickleValue>()
        for (let index = 0; index + 1 < items.length; index += 2) {
          map.set(dictKey(items[index] ?? null), data(items[index + 1] ?? null))
        }
        stack.push(map)
        break
      }
      case 0x73: {
        // SETITEM
        const value = data(pop())
        const key = dictKey(pop())
        dictOf(top()).set(key, value)
        break
      }
      case 0x75: {
        // SETITEMS
        const items = popMark()
        const map = dictOf(top())
        for (let index = 0; index + 1 < items.length; index += 2) {
          map.set(dictKey(items[index] ?? null), data(items[index + 1] ?? null))
        }
        break
      }
      case 0x63: {
        // GLOBAL
        const module = await reader.line()
        stack.push(new PickleGlobal(module, await reader.line()))
        break
      }
      case 0x93: {
        // STACK_GLOBAL
        const name = pop()
        const module = pop()
        if (typeof module !== 'string' || typeof name !== 'string') {
          throw corrupt('names a global that is not a string')
        }
        stack.push(new PickleGlobal(module, name))
        break
      }
      case 0x52: {
        // REDUCE
        const args = pop()
        stack.push(reduce(pop(), Array.isArray(args) ? args : []))
        break
      }
      case 0x81: {
        // NEWOBJ
        pop()
        stack.push(new PickleOpaque(globalNameOf(pop())))
        break
      }
      case 0x92: {
        // NEWOBJ_EX
        pop()
        pop()
        stack.push(new PickleOpaque(globalNameOf(pop())))
        break
      }
      case 0x62: {
        // BUILD
        const state = data(pop())
        build(top(), state)
        break
      }
      case 0x94: // MEMOIZE
        memo.set(memo.size, top())
        break
      case 0x71: // BINPUT
        memo.set(await reader.uint8(), top())
        break
      case 0x72: // LONG_BINPUT
        memo.set(await reader.uint32(), top())
        break
      case 0x68: // BINGET
        stack.push(memoValue(memo, await reader.uint8()))
        break
      case 0x6a: // LONG_BINGET
        stack.push(memoValue(memo, await reader.uint32()))
        break
      case 0x70: // PUT
        memo.set(Number(await reader.line()), top())
        break
      case 0x67: // GET
        stack.push(memoValue(memo, Number(await reader.line())))
        break
      case 0x97: // NEXT_BUFFER
      case 0x98: // READONLY_BUFFER
        throw new NpyFormatError(
          'The pickle keeps its arrays out of band (pickle protocol 5 buffers), so they are not in the file.',
        )
      default:
        throw new NpyFormatError(
          `The pickle uses opcode 0x${opcode.toString(16).padStart(2, '0')}, which is not read: only pickles np.save writes (protocols 2 to 5) are.`,
        )
    }
  }
}

function reduce(callable: StackValue, args: readonly PickleValue[]): StackValue {
  if (!(callable instanceof PickleGlobal)) {
    return new PickleOpaque('a called object')
  }

  const { module, name } = callable

  // _reconstruct(ndarray, (0,), b'b'): an empty array that BUILD fills.
  if (MULTIARRAY_MODULES.has(module) && name === '_reconstruct') {
    return new PickleArray()
  }

  // dtype('u2', False, True): its byte order comes with BUILD.
  if (module === 'numpy' && name === 'dtype' && typeof args[0] === 'string') {
    return new PickleDtype(args[0])
  }

  // _frombuffer(buffer, dtype, shape, order), at protocol 5.
  if (NUMERIC_MODULES.has(module) && name === '_frombuffer') {
    const [buffer, dtype, shape, order] = args
    const array = new PickleArray()
    array.data = buffer instanceof PickleBytes ? buffer : null
    array.dtype = dtype instanceof PickleDtype ? dtype : null
    array.shape = numbers(shape)
    array.fortranOrder = order === 'F'
    return array
  }

  // _codecs.encode(text, 'latin1'): bytes at protocol 2, one character a byte.
  if (module === '_codecs' && name === 'encode' && typeof args[0] === 'string') {
    const text = args[0]
    const bytes = new Uint8Array(text.length)
    for (let index = 0; index < text.length; index += 1) {
      bytes[index] = text.charCodeAt(index)
    }
    return new PickleBytes(bytes.byteLength, undefined, bytes)
  }

  return new PickleOpaque(globalName(callable))
}

function build(target: StackValue, state: PickleValue) {
  if (!Array.isArray(state)) {
    return
  }

  // A dtype's state: (version, byte order, ...).
  if (target instanceof PickleDtype) {
    const order = state[1]
    if (typeof order === 'string' && !/^[<>|=]/.test(target.descr)) {
      target.descr = `${order}${target.descr}`
    }
    return
  }

  // An array's state: (version, shape, dtype, is_fortran, data).
  if (target instanceof PickleArray) {
    const [, shape, dtype, fortranOrder, bytes] = state
    target.shape = numbers(shape)
    target.dtype = dtype instanceof PickleDtype ? dtype : null
    target.fortranOrder = fortranOrder === true
    target.data =
      bytes instanceof PickleBytes ? bytes : Array.isArray(bytes) ? bytes : null
  }
}

function numbers(value: PickleValue | undefined): readonly number[] {
  return Array.isArray(value)
    ? value.map((item: PickleValue) => (typeof item === 'number' ? item : Number(item)))
    : []
}

function dictKey(value: StackValue): PickleValue {
  // Python 2's str keys are bytes; read as latin-1 text, they match.
  if (value instanceof PickleBytes && value.bytes !== undefined) {
    return new TextDecoder('latin1').decode(value.bytes)
  }

  return value instanceof PickleGlobal ? new PickleOpaque(globalName(value)) : value
}

function listOf(value: StackValue): PickleValue[] {
  if (!Array.isArray(value)) throw corrupt('appends to something that is not a list')
  return value as PickleValue[]
}

function dictOf(value: StackValue): Map<PickleValue, PickleValue> {
  if (!(value instanceof Map)) throw corrupt('sets an item of something not a dict')
  return value
}

function memoValue(memo: ReadonlyMap<number, StackValue>, index: number): StackValue {
  const value = memo.get(index)
  if (value === undefined) throw corrupt(`reads memo ${index.toString()}, never set`)
  return value
}

function globalName(value: PickleGlobal): string {
  return `${value.module}.${value.name}`
}

function globalNameOf(value: StackValue): string {
  return value instanceof PickleGlobal ? globalName(value) : 'an object'
}

// A little-endian two's complement integer.
function longValue(bytes: Uint8Array): number | bigint {
  let value = 0n

  for (let index = bytes.byteLength - 1; index >= 0; index -= 1) {
    value = (value << 8n) | BigInt(bytes[index] ?? 0)
  }

  if (bytes.byteLength > 0 && ((bytes[bytes.byteLength - 1] ?? 0) & 0x80) !== 0) {
    value -= 1n << BigInt(bytes.byteLength * 8)
  }

  return value >= BigInt(Number.MIN_SAFE_INTEGER) &&
    value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value
}

function corrupt(what: string): NpyFormatError {
  return new NpyFormatError(`The pickle cannot be read: it ${what}.`)
}

function tooLarge(): NpyFormatError {
  return new NpyFormatError(
    `The pickle holds more than ${(MAX_INLINE_TOTAL_BYTES / 1024 / 1024).toString()} MiB of strings and small values beside its arrays.`,
  )
}

// Reads the pickle forward, a window at a time; skipped runs are not read.
class BufferedReader {
  position: number
  private buffer: Uint8Array = new Uint8Array(0)
  private bufferStart = 0

  constructor(
    private readonly source: NpyByteSource,
    start: number,
    private readonly signal: AbortSignal | undefined,
  ) {
    this.position = start
  }

  skip(length: number) {
    this.position += length
  }

  async bytes(length: number): Promise<Uint8Array> {
    const start = this.position
    const end = start + length

    if (end > this.source.byteLength) {
      throw new NpyFormatError(
        'The pickle ends before its STOP opcode: the file is cut short.',
      )
    }

    if (start < this.bufferStart || end > this.bufferStart + this.buffer.byteLength) {
      // Bytes the source holds already are read up to their end, not past it
      // into a request.
      const known = this.source.knownBytes ?? 0
      const readEnd = Math.min(
        this.source.byteLength,
        Math.max(end, start < known ? known : start + READ_AHEAD_BYTES),
      )
      this.buffer = await this.source.read(start, readEnd, this.signal)
      this.bufferStart = start
    }

    this.position = end
    return this.buffer.subarray(start - this.bufferStart, end - this.bufferStart)
  }

  async uint8(): Promise<number> {
    return (await this.bytes(1))[0] ?? 0
  }

  async uint16(): Promise<number> {
    return this.view(await this.bytes(2)).getUint16(0, true)
  }

  async int32(): Promise<number> {
    return this.view(await this.bytes(4)).getInt32(0, true)
  }

  async uint32(): Promise<number> {
    return this.view(await this.bytes(4)).getUint32(0, true)
  }

  async uint64(): Promise<number> {
    const value = this.view(await this.bytes(8)).getBigUint64(0, true)
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw corrupt('gives a length too large')
    return Number(value)
  }

  async float64BigEndian(): Promise<number> {
    return this.view(await this.bytes(8)).getFloat64(0, false)
  }

  // Text up to a newline, for the text opcodes GLOBAL, PUT and GET.
  async line(): Promise<string> {
    let text = ''

    for (;;) {
      const byte = await this.uint8()
      if (byte === 0x0a) return text
      text += String.fromCharCode(byte)
      if (text.length > 4096) throw corrupt('has a line longer than 4,096 characters')
    }
  }

  private view(bytes: Uint8Array): DataView {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
}
