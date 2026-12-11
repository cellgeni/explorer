// Writes small Leica LIF files for tests, laid out as LAS X writes them (see
// src/lif/lifFormat.ts): the XML in UTF-16LE, then one memory block per
// element of the XML's tree, in the tree's order. Each image's block holds
// the bytes given; the XML describes them with the dimensions and channels
// given.

export interface TestLifDimension {
  readonly dimId: number
  readonly size: number
  readonly bytesInc: number
  // From the first element's centre to the last's; 0 by default.
  readonly length?: number
  // `m` by default.
  readonly unit?: string
  readonly bitInc?: number
}

export interface TestLifChannel {
  readonly bytesInc: number
  // 8 by default.
  readonly resolution?: number
  readonly lutName?: string
  readonly channelTag?: number
  readonly dataType?: number
  readonly dyeName?: string
  readonly bitInc?: number
}

export interface TestLifImage {
  readonly name: string
  // The folder elements above the image, from the project down.
  readonly folders?: readonly string[]
  readonly dimensions: readonly TestLifDimension[]
  readonly channels: readonly TestLifChannel[]
  // The memory block's data.
  readonly data: Uint8Array
  // The `Size` the XML gives, when it differs from the data's.
  readonly memorySize?: number
  // `MultiBand` dye names in the image's confocal settings.
  readonly settingDyeNames?: readonly string[]
  // A `TileScanInfo` attachment: its flags and each tile's place, the
  // stage positions in metres.
  readonly tileScan?: {
    readonly flipX?: boolean
    readonly flipY?: boolean
    readonly swapXY?: boolean
    readonly tiles: readonly {
      readonly fieldX: number
      readonly fieldY: number
      readonly posX: number
      readonly posY: number
    }[]
  }
}

export interface TestLifOptions {
  readonly images: readonly TestLifImage[]
  // 2 by default.
  readonly version?: number
  // Write the memory blocks in reverse, not in the tree's order.
  readonly reverseBlocks?: boolean
  // Zero bytes after the last block, as newer writers leave.
  readonly trailingZeros?: number
}

interface TreeNode {
  readonly name: string
  readonly image?: TestLifImage
  readonly children: TreeNode[]
}

export function buildLifFile(options: TestLifOptions): Uint8Array {
  const version = options.version ?? 2
  const root: TreeNode = { name: 'project.lif', children: [] }

  for (const image of options.images) {
    let parent = root

    for (const folder of image.folders ?? []) {
      let node = parent.children.find((child) => child.name === folder && !child.image)

      if (node === undefined) {
        node = { name: folder, children: [] }
        parent.children.push(node)
      }

      parent = node
    }

    parent.children.push({ name: image.name, image, children: [] })
  }

  const blocks: { readonly id: string; readonly data: Uint8Array }[] = []
  let nextId = 100
  const element = (node: TreeNode): string => {
    const id = `MemBlock_${(nextId++).toString()}`
    const data = node.image?.data ?? new Uint8Array(0)
    const size = node.image?.memorySize ?? data.byteLength

    blocks.push({ id, data })

    const children = node.children.map(element).join('')

    return `<Element Name="${xmlEscape(node.name)}" Visibility="1"><Data>${
      node.image === undefined ? '<Experiment Path=""/>' : imageXml(node.image)
    }</Data><Memory Size="${size.toString()}" MemoryBlockID="${id}"/><Children>${children}</Children></Element>`
  }
  const xml = `<LMSDataContainerHeader Version="${version.toString()}">${element(root)}</LMSDataContainerHeader>`
  const xmlBytes = utf16(xml)
  const header = new Uint8Array(13)
  const headerView = new DataView(header.buffer)

  headerView.setUint32(0, 0x70, true)
  headerView.setUint32(4, xmlBytes.byteLength + 5, true)
  headerView.setUint8(8, 0x2a)
  headerView.setUint32(9, xml.length, true)

  const ordered = options.reverseBlocks === true ? [...blocks].reverse() : blocks
  const parts: Uint8Array[] = [header, xmlBytes]

  for (const block of ordered) {
    parts.push(memoryBlockHeader(block.id, block.data.byteLength, version), block.data)
  }

  if (options.trailingZeros !== undefined) {
    parts.push(new Uint8Array(options.trailingZeros))
  }

  return concat(parts)
}

