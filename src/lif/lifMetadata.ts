// What the viewer reads from a LIF file's XML. The root
// (`LMSDataContainerHeader`, with the container's `Version`) holds one
// `Element`, the project; an element has a `Memory` (its memory block's id
// and size), may have `Data/Image`, and has its sub-elements under
// `Children`. Memory blocks are stored in that tree's order. Elements nested
// elsewhere, such as the ROI sets inside an image's hardware settings, have
// no memory block in the file. An image's `ImageDescription` lists its
// channels and dimensions with the byte step (`BytesInc`) between neighbours
// along each, so the layout of its block follows from them.

export interface LifDimension {
  // 1 X, 2 Y, 3 Z, 4 T, 5 emission wavelength, 6 rotation, 7 XT slices,
  // 8 T slices, 9 excitation wavelength, 10 tile (mosaic), 11 loop.
  readonly dimId: number
  readonly size: number
  readonly origin: number
  // From the first element's centre to the last's, in `unit`.
  readonly length: number
  readonly unit: string
  readonly bytesInc: number
  readonly bitInc: number
}

export interface LifChannelDescription {
  // 0 unsigned integers, 1 floating point.
  readonly dataType: number
  // 0 grey, 1 red, 2 green, 3 blue (a colour camera's samples).
  readonly channelTag: number
  // Significant bits.
  readonly resolution: number
  readonly lutName: string
  readonly bytesInc: number
  readonly bitInc: number
  // The `DyeName` channel property, where the file gives one.
  readonly dyeName?: string
}

export interface LifImageDescription {
  // Among the file's images, in the tree's order.
  readonly index: number
  readonly name: string
  // The element names from below the project down to the image, joined by
  // slashes.
  readonly path: string
  readonly memoryBlockId: string
  readonly memorySize: number
  readonly dimensions: readonly LifDimension[]
  readonly channels: readonly LifChannelDescription[]
  // The confocal settings' dye names (`MultiBand` `DyeName`s that are not
  // empty), which name the channels when there are as many.
  readonly settingDyeNames: readonly string[]
  // A tile scan's `TileScanInfo` attachment, when the image has one.
  readonly tileScan?: LifTileScan
}

// Where a tile scan's tiles were taken: one `Tile` a tile, in the order of
// the tile dimension, at its stage position (`PosX`, `PosY`, in metres) and
// place in the scan's grid (`FieldX`, `FieldY`). `FlipX` and `FlipY` say the
// stage axis runs against the image's, and `SwapXY` that stage X is image Y.
export interface LifTileScan {
  readonly flipX: boolean
  readonly flipY: boolean
  readonly swapXY: boolean
  readonly tiles: readonly LifTile[]
}

export interface LifTile {
  readonly fieldX: number
  readonly fieldY: number
  readonly posX: number
  readonly posY: number
}

export interface LifMemoryBlockEntry {
  readonly id: string
  readonly size: number
}

export interface LifDocument {
  readonly version: number
  // Every element's memory block, in the order they are stored.
  readonly memoryBlocks: readonly LifMemoryBlockEntry[]
  readonly images: readonly LifImageDescription[]
}

export class LifMetadataError extends Error {
  override readonly name = 'LifMetadataError'
}

export function parseLifXml(text: string): LifDocument {
  const document = new DOMParser().parseFromString(
    text.replace(/^\uFEFF/, ''),
    'application/xml',
  )
  const root = document.documentElement

  if (
    root.nodeName === 'parsererror' ||
    root.getElementsByTagName('parsererror').length > 0
  ) {
    throw new LifMetadataError('The LIF file’s XML is not well-formed.')
  }

  if (root.nodeName !== 'LMSDataContainerHeader') {
    throw new LifMetadataError(
      `The LIF file’s XML starts with <${root.nodeName}>, not <LMSDataContainerHeader>; the viewer reads LIF files written by LAS X and LAS AF.`,
    )
  }

  const version = Number(root.getAttribute('Version'))

  if (!Number.isInteger(version) || version < 1) {
    throw new LifMetadataError('The LIF file’s XML does not give its version.')
  }

  const memoryBlocks: LifMemoryBlockEntry[] = []
  const images: LifImageDescription[] = []
  // `names` are the element names above this one, below the project; the
  // project's own name is the file's, so it has none.
  const visit = (element: Element, names: readonly string[] | undefined) => {
    const name = element.getAttribute('Name') ?? ''
    const memory = child(element, 'Memory')
    const id = memory?.getAttribute('MemoryBlockID') ?? undefined
    const declaredSize = Number(memory?.getAttribute('Size') ?? '0')
    const size = Number.isSafeInteger(declaredSize) && declaredSize > 0 ? declaredSize : 0

    if (id !== undefined) {
      memoryBlocks.push({ id, size })
    }

    const image = child(child(element, 'Data'), 'Image')

    if (image !== undefined && id !== undefined) {
      images.push(
        imageDescription(image, {
          index: images.length,
          name,
          path: [...(names ?? []), name].join('/'),
          memoryBlockId: id,
          memorySize: size,
        }),
      )
    }

    for (const sub of children(child(element, 'Children'), 'Element')) {
      visit(sub, names === undefined ? [] : [...names, name])
    }
  }

  for (const project of children(root, 'Element')) {
    visit(project, undefined)
  }

  return { version, memoryBlocks, images }
}

