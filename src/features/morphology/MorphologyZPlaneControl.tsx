import { useId } from 'react'
import type { MorphologyImageZStack } from '../../data/morphologyImage'

type ZStackSummary = Pick<
  MorphologyImageZStack,
  'sizeZ' | 'zPlane' | 'micrometersPerPlane' | 'planeOffsetsMicrometers'
>

interface MorphologyZPlaneControlProps {
  readonly zStack: ZStackSummary
  // The plane being opened, shown until it replaces `zStack.zPlane`.
  readonly requestedZPlane: number | null
  // False while the canvas still shows another plane (plan 28-D6).
  readonly frameShown?: boolean
  // A custom layer's name: the slider is named for it, as its opacity
  // slider is, to tell it from the dataset image's.
  readonly layerLabel?: string
  readonly onZPlaneChange: (zPlane: number) => void
}

export function MorphologyZPlaneControl({
  zStack,
  requestedZPlane,
  frameShown = true,
  layerLabel,
  onZPlaneChange,
}: MorphologyZPlaneControlProps) {
  const inputId = useId()
  const name = layerLabel === undefined ? 'Z plane' : `${layerLabel} Z plane`
  const zPlane = requestedZPlane ?? zStack.zPlane
  const label = morphologyZPlaneLabel(zStack, zPlane)
  const busy = requestedZPlane !== null || !frameShown

  return (
    <div className="layer-opacity-control z-plane-control" aria-busy={busy}>
      <div className="layer-opacity-header">
        <label htmlFor={inputId}>Z plane</label>
        <span>{busy ? `${label} …` : label}</span>
      </div>
      <input
        id={inputId}
        type="range"
        min="0"
        max={zStack.sizeZ - 1}
        step="1"
        value={zPlane}
        aria-valuetext={label}
        {...(layerLabel === undefined ? {} : { 'aria-label': name })}
        title={
          zStack.planeOffsetsMicrometers === undefined
            ? name
            : 'Focal plane, by its Z offset from the slide centre as the file records it'
        }
        onChange={(event) => {
          onZPlaneChange(event.currentTarget.valueAsNumber)
        }}
      />
    </div>
  )
}

// One-based plane position, plus where the plane lies: its Z offset as the
// file records it (an NDPI's, from the slide's centre plane, which is named),
// else the depth from the first plane when the OME-XML gives PhysicalSizeZ:
// "8 / 15 · 21 µm", "3 / 5 · 0 µm (slide centre)", "2 / 5 · −1 µm".
function morphologyZPlaneLabel(
  zStack: Pick<
    ZStackSummary,
    'sizeZ' | 'micrometersPerPlane' | 'planeOffsetsMicrometers'
  >,
  zPlane: number,
): string {
  const position = `${(zPlane + 1).toString()} / ${zStack.sizeZ.toString()}`
  const offset = zStack.planeOffsetsMicrometers?.[zPlane]

  if (offset !== undefined) {
    const rounded = Number(offset.toFixed(3))

    return rounded === 0
      ? `${position} · 0 µm (slide centre)`
      : `${position} · ${rounded > 0 ? '+' : ''}${rounded.toLocaleString()} µm`
  }

  if (zStack.micrometersPerPlane === undefined) {
    return position
  }

  const depth = Number((zPlane * zStack.micrometersPerPlane).toFixed(2))

  return `${position} · ${depth.toLocaleString()} µm`
}
