// Typed arrays and a description of them in one buffer, for a store that
// keeps bytes (transcriptScanCache.ts): the description's length as a 32-bit
// little-endian number, the description as JSON, then each array's bytes,
// each starting at a multiple of 8.

export type PackedArray = Uint8Array | Uint32Array | Float32Array

type PackedKind = 'u8' | 'u32' | 'f32'

interface PackedHeader {
  readonly meta: unknown
  readonly arrays: readonly { readonly kind: PackedKind; readonly length: number }[]
}

const ALIGN = 8

function kindOf(array: PackedArray): PackedKind {
  return array instanceof Float32Array
    ? 'f32'
    : array instanceof Uint32Array
      ? 'u32'
      : 'u8'
}

function aligned(offset: number): number {
  return Math.ceil(offset / ALIGN) * ALIGN
}

export function packArrays(meta: unknown, arrays: readonly PackedArray[]): Uint8Array {
  const header: PackedHeader = {
    meta,
    arrays: arrays.map((array) => ({ kind: kindOf(array), length: array.length })),
  }
  const json = new TextEncoder().encode(JSON.stringify(header))
  let offset = aligned(4 + json.byteLength)
  const offsets = arrays.map((array) => {
    const start = offset
    offset = aligned(offset + array.byteLength)
    return start
  })
  const bytes = new Uint8Array(offset)

  new DataView(bytes.buffer).setUint32(0, json.byteLength, true)
  bytes.set(json, 4)
  arrays.forEach((array, index) => {
    bytes.set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
      offsets[index],
    )
  })

  return bytes
}

// The description and copies of the arrays; null for bytes that are not a
// packing (cut short, or another format).
export function unpackArrays(
  buffer: ArrayBuffer,
): { readonly meta: unknown; readonly arrays: PackedArray[] } | null {
  if (buffer.byteLength < 4) return null

  const jsonLength = new DataView(buffer).getUint32(0, true)
  if (4 + jsonLength > buffer.byteLength) return null

  let header: PackedHeader
  try {
    header = JSON.parse(
      new TextDecoder().decode(new Uint8Array(buffer, 4, jsonLength)),
    ) as PackedHeader
  } catch {
    return null
  }

  if (typeof header !== 'object' || header === null || !Array.isArray(header.arrays)) {
    return null
  }

  let offset = aligned(4 + jsonLength)
  const arrays: PackedArray[] = []

  for (const { kind, length } of header.arrays) {
    const Kind =
      kind === 'f32'
        ? Float32Array
        : kind === 'u32'
          ? Uint32Array
          : kind === 'u8'
            ? Uint8Array
            : null
    if (Kind === null || !Number.isSafeInteger(length) || length < 0) return null

    const byteLength = length * Kind.BYTES_PER_ELEMENT
    if (offset + byteLength > buffer.byteLength) return null

    arrays.push(new Kind(buffer.slice(offset, offset + byteLength)))
    offset = aligned(offset + byteLength)
  }

  return { meta: header.meta, arrays }
}
