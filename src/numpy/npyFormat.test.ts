import { describe, expect, it } from 'vitest'
import { npyUint32Bytes, parseNpyHeader } from './npyFormat'

describe('npyUint32Bytes', () => {
  it('writes a version 1 file that reads back, its data on a 64-byte boundary', () => {
    const values = Uint32Array.from([0, 1, 2, 70000, 5, 6])
    const bytes = npyUint32Bytes(values, 2, 3)
    const header = parseNpyHeader(bytes)

    expect(header).toMatchObject({
      version: 1,
      descr: '<u4',
      fortranOrder: false,
      shape: [2, 3],
    })
    expect(header.dataOffset % 64).toBe(0)
    expect([...new Uint32Array(bytes.slice(header.dataOffset).buffer)]).toEqual([
      ...values,
    ])
  })

  it('refuses values that do not fill the shape', () => {
    expect(() => npyUint32Bytes(new Uint32Array(5), 2, 3)).toThrow(
      'Expected 6 values, got 5.',
    )
  })
})
