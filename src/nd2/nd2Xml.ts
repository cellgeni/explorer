// The XML encoding of ND2 metadata chunks in version 2 files
// (ImageAttributes!, ImageMetadata!, ImageMetadataSeq|0!), which some
// version 3 files keep beside their Lite variant chunks. Each element is
// named for its field; its `runtype` attribute gives the type, and a scalar's
// `value` attribute holds it. A list's entries are elements named `no_name`
// or numbered (`_00`, `a0`, `item_00000`). They decode to the records the
// Lite variant decodes to (nd2Variant.ts), so nd2Format.ts reads either. The
// layout follows the open-source `nd2` Python reader (BSD-3-Clause).
import {
  isNd2Record,
  nd2ItemsRecord,
  nd2LevelValue,
  type Nd2Item,
  type Nd2Record,
  type Nd2Value,
} from './nd2Variant'

interface XmlElement {
  readonly name: string
  readonly attributes: ReadonlyMap<string, string>
  readonly children: XmlElement[]
}

const XML_SCALARS: Readonly<Record<string, (value: string) => Nd2Value>> = {
  bool: (value) => value.toLowerCase() === 'true' || value === '1',
  lx_int32: xmlNumber,
  lx_uint32: xmlNumber,
  lx_int64: xmlNumber,
  lx_uint64: xmlNumber,
  double: xmlNumber,
  float: xmlNumber,
  CLxStringW: (value) => value,
  CLxByteArray: base64Bytes,
  unknown: (value) => value,
}

// Element and processing-instruction tags; text between them is ignored.
const XML_TAG =
  /<(\/?)([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<![\s\S]*?>|<\?[\s\S]*?\?>/g
const XML_ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const XML_ENTITY = /&(?:(lt|gt|amp|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
}

// Decodes an XML metadata chunk's data. A `<variant>` holding one unnamed
// element is that element's value, as NIS-Elements reads it.
export function decodeNd2XmlVariant(bytes: Uint8Array): Nd2Record {
  const document = parseXml(xmlText(bytes))
  const root = document.children[0]

  if (root === undefined) {
    throw new Error('The ND2 XML metadata has no elements.')
  }

  if (root.name !== 'variant') {
    return nd2ItemsRecord([elementItem(root)])
  }

  const items = elementItems(root)
  const only = items[0]

  if (items.length === 1 && only?.name === '' && isNd2Record(only.value)) {
    return only.value
  }

  return nd2ItemsRecord(items)
}

// Whether a metadata chunk's data is XML rather than the Lite variant.
export function isNd2XmlMetadata(bytes: Uint8Array): boolean {
  // A UTF-16 byte order mark.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return true
  }

  // After a UTF-8 byte order mark and whitespace, a tag.
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0

  for (const byte of bytes.subarray(start, start + 64)) {
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      continue
    }

    return byte === 0x3c
  }

  return false
}

function xmlText(bytes: Uint8Array): string {
  return bytes[0] === 0xff && bytes[1] === 0xfe
    ? new TextDecoder('utf-16le').decode(bytes.subarray(2))
    : new TextDecoder('utf-8').decode(bytes)
}

// The elements of `text`, under a nameless root. An end tag with no open
// element of its name is skipped, and elements left open end with the text.
function parseXml(text: string): XmlElement {
  const root: XmlElement = { name: '', attributes: new Map(), children: [] }
  const open: XmlElement[] = [root]

  for (const match of text.matchAll(XML_TAG)) {
    const [, closing, name, attributes, selfClosing] = match

    if (name === undefined) {
      continue
    }

    if (closing === '/') {
      const index = open.findLastIndex((element) => element.name === name)

      if (index > 0) {
        open.length = index
      }

      continue
    }

    const element: XmlElement = {
      name,
      attributes: xmlAttributes(attributes ?? ''),
      children: [],
    }

    open.at(-1)?.children.push(element)

    if (selfClosing !== '/') {
      open.push(element)
    }
  }

  return root
}

function xmlAttributes(text: string): ReadonlyMap<string, string> {
  const attributes = new Map<string, string>()

  for (const match of text.matchAll(XML_ATTRIBUTE)) {
    const [, name, doubleQuoted, singleQuoted] = match

    if (name !== undefined) {
      attributes.set(name, unescapeXml(doubleQuoted ?? singleQuoted ?? ''))
    }
  }

  return attributes
}

function unescapeXml(text: string): string {
  return text.replace(
    XML_ENTITY,
    (
      _entity,
      named: string | undefined,
      decimal: string | undefined,
      hex: string | undefined,
    ) => {
      if (named !== undefined) {
        return NAMED_ENTITIES[named.toLowerCase()] ?? ''
      }

      const code =
        decimal !== undefined ? Number(decimal) : Number.parseInt(hex ?? '', 16)

      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ''
    },
  )
}

function elementItem(element: XmlElement): Nd2Item {
  return {
    name: element.name === 'no_name' ? '' : element.name,
    value: elementValue(element),
  }
}

// A list's empty unnamed entries are left out, as NIS-Elements leaves them.
function elementItems(element: XmlElement): Nd2Item[] {
  return element.children
    .map(elementItem)
    .filter((item) => item.name !== '' || !isEmptyValue(item.value))
}

function elementValue(element: XmlElement): Nd2Value {
  const runtype = element.attributes.get('runtype')
  const value = element.attributes.get('value')
  const scalar = runtype === undefined ? undefined : XML_SCALARS[runtype]

  if (scalar !== undefined) {
    return scalar(value ?? '')
  }

  // A scalar of a type not listed above.
  if (element.children.length === 0 && value !== undefined) {
    return value
  }

  return nd2LevelValue(elementItems(element))
}

function isEmptyValue(value: Nd2Value): boolean {
  return Array.isArray(value)
    ? value.length === 0
    : isNd2Record(value) && Object.keys(value).length === 0
}

function xmlNumber(value: string): number {
  return value.trim() === '' ? Number.NaN : Number(value)
}

// Byte arrays are written in base64.
function base64Bytes(value: string): Nd2Value {
  try {
    return Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
  } catch {
    return value
  }
}
