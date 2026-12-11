import { describe, expect, it } from 'vitest'
import { packArrays, unpackArrays } from './packedArrays'

describe('packArrays', () => {
  it('keeps the description and each array, of each kind and length', () => {
    const arrays = [
      Uint32Array.of(1, 2, 3),
      Float32Array.of(0.5, Number.NaN),
      Uint8Array.of(255),
      new Uint32Array(0),
    ]
    const bytes = packArrays({ format: 1, tiles: ['3,2'] }, arrays)
    const unpacked = unpackArrays(bytes.buffer as ArrayBuffer)

    expect(unpacked?.meta).toEqual({ format: 1, tiles: ['3,2'] })
    expect(unpacked?.arrays).toHaveLength(4)
    expect(unpacked?.arrays[0]).toEqual(Uint32Array.of(1, 2, 3))
    expect(unpacked?.arrays[1]).toBeInstanceOf(Float32Array)
    expect(Array.from(unpacked?.arrays[1] ?? [])).toEqual([0.5, Number.NaN])
    expect(unpacked?.arrays[2]).toEqual(Uint8Array.of(255))
    expect(unpacked?.arrays[3]).toEqual(new Uint32Array(0))
  })

  it('packs a view of part of a buffer as its own values', () => {
    const whole = Float32Array.of(9, 1, 2, 9)
    const bytes = packArrays(null, [whole.subarray(1, 3)])

    expect(unpackArrays(bytes.buffer as ArrayBuffer)?.arrays[0]).toEqual(
      Float32Array.of(1, 2),
    )
  })

  it('reads nothing from bytes cut short or of another format', () => {
    const bytes = packArrays({ a: 1 }, [Uint32Array.of(1, 2, 3, 4)])

    expect(unpackArrays(bytes.slice(0, bytes.length - 8).buffer)).toBeNull()
    expect(unpackArrays(new ArrayBuffer(2))).toBeNull()
    expect(unpackArrays(Uint8Array.of(200, 0, 0, 0, 1, 2).buffer)).toBeNull()
    expect(
      unpackArrays(packArrays(null, []).buffer.slice(0) as ArrayBuffer)?.arrays,
    ).toEqual([])
  })
})