function imageDescription(
  image: Element,
  identity: Pick<
    LifImageDescription,
    'index' | 'name' | 'path' | 'memoryBlockId' | 'memorySize'
  >,
): LifImageDescription {
  const description = child(image, 'ImageDescription')
  const dimensions = children(
    child(description, 'Dimensions'),
    'DimensionDescription',
  ).map((element): LifDimension => ({
    dimId: integerAttribute(element, 'DimID'),
    size: integerAttribute(element, 'NumberOfElements'),
    origin: numberAttribute(element, 'Origin'),
    length: numberAttribute(element, 'Length'),
    unit: element.getAttribute('Unit')?.trim() ?? '',
    bytesInc: integerAttribute(element, 'BytesInc'),
    bitInc: integerAttribute(element, 'BitInc'),
  }))
  const channels = children(child(description, 'Channels'), 'ChannelDescription').map(
    (element): LifChannelDescription => {
      const dyeName = channelProperty(element, 'DyeName')

      return {
        dataType: integerAttribute(element, 'DataType'),
        channelTag: integerAttribute(element, 'ChannelTag'),
        resolution: integerAttribute(element, 'Resolution'),
        lutName: element.getAttribute('LUTName')?.trim() ?? '',
        bytesInc: integerAttribute(element, 'BytesInc'),
        bitInc: integerAttribute(element, 'BitInc'),
        ...(dyeName === undefined ? {} : { dyeName }),
      }
    },
  )

  const tileScan = tileScanInfo(image)

  return {
    ...identity,
    dimensions,
    channels,
    settingDyeNames: settingDyeNames(image),
    ...(tileScan === undefined ? {} : { tileScan }),
  }
}

function tileScanInfo(image: Element): LifTileScan | undefined {
  const info = children(image, 'Attachment').find(
    (attachment) => attachment.getAttribute('Name') === 'TileScanInfo',
  )

  if (info === undefined) {
    return undefined
  }

  const flag = (name: string) => info.getAttribute(name)?.trim() === '1'

  return {
    flipX: flag('FlipX'),
    flipY: flag('FlipY'),
    swapXY: flag('SwapXY'),
    tiles: children(info, 'Tile').map((tile): LifTile => ({
      fieldX: numberAttribute(tile, 'FieldX'),
      fieldY: numberAttribute(tile, 'FieldY'),
      posX: numberAttribute(tile, 'PosX'),
      posY: numberAttribute(tile, 'PosY'),
    })),
  }
}

// A `ChannelProperty` whose `Key` is `key`: its `Value`, when not empty.
function channelProperty(channel: Element, key: string): string | undefined {
  for (const property of children(channel, 'ChannelProperty')) {
    if (child(property, 'Key')?.textContent?.trim() === key) {
      const value = child(property, 'Value')?.textContent?.trim()
      return value === undefined || value === '' ? undefined : value
    }
  }

  return undefined
}

function settingDyeNames(image: Element): readonly string[] {
  const hardware = children(image, 'Attachment').find(
    (attachment) => attachment.getAttribute('Name') === 'HardwareSetting',
  )
  const setting = child(hardware, 'ATLConfocalSettingDefinition')

  if (setting === undefined) {
    return []
  }

  return Array.from(setting.getElementsByTagName('MultiBand')).flatMap((band) => {
    const dye = band.getAttribute('DyeName')?.trim()
    return dye === undefined || dye === '' ? [] : [dye]
  })
}

function integerAttribute(element: Element, name: string): number {
  const value = Number(element.getAttribute(name)?.trim() || '0')

  if (!Number.isSafeInteger(value)) {
    throw new LifMetadataError(
      `The LIF file’s XML gives <${element.nodeName}> a ${name} of ${element.getAttribute(name) ?? ''}, not a whole number.`,
    )
  }

  return value
}

function numberAttribute(element: Element, name: string): number {
  const value = Number(element.getAttribute(name)?.trim() || '0')
  return Number.isFinite(value) ? value : 0
}

function child(element: Element | undefined, name: string): Element | undefined {
  if (element === undefined) {
    return undefined
  }

  for (
    let node = element.firstElementChild;
    node !== null;
    node = node.nextElementSibling
  ) {
    if (node.nodeName === name) {
      return node
    }
  }

  return undefined
}

function children(element: Element | undefined, name: string): Element[] {
  const found: Element[] = []

  for (
    let node = element?.firstElementChild ?? null;
    node !== null;
    node = node.nextElementSibling
  ) {
    if (node.nodeName === name) {
      found.push(node)
    }
  }

  return found
}
