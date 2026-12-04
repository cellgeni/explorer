// What `#c=`, `#t=`, `#z=` and `#p=` in an image file's URL select (ND2,
// CZI): a channel, time point, z plane and position, each counted from 0.

export interface PlaneSelection {
  // The URL without its hash.
  readonly sourceUrl: string
  readonly channel?: number
  readonly t?: number
  readonly z?: number
  readonly p?: number
}

export function parsePlaneSelection(url: string): PlaneSelection {
  const parsed = new URL(url)
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''))
  const index = (name: string): number | undefined => {
    const value = params.get(name)
    const number = value === null || value.trim() === '' ? Number.NaN : Number(value)

    return Number.isInteger(number) && number >= 0 ? number : undefined
  }
  const channel = index('c')
  const t = index('t')
  const z = index('z')
  const p = index('p')

  parsed.hash = ''

  return {
    sourceUrl: parsed.toString(),
    ...(channel === undefined ? {} : { channel }),
    ...(t === undefined ? {} : { t }),
    ...(z === undefined ? {} : { z }),
    ...(p === undefined ? {} : { p }),
  }
}

export function withHashParameters(
  url: string,
  values: Readonly<Record<string, number>>,
): string {
  const parsed = new URL(url)
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''))

  for (const [name, value] of Object.entries(values)) {
    params.set(name, value.toString())
  }

  parsed.hash = params.toString()
  return parsed.toString()
}

// The plane a z-stack opens on, as the morphology image picks it.
export function middlePlane(sizeZ: number): number {
  return Math.max(0, Math.floor((sizeZ - 1) / 2))
}

export function clampIndex(index: number, size: number): number {
  return Math.min(Math.max(0, Math.round(index)), Math.max(0, size - 1))
}
