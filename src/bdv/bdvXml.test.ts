import { describe, expect, it } from 'vitest'
import { bdvFixtureBytes } from '../test/bdvFixtures'
import { bdvMainFileUrl, resolveBdvPath } from './bdvDataset'
import { isBdvUrl } from './bdvUrl'
import {
  BdvXmlError,
  bdvSettingsUrl,
  decodeBdvXmlText,
  parseBdvSettingsXml,
  parseBdvXml,
  parseIntegerPattern,
} from './bdvXml'

function spimData(
  body: string,
  loader = '<ImageLoader format="bdv.hdf5"><hdf5 type="relative">data.h5</hdf5></ImageLoader>',
) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<SpimData version="0.2">
  <BasePath type="relative">.</BasePath>
  <SequenceDescription>
    ${loader}
    <ViewSetups>
      <ViewSetup><id>0</id><name>0</name><size>4 3 2</size>
        <voxelSize><unit>µm</unit><size>0.5 0.5 2.0</size></voxelSize>
        <attributes><channel>0</channel></attributes></ViewSetup>
    </ViewSetups>
    ${body}
  </SequenceDescription>
</SpimData>`
}

describe('parseBdvXml', () => {
  it('reads the setups, attributes, timepoints and missing views BigStitcher writes', () => {
    const spim = parseBdvXml(decodeBdvXmlText(bdvFixtureBytes('tiny.xml')))

    expect(spim.imageLoaderFormat).toBe('bdv.hdf5')
    expect(spim.hdf5).toEqual({ path: 'tiny.h5', type: 'relative' })
    expect(spim.setups.map((setup) => setup.id)).toEqual([0, 1, 2, 3])
    expect(spim.setups[3]).toEqual({
      id: 3,
      name: 'setup 3',
      size: [72, 24, 6],
      voxelSize: { unit: 'µm', size: [0.5, 0.5, 2] },
      attributes: new Map([
        ['illumination', 0],
        ['channel', 1],
        ['tile', 1],
        ['angle', 0],
      ]),
    })
    expect(spim.attributeNames.get('channel')).toEqual(
      new Map([
        [0, '488 nm'],
        [1, '561 nm'],
      ]),
    )
    expect(spim.timepoints).toEqual([0, 2])
    expect(spim.missingViews).toEqual(new Set(['2:3']))
  })

  it('reads timepoint ranges, lists and patterns', () => {
    const range = parseBdvXml(
      spimData('<Timepoints type="range"><first>3</first><last>5</last></Timepoints>'),
    )
    const list = parseBdvXml(
      spimData('<Timepoints type="list"><id>4</id><id>9</id></Timepoints>'),
    )

    expect(range.timepoints).toEqual([3, 4, 5])
    expect(list.timepoints).toEqual([4, 9])
    expect(parseBdvXml(spimData('')).timepoints).toEqual([0])
    expect(parseIntegerPattern('1, 2, 3')).toEqual([1, 2, 3])
    expect(parseIntegerPattern('0-4:2, 9, 3')).toEqual([0, 2, 3, 4, 9])
    expect(() => parseIntegerPattern('1, two')).toThrow(BdvXmlError)
  })

  it('reads partitions, with their mapped ids', () => {
    const spim = parseBdvXml(
      spimData(
        '',
        `<ImageLoader format="bdv.hdf5"><hdf5 type="relative">dataset.h5</hdf5>
          <partition><path type="relative">dataset-00-00.h5</path><timepoints>1</timepoints><setups>0 1</setups></partition>
          <partition><path type="relative">dataset-01-00.h5</path><timepoints>2</timepoints><timepointsMapped>0</timepointsMapped><setups>0 1</setups></partition>
        </ImageLoader>`,
      ),
    )

    expect(spim.partitions).toEqual([
      {
        path: 'dataset-00-00.h5',
        pathType: 'relative',
        timepoints: [1],
        timepointsMapped: [1],
        setups: [0, 1],
        setupsMapped: [0, 1],
      },
      {
        path: 'dataset-01-00.h5',
        pathType: 'relative',
        timepoints: [2],
        timepointsMapped: [0],
        setups: [0, 1],
        setupsMapped: [0, 1],
      },
    ])
  })

  it('reads a Latin-1 micro sign in a file that declares UTF-8', () => {
    const text = spimData('')
    const latin1 = Uint8Array.from(text, (character) => character.charCodeAt(0))

    expect(parseBdvXml(decodeBdvXmlText(latin1)).setups[0]?.voxelSize?.unit).toBe('µm')
  })

  it('refuses XML that is not a BigDataViewer dataset', () => {
    expect(() => parseBdvXml('<OME></OME>')).toThrow(/not <SpimData>/)
    expect(() => parseBdvXml('<SpimData><Sequence')).toThrow(BdvXmlError)
  })

  it('composes each view’s transforms, the world side first, into its registration', () => {
    const transform = (affine: string) =>
      `<ViewTransform type="affine"><affine>${affine}</affine></ViewTransform>`
    const spim = parseBdvXml(
      spimData('').replace(
        '</SpimData>',
        `<ViewRegistrations>
          <ViewRegistration timepoint="0" setup="0">
            ${transform('1 0 0 40 0 1 0 5 0 0 1 0')}
            ${transform('2 0 0 0 0 2 0 0 0 0 4 0')}
          </ViewRegistration>
          <ViewRegistration timepoint="0" setup="1">${transform('1 0 0')}</ViewRegistration>
        </ViewRegistrations></SpimData>`,
      ),
    )

    // The calibration scales the voxels, then the shift moves them.
    expect(spim.registrations.get('0:0')).toEqual([2, 0, 0, 40, 0, 2, 0, 5, 0, 0, 4, 0])
    expect(spim.registrations.has('0:1')).toBe(false)
  })
})

describe('BigDataViewer display settings', () => {
  it('reads each setup’s colour and range from <name>.settings.xml', () => {
    const settings = parseBdvSettingsXml(`<?xml version="1.0" encoding="UTF-8"?>
