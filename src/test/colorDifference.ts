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

export type ColourVision = 'normal' | 'protanopia' | 'deuteranopia'

// Machado, Oliveira and Fernandes (2009), severity 1, on linear sRGB.
const VISION_MATRICES: Record<Exclude<ColourVision, 'normal'>, readonly number[]> = {
  protanopia: [
    0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116,
    1.051998,
  ],
  deuteranopia: [
    0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294,
    0.968881,
  ],
}

// CIEDE2000 colour difference between two sRGB colours ("#rrggbb"), as seen
// with the colour vision given (a11y-ui review ISS-105).
export function ciede2000(
  first: string,
  second: string,
  vision: ColourVision = 'normal',
): number {
  const [l1, a1, b1] = labFromLinear(seen(first, vision))
  const [l2, a2, b2] = labFromLinear(seen(second, vision))
  const rad = Math.PI / 180
  const cBar = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2
  const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)))
  const a1p = (1 + g) * a1
  const a2p = (1 + g) * a2
  const c1p = Math.hypot(a1p, b1)
  const c2p = Math.hypot(a2p, b2)
  const h1p = (Math.atan2(b1, a1p) / rad + 360) % 360
  const h2p = (Math.atan2(b2, a2p) / rad + 360) % 360
  let dhp = 0
  if (c1p * c2p !== 0) {
    dhp = h2p - h1p
    if (dhp > 180) dhp -= 360
    else if (dhp < -180) dhp += 360
  }
  const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin((dhp * rad) / 2)
  const lBar = (l1 + l2) / 2
  const cBarp = (c1p + c2p) / 2
  let hBarp = h1p + h2p
  if (c1p * c2p !== 0) {
    if (Math.abs(h1p - h2p) > 180) hBarp += h1p + h2p < 360 ? 360 : -360
    hBarp /= 2
  }
  const t =
    1 -
    0.17 * Math.cos((hBarp - 30) * rad) +
    0.24 * Math.cos(2 * hBarp * rad) +
    0.32 * Math.cos((3 * hBarp + 6) * rad) -
    0.2 * Math.cos((4 * hBarp - 63) * rad)
  const dTheta = 30 * Math.exp(-(((hBarp - 275) / 25) ** 2))
  const rc = 2 * Math.sqrt(cBarp ** 7 / (cBarp ** 7 + 25 ** 7))
  const sl = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2)
  const sc = 1 + 0.045 * cBarp
  const sh = 1 + 0.015 * cBarp * t
  const rt = -Math.sin(2 * dTheta * rad) * rc
  const dL = (l2 - l1) / sl
  const dC = (c2p - c1p) / sc
  const dH = dHp / sh
  return Math.sqrt(dL ** 2 + dC ** 2 + dH ** 2 + rt * dC * dH)
}

function seen(hex: string, vision: ColourVision): readonly [number, number, number] {
  const linear = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const rgb = [linear(1), linear(3), linear(5)] as const
  if (vision === 'normal') return rgb
  const m = VISION_MATRICES[vision]
  const row = (start: number) =>
    Math.min(
      1,
      Math.max(
        0,
        (m[start] ?? 0) * rgb[0] +
          (m[start + 1] ?? 0) * rgb[1] +
          (m[start + 2] ?? 0) * rgb[2],
      ),
    )
  return [row(0), row(3), row(6)]
}

function labFromLinear([r, g, b]: readonly [number, number, number]): readonly [
  number,
  number,
  number,
] {
  const f = (t: number) =>
    t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116
  const fx = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047)
  const fy = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b)
  const fz = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883)
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}
