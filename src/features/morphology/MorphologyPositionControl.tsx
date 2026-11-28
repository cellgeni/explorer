import { useId } from 'react'
import { ChevronDownIcon } from '../../components/ui'
import type { MorphologyImagePositions } from '../../data/morphologyImage'
import { morphologyPositionName } from './morphologyPosition'

type PositionsSummary = Pick<MorphologyImagePositions, 'sizeP' | 'position' | 'names'>

interface MorphologyPositionControlProps {
  readonly positions: PositionsSummary
  // The position being opened, shown until it replaces `positions.position`.
  readonly requestedPosition: number | null
  // False while the canvas still shows another position (plan 28-D6).
  readonly frameShown?: boolean
  readonly onPositionChange: (position: number) => void
}

// The dataset image's stage position (plan 31), as the z plane and time
// point controls are; a list, since positions often have names.
export function MorphologyPositionControl({
  positions,
  requestedPosition,
  frameShown = true,
  onPositionChange,
}: MorphologyPositionControlProps) {
  const selectId = useId()
  const position = requestedPosition ?? positions.position
  const label = `${(position + 1).toString()} / ${positions.sizeP.toString()}`
  const busy = requestedPosition !== null || !frameShown

  return (
    <div className="layer-opacity-control position-control" aria-busy={busy}>
      <div className="layer-opacity-header">
        <label htmlFor={selectId}>Position</label>
        <span>{busy ? `${label} …` : label}</span>
      </div>
      <span className="ui-select">
        <select
          id={selectId}
          title="Stage position: the field of view the image shows"
          value={position}
          onChange={(event) => {
            onPositionChange(Number(event.currentTarget.value))
          }}
        >
          {Array.from({ length: positions.sizeP }, (_value, index) => (
            <option key={index} value={index}>
              {morphologyPositionName(positions, index)}
            </option>
          ))}
        </select>
        <ChevronDownIcon />
      </span>
    </div>
  )
}