<Settings>
  <ViewerState><Sources><Source><active>true</active></Source></Sources></ViewerState>
  <SetupAssignments>
    <ConverterSetups>
      <ConverterSetup><id>0</id><min>90.0</min><max>1305.0</max><color>-16711936</color><groupId>0</groupId></ConverterSetup>
      <ConverterSetup><id>1</id><min>0.0</min><max>65535.0</max><color>-1</color></ConverterSetup>
      <ConverterSetup><id>2</id><color>-65281</color></ConverterSetup>
    </ConverterSetups>
  </SetupAssignments>
</Settings>`)

    expect([...settings]).toEqual([
      [0, { color: [0, 255, 0], min: 90, max: 1305 }],
      [1, { color: [255, 255, 255], min: 0, max: 65_535 }],
      [2, { color: [255, 0, 255] }],
    ])
    expect(() => parseBdvSettingsXml('<SpimData/>')).toThrow(BdvXmlError)
  })

  it('looks for the settings beside the XML, on Zenodo before /content', () => {
    expect(bdvSettingsUrl('https://example.org/a/dataset.xml')).toBe(
      'https://example.org/a/dataset.settings.xml',
    )
    expect(
      bdvSettingsUrl('https://zenodo.org/api/records/1/files/CH00_000000.xml/content'),
    ).toBe('https://zenodo.org/api/records/1/files/CH00_000000.settings.xml/content')
    expect(bdvSettingsUrl('https://example.org/a/data.h5')).toBeUndefined()
  })
})

describe('BigDataViewer paths', () => {
  const xmlUrl = 'https://example.org/data/set/dataset.xml'

  it('resolves the HDF5 file beside the XML, through the base path', () => {
    const spim = parseBdvXml(spimData(''))

    expect(bdvMainFileUrl(xmlUrl, spim)).toBe('https://example.org/data/set/data.h5')
    expect(
      resolveBdvPath(
        xmlUrl,
        { basePath: { path: '../raw', type: 'relative' } },
        'my file.h5',
        'relative',
        [],
      ),
    ).toBe('https://example.org/data/raw/my%20file.h5')
  })

  it('reads a file named by a path on another computer from beside the XML', () => {
    const notices: { message: string; key: string }[] = []

    expect(
      resolveBdvPath(
        xmlUrl,
        { basePath: { path: '.', type: 'relative' } },
        'C:\\Users\\lab\\export\\dataset.h5',
        'absolute',
        notices,
      ),
    ).toBe('https://example.org/data/set/dataset.h5')
    expect(notices[0]?.message).toContain('path on another computer')
  })

  it('resolves files beside a Zenodo XML as Zenodo files', () => {
    const spim = parseBdvXml(spimData(''))

    expect(
      bdvMainFileUrl('https://zenodo.org/api/records/7/files/set.xml/content', spim),
    ).toBe('https://zenodo.org/api/records/7/files/data.h5/content')
  })

  it('keeps the files a path names on the XML’s host', () => {
    const base = { basePath: { path: '.', type: 'relative' as const } }

    expect(resolveBdvPath(xmlUrl, base, '//evil.test/x.h5', 'relative', [])).toBe(
      'https://example.org/data/set/x.h5',
    )
    expect(
      new URL(resolveBdvPath(xmlUrl, base, 'https://evil.test/x.h5', 'relative', []))
        .origin,
    ).toBe('https://example.org')
  })

  it('finds an N5 folder beside the XML, and refuses other loaders', () => {
    const n5 = parseBdvXml(
      spimData(
        '',
        '<ImageLoader format="bdv.n5.cloud" version="0.1"><n5 type="relative">data.n5</n5></ImageLoader>',
      ),
    )
    const mobie = parseBdvXml(
      spimData(
        '',
        '<ImageLoader format="bdv.ome.zarr"><zarr type="relative">data.ome.zarr</zarr></ImageLoader>',
      ),
    )

    expect(n5.n5).toEqual({ path: 'data.n5', type: 'relative' })
    expect(bdvMainFileUrl(xmlUrl, n5)).toBe(
      'https://example.org/data/set/data.n5/attributes.json',
    )
    expect(() => bdvMainFileUrl(xmlUrl, mobie)).toThrow(
      /"bdv.ome.zarr"; HDF5 \(bdv.hdf5\), N5 \(bdv.n5, bdv.n5.cloud\) and OME-Zarr \(bdv.multimg.zarr\)/,
    )
  })

  it('reads the OME-Zarr groups of each view, in both forms of the XML', () => {
    // BigStitcher (version 3): attributes, a view's channel and time
    // indices in a shared image; bigdataviewer-omezarr (1.0): a <path>.
    const bigStitcher = parseBdvXml(
      spimData(
        '',
        `<ImageLoader format="bdv.multimg.zarr" version="3.0">
          <zarr type="relative">.</zarr>
          <zgroups>
            <zgroup setup="0" tp="0" path="fused.ome.zarr" indicies="0 0" />
            <zgroup setup="1" tp="0" path="fused.ome.zarr" indicies="1 0" />
            <zgroup setup="2" tp="5" path="s2-t5.zarr" indicies="[]" />
          </zgroups>
        </ImageLoader>`,
      ),
    )
    const omeZarr = parseBdvXml(
      spimData(
        '',
        `<ImageLoader format="bdv.multimg.zarr" version="1.0">
          <zarr type="relative">tiles.zarr</zarr>
          <zgroups><zgroup setup="3" timepoint="1"><path>tile_3.zarr</path></zgroup></zgroups>
        </ImageLoader>`,
      ),
    )
    const v3 = parseBdvXml(
      spimData(
        '',
        '<ImageLoader format="bdv.multimg.zarr" version="3.1" zarr.version="ZarrV3"><zarr type="relative">d.zarr</zarr><zgroups/></ImageLoader>',
      ),
    )

    expect(bigStitcher.zarr).toMatchObject({
      path: '.',
      type: 'relative',
      zarrVersion: 2,
    })
    expect([...(bigStitcher.zarr?.groups ?? [])]).toEqual([
      ['0:0', { path: 'fused.ome.zarr', indices: [0, 0] }],
      ['0:1', { path: 'fused.ome.zarr', indices: [1, 0] }],
      ['5:2', { path: 's2-t5.zarr', indices: [] }],
    ])
    expect(bdvMainFileUrl(xmlUrl, bigStitcher)).toBe(
      'https://example.org/data/set/fused.ome.zarr/.zattrs',
    )
    expect(omeZarr.zarr?.groups.get('1:3')).toEqual({ path: 'tile_3.zarr', indices: [] })
    expect(v3.zarr?.zarrVersion).toBe(3)
  })

  it('recognises BigDataViewer XML URLs but not OME companions', () => {
    expect(isBdvUrl('https://example.org/dataset.xml')).toBe(true)
    expect(isBdvUrl('https://example.org/dataset.XML#c=1')).toBe(true)
    expect(isBdvUrl('https://example.org/image.ome.xml')).toBe(false)
    expect(isBdvUrl('https://example.org/dataset.h5')).toBe(false)
    expect(isBdvUrl('https://zenodo.org/api/records/7/files/set.xml/content')).toBe(true)
  })
})
