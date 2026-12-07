// CIE76 colour difference: the distance between two sRGB colours ("#rrggbb")
// in CIELAB.
export function cie76(first: string, second: string): number {
  const [l1, a1, b1] = cielab(first)
  const [l2, a2, b2] = cielab(second)
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2)
}

function cielab(hex: string): readonly [number, number, number] {
  const linear = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = [linear(1), linear(3), linear(5)]
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const fx = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047)
  const fy = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
  const fz = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}
