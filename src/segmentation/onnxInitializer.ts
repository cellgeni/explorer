// An ONNX model's initializers (its weights) found in the model's protobuf
// bytes without decoding the rest: ModelProto field 7 is the graph,
// GraphProto field 5 each initializer, a TensorProto's fields 1, 2, 8 and 9
// its dims, data type, name and raw bytes. See onnx/onnx.proto.

export const ONNX_FLOAT16 = 10

export interface OnnxInitializer {
  readonly name: string
  // TensorProto.DataType: 1 float, 10 float16, …
  readonly dataType: number
  readonly dims: readonly number[]
  // Where its raw_data lies in the model's bytes; null when the values are
  // in a typed field or an external file instead.
  readonly rawOffset: number | null
  readonly rawLength: number
}

const MODEL_GRAPH = 7
const GRAPH_INITIALIZER = 5
const TENSOR_DIMS = 1
const TENSOR_DATA_TYPE = 2
const TENSOR_NAME = 8
const TENSOR_RAW_DATA = 9

const VARINT = 0
const FIXED64 = 1
const LENGTH_DELIMITED = 2
const FIXED32 = 5

interface Field {
  readonly number: number
  readonly wireType: number
  // A varint's value, or a length-delimited field's start and end.
  readonly value: number
  readonly start: number
  readonly end: number
}

function readVarint(bytes: Uint8Array, position: number): [number, number] {
  let value = 0
  let scale = 1
  let at = position

  for (;;) {
    if (at >= bytes.length) throw new Error('The ONNX model is cut short.')
    const byte = bytes[at] ?? 0
    at += 1
    value += (byte & 0x7f) * scale
    if (byte < 0x80) return [value, at]
    scale *= 128
    if (scale > 2 ** 63) throw new Error('The ONNX model has a varint over 64 bits.')
  }
}

// The fields of one message between start and end.
function* fields(bytes: Uint8Array, start: number, end: number): Generator<Field> {
  let at = start

  while (at < end) {
    const [key, afterKey] = readVarint(bytes, at)
    const number = Math.floor(key / 8)
    const wireType = key % 8

    switch (wireType) {
      case VARINT: {
        const [value, next] = readVarint(bytes, afterKey)
        yield { number, wireType, value, start: afterKey, end: next }
        at = next
        break
      }
      case FIXED64:
        yield { number, wireType, value: 0, start: afterKey, end: afterKey + 8 }
        at = afterKey + 8
        break
      case LENGTH_DELIMITED: {
        const [length, valueStart] = readVarint(bytes, afterKey)
        const valueEnd = valueStart + length
        if (valueEnd > end) throw new Error('The ONNX model is cut short.')
        yield { number, wireType, value: length, start: valueStart, end: valueEnd }
        at = valueEnd
        break
      }
      case FIXED32:
        yield { number, wireType, value: 0, start: afterKey, end: afterKey + 4 }
        at = afterKey + 4
        break
      default:
        throw new Error(`The ONNX model has a field of wire type ${wireType.toString()}.`)
    }
  }
}

function readTensor(bytes: Uint8Array, start: number, end: number): OnnxInitializer {
  let name = ''
  let dataType = 0
  const dims: number[] = []
  let rawOffset: number | null = null
  let rawLength = 0

  for (const field of fields(bytes, start, end)) {
    if (field.number === TENSOR_NAME && field.wireType === LENGTH_DELIMITED) {
      name = new TextDecoder().decode(bytes.subarray(field.start, field.end))
    } else if (field.number === TENSOR_DATA_TYPE && field.wireType === VARINT) {
      dataType = field.value
    } else if (field.number === TENSOR_DIMS && field.wireType === VARINT) {
      dims.push(field.value)
    } else if (field.number === TENSOR_DIMS && field.wireType === LENGTH_DELIMITED) {
      // Packed.
      let at = field.start
      while (at < field.end) {
        const [dim, next] = readVarint(bytes, at)
        dims.push(dim)
        at = next
      }
    } else if (field.number === TENSOR_RAW_DATA && field.wireType === LENGTH_DELIMITED) {
      rawOffset = field.start
      rawLength = field.value
    }
  }

  return { name, dataType, dims, rawOffset, rawLength }
}

// The initializer called `name`, or null when the graph has none by that name.
export function findOnnxInitializer(
  model: Uint8Array,
  name: string,
): OnnxInitializer | null {
  for (const graph of fields(model, 0, model.length)) {
    if (graph.number !== MODEL_GRAPH || graph.wireType !== LENGTH_DELIMITED) continue

    for (const field of fields(model, graph.start, graph.end)) {
      if (field.number !== GRAPH_INITIALIZER || field.wireType !== LENGTH_DELIMITED) {
        continue
      }

      const tensor = readTensor(model, field.start, field.end)
      if (tensor.name === name) return tensor
    }
  }

  return null
}

// Multiplies a float16 initializer's values by `factor` in place, after
// checking its shape.
export function scaleFloat16Initializer(
  model: Uint8Array,
  name: string,
  dims: readonly number[],
  factor: number,
): void {
  const tensor = findOnnxInitializer(model, name)

  if (tensor === null) {
    throw new Error(`The model has no ${name}.`)
  }

  const count = dims.reduce((product, dim) => product * dim, 1)

  if (
    tensor.dataType !== ONNX_FLOAT16 ||
    tensor.rawOffset === null ||
    tensor.rawLength !== count * 2 ||
    tensor.dims.length !== dims.length ||
    tensor.dims.some((dim, index) => dim !== dims[index])
  ) {
    throw new Error(
      `The model's ${name} is not a float16 array of shape ${dims.join(' × ')}.`,
    )
  }

  // raw_data need not start on an even byte; scale a copy.
  const raw = model.subarray(tensor.rawOffset, tensor.rawOffset + tensor.rawLength)
  const values = new Float16Array(raw.slice().buffer)

  for (let index = 0; index < values.length; index += 1) {
    values[index] = (values[index] ?? 0) * factor
  }

  raw.set(new Uint8Array(values.buffer))
}
