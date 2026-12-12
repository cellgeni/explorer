import { describe, expect, it } from 'vitest'
import {
  findOnnxInitializer,
  ONNX_FLOAT16,
  scaleFloat16Initializer,
} from './onnxInitializer'

// Protobuf encoding, enough to write a model with a graph of initializers.
function varint(value: number): number[] {
  const out: number[] = []
  let rest = value
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80)
    rest = Math.floor(rest / 0x80)
  }
  out.push(rest)
  return out
}

function field(number: number, wireType: number, payload: number[]): number[] {
  return [...varint(number * 8 + wireType), ...payload]
}

function bytesField(number: number, payload: ArrayLike<number>): number[] {
  return field(number, 2, [...varint(payload.length), ...Array.from(payload)])
}

function tensor(
  name: string,
  dataType: number,
  dims: readonly number[],
  raw: Uint8Array | null,
  packed: boolean,
): number[] {
  const dimFields = packed
    ? bytesField(1, dims.flatMap(varint))
    : dims.flatMap((dim) => field(1, 0, varint(dim)))
  return [
    ...dimFields,
    ...field(2, 0, varint(dataType)),
    ...bytesField(8, new TextEncoder().encode(name)),
    ...(raw === null ? [] : bytesField(9, raw)),
  ]
}

function float16Bytes(values: readonly number[]): Uint8Array {
  return new Uint8Array(Float16Array.from(values).buffer)
}

function model(): Uint8Array {
  const graph = [
    // A node, which is skipped.
    ...bytesField(1, bytesField(4, new TextEncoder().encode('Conv'))),
    ...bytesField(5, tensor('other', ONNX_FLOAT16, [3], float16Bytes([1, 2, 3]), true)),
    // An odd byte before the next initializer's raw data.
    ...bytesField(
      5,
      tensor('w', ONNX_FLOAT16, [2, 2], float16Bytes([8, -4, 0.5, 1024]), false),
    ),
    ...bytesField(5, tensor('f32', 1, [1], new Uint8Array(4), true)),
  ]
  return Uint8Array.from([
    // ir_version, a producer name and a 64-bit field before the graph.
    ...field(1, 0, varint(8)),
    ...bytesField(2, new TextEncoder().encode('pytorch')),
    ...field(9, 1, [0, 0, 0, 0, 0, 0, 0, 0]),
    ...bytesField(7, graph),
  ])
}

function valuesAt(bytes: Uint8Array, offset: number, count: number): number[] {
  return [...new Float16Array(bytes.slice(offset, offset + count * 2).buffer)]
}

describe('findOnnxInitializer', () => {
  it('finds an initializer by name, with its dims and raw bytes', () => {
    const bytes = model()
    const found = findOnnxInitializer(bytes, 'w')

    expect(found).toMatchObject({
      name: 'w',
      dataType: ONNX_FLOAT16,
      dims: [2, 2],
      rawLength: 8,
    })
    expect(valuesAt(bytes, found?.rawOffset ?? 0, 4)).toEqual([8, -4, 0.5, 1024])
    expect(findOnnxInitializer(bytes, 'other')?.dims).toEqual([3])
    expect(findOnnxInitializer(bytes, 'missing')).toBeNull()
  })

  it('says when the model is cut short', () => {
    expect(() => findOnnxInitializer(model().subarray(0, 40), 'w')).toThrow('cut short')
  })
})

describe('scaleFloat16Initializer', () => {
  it('scales the named initializer in place and leaves the others', () => {
    const bytes = model()

    scaleFloat16Initializer(bytes, 'w', [2, 2], 1 / 8)

    const w = findOnnxInitializer(bytes, 'w')
    const other = findOnnxInitializer(bytes, 'other')
    expect(valuesAt(bytes, w?.rawOffset ?? 0, 4)).toEqual([1, -0.5, 0.0625, 128])
    expect(valuesAt(bytes, other?.rawOffset ?? 0, 3)).toEqual([1, 2, 3])
  })

  it('refuses a missing initializer, another shape or another type', () => {
    expect(() => {
      scaleFloat16Initializer(model(), 'missing', [2, 2], 2)
    }).toThrow('The model has no missing.')
    expect(() => {
      scaleFloat16Initializer(model(), 'w', [4], 2)
    }).toThrow('not a float16 array of shape 4')
    expect(() => {
      scaleFloat16Initializer(model(), 'f32', [1], 2)
    }).toThrow('not a float16 array')
  })
})
