import { describe, expect, it } from 'vitest'
import { decodeNd2XmlVariant, isNd2XmlMetadata } from './nd2Xml'
import { encodeLiteItems } from '../test/nd2Fixtures'

const utf8 = (text: string) => new TextEncoder().encode(text)

describe('decodeNd2XmlVariant', () => {
  it('reads a variant of one unnamed element as that element, casting each runtype', () => {
    const record = decodeNd2XmlVariant(
      utf8(
        '<?xml version="1.0" encoding="UTF-8"?><variant version="1.0"><no_name runtype="CLxListVariant">' +
          '<uiWidth runtype="lx_uint32" value="696"/>' +
          '<eCompression runtype="lx_int32" value="-1"/>' +
          '<dCompressionParam runtype="double" value="3.5e-2"/>' +
          '<bCalibrated runtype="bool" value="true"/>' +
          '<bOther runtype="bool" value="0"/>' +
          '<sDescription runtype="CLxStringW" value="488 nm &amp; &lt;DIC&gt; &#233;"/>' +
          '<aMeasProbesBase64 runtype="CLxByteArray" value="AQID"/>' +
          '<wsOdd runtype="SomethingNew" value="kept as text"/>' +
          '</no_name></variant>',
      ),
    )

    expect(record).toEqual({
      uiWidth: 696,
      eCompression: -1,
      dCompressionParam: 0.035,
      bCalibrated: true,
      bOther: false,
      sDescription: '488 nm & <DIC> é',
      aMeasProbesBase64: Uint8Array.from([1, 2, 3]),
      wsOdd: 'kept as text',
    })
  })

  it('reads unnamed children as a list and named ones as a record, leaving out empty unnamed ones', () => {
    const record = decodeNd2XmlVariant(
      utf8(
        '<variant version="1.0"><no_name runtype="RLxExperiment">' +
          '<uLoopPars runtype="CLxListVariant"><no_name runtype="RLxExperiment.RLxExpZStackLoop"><uiCount runtype="lx_uint32" value="5"/></no_name></uLoopPars>' +
          '<ppNextLevelEx runtype="CLxListVariant"><no_name runtype="RLxExperiment"><eType runtype="lx_uint32" value="6"/></no_name><no_name runtype="CLxListVariant"></no_name></ppNextLevelEx>' +
          '<pPeriod runtype="CLxListVariant"><_00 runtype="RLxExperiment.RLxExpTimeLoop"><uiCount runtype="lx_uint32" value="4"/></_00><_01 runtype="RLxExperiment.RLxExpTimeLoop"><uiCount runtype="lx_uint32" value="11"/></_01></pPeriod>' +
          '<pItemValid runtype="CLxListVariant"></pItemValid>' +
          '</no_name></variant>',
      ),
    )

    expect(record).toEqual({
      uLoopPars: [{ uiCount: 5 }],
      ppNextLevelEx: [{ eType: 6 }],
      pPeriod: { _00: { uiCount: 4 }, _01: { uiCount: 11 } },
      pItemValid: {},
    })
  })

  it('reads UTF-16 text after a byte order mark', () => {
    const text =
      '<variant><no_name runtype="CLxListVariant"><uiHeight runtype="lx_uint32" value="520"/></no_name></variant>'
    const bytes = new Uint8Array(2 + text.length * 2)
    const view = new DataView(bytes.buffer)

    bytes.set([0xff, 0xfe])

    for (let index = 0; index < text.length; index += 1) {
      view.setUint16(2 + index * 2, text.charCodeAt(index), true)
    }

    expect(isNd2XmlMetadata(bytes)).toBe(true)
    expect(decodeNd2XmlVariant(bytes)).toEqual({ uiHeight: 520 })
  })

  it('skips an end tag with no element open and ends elements left open', () => {
    expect(
      decodeNd2XmlVariant(
        utf8(
          '<variant><no_name runtype="CLxListVariant"><a runtype="lx_uint32" value="1"/></stray><b runtype="CLxListVariant"><c runtype="lx_uint32" value="2"/>',
        ),
      ),
    ).toEqual({ a: 1, b: { c: 2 } })
  })

  it('refuses text without elements', () => {
    expect(() => decodeNd2XmlVariant(utf8('<?xml version="1.0"?>'))).toThrow(
      'The ND2 XML metadata has no elements.',
    )
  })
})

describe('isNd2XmlMetadata', () => {
  it('tells XML from the Lite variant', () => {
    expect(isNd2XmlMetadata(utf8('<?xml version="1.0"?><variant/>'))).toBe(true)
    expect(isNd2XmlMetadata(utf8('﻿\n  <variant/>'))).toBe(true)
    expect(
      isNd2XmlMetadata(encodeLiteItems([{ name: 'uiWidth', type: 'u32', value: 1 }])),
    ).toBe(false)
    expect(isNd2XmlMetadata(new Uint8Array())).toBe(false)
  })
})
