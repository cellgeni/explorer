import type { MorphologyImagePositions } from '../../data/morphologyImage'

// The position's name in the file, or its number: "Position 3".
export function morphologyPositionName(
  positions: Pick<MorphologyImagePositions, 'names'>,
  position: number,
): string {
  const name = positions.names?.[position]?.trim()

  return name === undefined || name === ''
    ? `Position ${(position + 1).toString()}`
    : name
}
