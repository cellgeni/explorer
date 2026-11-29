// QuPath classifications as its GeoJSON writes them, read by the shapes
// import (geometricAnnotationModel.ts) and by imported segmentations.

// A class: its name's parts ("Tumor: Positive" is a derived class, ['Tumor',
// 'Positive']) and its colour, when the file gives one.
export interface QuPathClass {
  readonly names: readonly string[]
  readonly color: string | null
}

// QuPath writes a class as { name, color } or, derived, { names, color };
// 0.2 wrote { name, colorRGB }; a bare string names it too.
export function parseQuPathClassification(value: unknown): QuPathClass | undefined {
  if (typeof value === 'string') {
    const names = splitClassName(value)
    return names.length === 0 ? undefined : { names, color: null }
  }

  if (typeof value !== 'object' || value === null) {
    return undefined
  }

  const record = value as Readonly<Record<string, unknown>>
  const names =
    typeof record.name === 'string'
      ? splitClassName(record.name)
      : Array.isArray(record.names)
        ? record.names.flatMap((name) =>
            typeof name === 'string' && name.trim().length > 0 ? [name.trim()] : [],
          )
        : []

  if (names.length === 0) {
    return undefined
  }

  return { names, color: quPathColor(record.color) ?? quPathColor(record.colorRGB) }
}

export function quPathClassName(classification: QuPathClass): string {
  return classification.names.join(': ')
}

// A colour as QuPath writes one: [r, g, b], [r, g, b, a], or a packed
// (A)RGB integer, alone or in a one-element array.
export function quPathColor(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return rgbToHex((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff)
  }

  if (!Array.isArray(value)) {
    return null
  }

  if (value.length === 1) {
    return quPathColor(value[0])
  }

  const [r, g, b] = value as readonly unknown[]

  return (value.length === 3 || value.length === 4) &&
    isColorByte(r) &&
    isColorByte(g) &&
    isColorByte(b)
    ? rgbToHex(r, g, b)
    : null
}

// QuPath's PathClassTools.splitNames: parts between colons.
function splitClassName(name: string): readonly string[] {
  return name
    .split(':')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

function isColorByte(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255
  )
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}
