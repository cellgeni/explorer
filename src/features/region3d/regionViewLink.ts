import { REGION_TOP_GENE_COUNTS } from './regionTopGenes'
import {
  MAX_REGION_DEPTH_SCALE_LOG2,
  MIN_REGION_DEPTH_SCALE_LOG2,
  type RegionColorBy,
} from './regionTranscriptsModel'
import {
  orbitCameraFromLink,
  orbitCameraLink,
  type OrbitCamera,
} from '../../components/orbitCamera'

// What the link keeps of a selection's transcripts in 3D (plan 36): the
// camera once moved (`roiCamera=`, as the stack's sectionCamera=) and the
// settings changed from how the view opens (`roi3d=`). The settings are
// words joined by `,`, each left out at its opening value:
//
//   gene        Colour by › Gene (Cell opens)
//   depth:4     Depth, × the true spacing (opens fitted to the selection)
//   top:20      Top genes, where transcripts are read by gene (Atera)
//   outlines:0  Boundaries off
//   nuclei      Nuclei on
//   unassigned:0  Unassigned off
//   flat        Perspective off
//
// DECISION (Claude, 2026-12-11): one key for the settings rather than one a
// setting, so the view adds one word to the link, not six keys.
export interface RegionViewSettings {
  readonly colorBy: RegionColorBy
  // Null for the depth the view opens with, fitted to the selection.
  readonly depthScaleLog2: number | null
  // Null until Top genes is shown.
  readonly topGeneCount: number | null
  readonly showBoundaries: boolean
  readonly showNuclei: boolean
  readonly showUnassigned: boolean
  readonly perspective: boolean
}

export interface RegionView {
  // Null for the view fitted to the selection.
  readonly camera: OrbitCamera | null
  readonly settings: RegionViewSettings
}

export const OPENING_REGION_VIEW_SETTINGS: RegionViewSettings = {
  colorBy: 'cell',
  depthScaleLog2: null,
  topGeneCount: null,
  showBoundaries: true,
  showNuclei: false,
  showUnassigned: true,
  perspective: true,
}

export const OPENING_REGION_VIEW: RegionView = {
  camera: null,
  settings: OPENING_REGION_VIEW_SETTINGS,
}

export interface RegionViewLink {
  readonly roiCamera?: string
  readonly roi3d?: string
}

export function regionViewLink(view: RegionView): RegionViewLink {
  const { settings } = view
  const words = [
    ...(settings.colorBy === 'gene' ? ['gene'] : []),
    ...(settings.depthScaleLog2 === null
      ? []
      : [`depth:${String(Number((2 ** settings.depthScaleLog2).toPrecision(4)))}`]),
    ...(settings.topGeneCount === null
      ? []
      : [`top:${settings.topGeneCount.toString()}`]),
    ...(settings.showBoundaries ? [] : ['outlines:0']),
    ...(settings.showNuclei ? ['nuclei'] : []),
    ...(settings.showUnassigned ? [] : ['unassigned:0']),
    ...(settings.perspective ? [] : ['flat']),
  ]

  return {
    ...(view.camera === null ? {} : { roiCamera: orbitCameraLink(view.camera) }),
    ...(words.length === 0 ? {} : { roi3d: words.join(',') }),
  }
}

// What a link's values give; words that cannot be read are left out, so
// their settings open as usual.
export function regionViewFromLink(link: RegionViewLink): RegionView {
  let settings = OPENING_REGION_VIEW_SETTINGS

  for (const word of (link.roi3d ?? '').split(',')) {
    const [name = '', value] = word.trim().split(':')

    if (name === 'gene' && value === undefined) {
      settings = { ...settings, colorBy: 'gene' }
    } else if (name === 'flat' && value === undefined) {
      settings = { ...settings, perspective: false }
    } else if (name === 'nuclei' && value === undefined) {
      settings = { ...settings, showNuclei: true }
    } else if (name === 'outlines' && value === '0') {
      settings = { ...settings, showBoundaries: false }
    } else if (name === 'unassigned' && value === '0') {
      settings = { ...settings, showUnassigned: false }
    } else if (name === 'depth' && value !== undefined) {
      const depthScaleLog2 = Math.round(Math.log2(Number(value)))
      if (
        Number.isFinite(depthScaleLog2) &&
        depthScaleLog2 >= MIN_REGION_DEPTH_SCALE_LOG2 &&
        depthScaleLog2 <= MAX_REGION_DEPTH_SCALE_LOG2
      ) {
        settings = { ...settings, depthScaleLog2 }
      }
    } else if (name === 'top' && value !== undefined) {
      const count = Number(value)
      if ((REGION_TOP_GENE_COUNTS as readonly number[]).includes(count)) {
        settings = { ...settings, topGeneCount: count }
      }
    }
  }

  return { camera: orbitCameraFromLink(link.roiCamera), settings }
}
