// What the viewer reads from a CZI's metadata XML (the ImageDocument in the
// metadata segment): the pixel size and z step (Scaling), the channels'
// names, dyes, colours and display windows (Information and DisplaySetting),
// the significant bits, and the scenes' names. Everything is optional: a
// file without metadata still opens, with defaults.

export interface CziChannelMetadata {
  readonly name?: string
  // The fluorophore, where the file names one.
  readonly dye?: string
  readonly color?: readonly [number, number, number]
  // The display window as fractions of the pixel type's range (libCZI's
  // black and white points): 0.5 of a 16-bit channel is 32767.5.
  readonly low?: number
  readonly high?: number
}

export interface CziMetadata {
  readonly micrometersPerPixel?: number
  readonly micrometersPerPixelY?: number
  readonly micrometersPerPlane?: number
  readonly significantBits?: number
  // By C index.
  readonly channels: readonly CziChannelMetadata[]
  // By S index.
  readonly sceneNames: ReadonlyMap<number, string>
}

export class CziMetadataError extends Error {
  override readonly name = 'CziMetadataError'
}

export const EMPTY_CZI_METADATA: CziMetadata = { channels: [], sceneNames: new Map() }

// The metadata segment's XML bytes: UTF-8, maybe NUL-padded.
export function decodeCziMetadataText(bytes: Uint8Array): string {
  let end = bytes.byteLength

  while (end > 0 && bytes[end - 1] === 0) {
    end -= 1
  }

  return new TextDecoder('utf-8').decode(bytes.subarray(0, end))
}

export function parseCziMetadataXml(text: string): CziMetadata {
  const document = new DOMParser().parseFromString(
    text.replace(/^\uFEFF?<\?xml[^>]*\?>/, ''),
    'application/xml',
  )
  const root = document.documentElement

  if (
    root.nodeName === 'parsererror' ||
    root.getElementsByTagName('parsererror').length > 0
  ) {
    throw new CziMetadataError('The CZI metadata XML is not well-formed.')
  }

  const metadata = path(root, 'Metadata')

  if (metadata === undefined) {
    throw new CziMetadataError(
      `The CZI metadata XML has no <Metadata> under <${root.nodeName}>.`,
    )
  }

  const image = path(metadata, 'Information', 'Image')
  const distances = new Map(
    children(path(metadata, 'Scaling', 'Items'), 'Distance').flatMap((element) => {
      const id = element.getAttribute('Id')
      const meters = number(path(element, 'Value'))

      // Distances are in metres.
      return id === null || meters === undefined || !(meters > 0)
        ? []
        : [[id, meters * 1e6] as const]
    }),
  )
  const significantBits = integer(path(image, 'ComponentBitCount'))
  const information = children(path(image, 'Dimensions', 'Channels'), 'Channel')
  const display = children(path(metadata, 'DisplaySetting', 'Channels'), 'Channel')
  const channelCount = Math.max(information.length, display.length)
  const x = distances.get('X')
  const y = distances.get('Y')
  const z = distances.get('Z')

  return {
    ...(x === undefined ? {} : { micrometersPerPixel: x }),
    ...(y === undefined ? {} : { micrometersPerPixelY: y }),
    ...(z === undefined ? {} : { micrometersPerPlane: z }),
    ...(significantBits !== undefined && significantBits > 0 ? { significantBits } : {}),
    channels: Array.from({ length: channelCount }, (_value, index) =>
      channelMetadata(information[index], display[index]),
    ),
    sceneNames: new Map(
      children(path(image, 'Dimensions', 'S', 'Scenes'), 'Scene').flatMap((element) => {
        const index = Number(element.getAttribute('Index'))
        const name = element.getAttribute('Name')?.trim()

        return Number.isInteger(index) && index >= 0 && name !== undefined && name !== ''
          ? [[index, name] as const]
          : []
      }),
    ),
  }
}

// A channel's Information entry and DisplaySetting entry, which libCZI pairs
// by order.
function channelMetadata(
  information: Element | undefined,
  display: Element | undefined,
): CziChannelMetadata {
  const name =
    nonEmpty(information?.getAttribute('Name')) ?? nonEmpty(display?.getAttribute('Name'))
  const dye =
    nonEmpty(text(path(information, 'Fluor'))) ?? nonEmpty(text(path(display, 'DyeName')))
  const color =
    display !== undefined &&
    text(path(display, 'ColorMode'))?.trim().toLowerCase() === 'none'
      ? ([255, 255, 255] as const)
      : (parseCziColor(text(path(display, 'Color'))) ??
        parseCziColor(text(path(information, 'Color'))))
  const low = number(path(display, 'Low'))
  const high = number(path(display, 'High'))

  return {
    ...(name === undefined ? {} : { name }),
    ...(dye === undefined ? {} : { dye }),
    ...(color === undefined ? {} : { color }),
    ...(low === undefined ? {} : { low }),
    ...(high === undefined ? {} : { high }),
  }
}

// ZEN writes `#AARRGGBB`; older files `#RRGGBB`. Read as Bio-Formats does:
// six digits are RGB, and eight drop the first two (alpha).
export function parseCziColor(
  value: string | undefined,
): readonly [number, number, number] | undefined {
  const match = /^#?((?:[0-9a-f]{2})?)([0-9a-f]{6})$/i.exec(value?.trim() ?? '')

  if (match === null) {
    return undefined
  }

  const rgb = Number.parseInt(match[2] ?? '', 16)
  return [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff]
}

// The first child named `name` at each step, or undefined.
function path(element: Element | undefined, ...names: string[]): Element | undefined {
  let current = element

  for (const name of names) {
    current = current === undefined ? undefined : children(current, name)[0]
  }

  return current
}

function children(element: Element | undefined, name: string): Element[] {
  return element === undefined
    ? []
    : [...element.children].filter((child) => child.localName === name)
}

function text(element: Element | undefined): string | undefined {
  return element?.textContent ?? undefined
}

function nonEmpty(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

function number(element: Element | undefined): number | undefined {
  const value = nonEmpty(text(element))
  const parsed = value === undefined ? Number.NaN : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function integer(element: Element | undefined): number | undefined {
  const value = number(element)
  return value !== undefined && Number.isInteger(value) ? value : undefined
}