function imageXml(image: TestLifImage): string {
  const channels = image.channels
    .map(
      (channel) =>
        `<ChannelDescription DataType="${(channel.dataType ?? 0).toString()}" ChannelTag="${(channel.channelTag ?? 0).toString()}" Resolution="${(channel.resolution ?? 8).toString()}" NameOfMeasuredQuantity="" Min="0.000000e+000" Max="2.550000e+002" Unit="" LUTName="${xmlEscape(channel.lutName ?? 'Gray')}" IsLUTInverted="0" BytesInc="${channel.bytesInc.toString()}" BitInc="${(channel.bitInc ?? 0).toString()}">${
          channel.dyeName === undefined
            ? ''
            : `<ChannelProperty><Key>DyeName</Key><Value>${xmlEscape(channel.dyeName)}</Value></ChannelProperty>`
        }</ChannelDescription>`,
    )
    .join('')
  const dimensions = image.dimensions
    .map(
      (dimension) =>
        `<DimensionDescription DimID="${dimension.dimId.toString()}" NumberOfElements="${dimension.size.toString()}" Origin="0.000000e+000" Length="${(dimension.length ?? 0).toExponential(6)}" Unit="${dimension.unit ?? 'm'}" BitInc="${(dimension.bitInc ?? 0).toString()}" BytesInc="${dimension.bytesInc.toString()}"/>`,
    )
    .join('')
  const multiBands = (image.settingDyeNames ?? [])
    .map(
      (dye, index) =>
        `<MultiBand Channel="${(index + 1).toString()}" DyeName="${xmlEscape(dye)}"/>`,
    )
    .join('')
  // ROI sets inside the hardware settings are elements too, with memory
  // blocks the file does not hold.
  const roiSet =
    '<BleachPoints><LMSDataContainerHeader Version="2"><Element Name="BleachPointROISet"><Data><Experiment/></Data><Memory Size="0" MemoryBlockID="MemBlock_1"/><Children/></Element></LMSDataContainerHeader></BleachPoints>'

  const flag = (value: boolean | undefined) => (value === true ? '1' : '0')
  const tileScan =
    image.tileScan === undefined
      ? ''
      : `<Attachment Name="TileScanInfo" Application="LAS AF" FlipX="${flag(image.tileScan.flipX)}" FlipY="${flag(image.tileScan.flipY)}" SwapXY="${flag(image.tileScan.swapXY)}">${image.tileScan.tiles
          .map(
            (tile) =>
              `<Tile FieldX="${tile.fieldX.toString()}" FieldY="${tile.fieldY.toString()}" PosX="${tile.posX.toString()}" PosY="${tile.posY.toString()}"/>`,
          )
          .join('')}</Attachment>`

  return `<Image TextDescription=""><ImageDescription><Channels>${channels}</Channels><Dimensions>${dimensions}</Dimensions></ImageDescription><Attachment Name="HardwareSetting"><ATLConfocalSettingDefinition><Spectro>${multiBands}<MultiBand Channel="9" DyeName=""/></Spectro>${roiSet}</ATLConfocalSettingDefinition></Attachment>${tileScan}</Image>`
}

function memoryBlockHeader(id: string, size: number, version: number): Uint8Array {
  const sizeBytes = version >= 2 ? 8 : 4
  const bytes = new Uint8Array(4 + 4 + 1 + sizeBytes + 1 + 4 + 2 * id.length)
  const view = new DataView(bytes.buffer)
  let at = 0

  view.setUint32(at, 0x70, true)
  at += 4
  view.setUint32(at, bytes.byteLength - 8 + size, true)
  at += 4
  view.setUint8(at, 0x2a)
  at += 1

  if (sizeBytes === 8) {
    view.setUint32(at, size % 2 ** 32, true)
    view.setUint32(at + 4, Math.floor(size / 2 ** 32), true)
  } else {
    view.setUint32(at, size, true)
  }

  at += sizeBytes
  view.setUint8(at, 0x2a)
  at += 1
  view.setUint32(at, id.length, true)
  at += 4
  bytes.set(utf16(id), at)
  return bytes
}

// A planar image of 16-bit channels (X, Y, then channels, then the other
// dimensions given, outermost last), each sample from `value`.
export function planarGray16Image(options: {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly channels: number
  // Other dimensions, innermost first, as [dimId, size].
  readonly outer?: readonly (readonly [number, number])[]
  readonly value: (indices: {
    readonly c: number
    readonly x: number
    readonly y: number
    readonly outer: readonly number[]
  }) => number
  readonly lutNames?: readonly string[]
  readonly resolution?: number
  readonly micrometersPerPixel?: number
  readonly micrometersPerPlane?: number
}): TestLifImage {
  const { width, height, channels } = options
  const outer = options.outer ?? []
  const planeBytes = width * height * 2
  const frameBytes = planeBytes * channels
  const frames = outer.reduce((product, [, size]) => product * size, 1)
  const data = new Uint8Array(frameBytes * frames)
  const view = new DataView(data.buffer)

  for (let frame = 0; frame < frames; frame += 1) {
    const indices: number[] = []
    let rest = frame

    for (const [, size] of outer) {
      indices.push(rest % size)
      rest = Math.floor(rest / size)
    }

    for (let c = 0; c < channels; c += 1) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          view.setUint16(
            frame * frameBytes + c * planeBytes + (y * width + x) * 2,
            options.value({ c, x, y, outer: indices }),
            true,
          )
        }
      }
    }
  }

  const pixel = options.micrometersPerPixel
  let step = frameBytes

  return {
    name: options.name,
    dimensions: [
      {
        dimId: 1,
        size: width,
        bytesInc: 2,
        ...(pixel === undefined ? {} : { length: (pixel * (width - 1)) / 1e6 }),
      },
      {
        dimId: 2,
        size: height,
        bytesInc: width * 2,
        ...(pixel === undefined ? {} : { length: (pixel * (height - 1)) / 1e6 }),
      },
      ...outer.map(([dimId, size]) => {
        const bytesInc = step
        step *= size
        const plane = options.micrometersPerPlane

        return {
          dimId,
          size,
          bytesInc,
          ...(dimId === 3 && plane !== undefined
            ? { length: (plane * (size - 1)) / 1e6 }
            : {}),
        }
      }),
    ],
    channels: Array.from({ length: channels }, (_value, c) => ({
      bytesInc: c * planeBytes,
      resolution: options.resolution ?? 16,
      lutName: options.lutNames?.[c] ?? 'Gray',
    })),
    data,
  }
}

function xmlEscape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
}

function utf16(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2)
  const view = new DataView(bytes.buffer)

  for (let index = 0; index < text.length; index += 1) {
    view.setUint16(index * 2, text.charCodeAt(index), true)
  }

  return bytes
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const bytes = new Uint8Array(total)
  let offset = 0

  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }

  return bytes
}
