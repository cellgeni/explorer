import { describe, expect, it } from 'vitest'
import {
  OPENING_REGION_VIEW,
  OPENING_REGION_VIEW_SETTINGS,
  regionViewFromLink,
  regionViewLink,
} from './regionViewLink'

describe('regionViewLink', () => {
  it('writes nothing for the view as it opens', () => {
    expect(regionViewLink(OPENING_REGION_VIEW)).toEqual({})
    expect(regionViewFromLink({})).toEqual(OPENING_REGION_VIEW)
  })

  it('writes each changed setting as a word, and reads them back', () => {
    const view = {
      camera: { target: [1, -2, 3], zoom: 2.5, rotationX: 40, rotationOrbit: -10 },
      settings: {
        colorBy: 'gene',
        depthScaleLog2: 2,
        topGeneCount: 20,
        showBoundaries: false,
        showNuclei: true,
        showUnassigned: false,
        perspective: false,
      },
    } as const
    const link = regionViewLink(view)

    expect(link).toEqual({
      roiCamera: '1,-2,3,2.5,40,-10',
      roi3d: 'gene,depth:4,top:20,outlines:0,nuclei,unassigned:0,flat',
    })
    expect(regionViewFromLink(link)).toEqual(view)
  })

  it('writes a Depth below ×1 as a fraction', () => {
    expect(
      regionViewLink({
        camera: null,
        settings: { ...OPENING_REGION_VIEW_SETTINGS, depthScaleLog2: -2 },
      }),
    ).toEqual({ roi3d: 'depth:0.25' })
  })

  it('leaves out words it cannot read, so their settings open as usual', () => {
    expect(
      regionViewFromLink({
        roiCamera: '1,2,3',
        roi3d:
          'gene:1,depth:1000,top:7,outlines:1,nuclei:1,unassigned,flat:0,depth:x,cell',
      }),
    ).toEqual(OPENING_REGION_VIEW)
    expect(regionViewFromLink({ roi3d: ' flat , top:50 ' }).settings).toEqual({
      ...OPENING_REGION_VIEW_SETTINGS,
      perspective: false,
      topGeneCount: 50,
    })
  })
})
