import type { ImagePyramidPositionNoun } from '../../data/imagePyramid'
import type { MorphologyImagePositions } from '../../data/morphologyImage'

const STAGE_POSITION: ImagePyramidPositionNoun = {
  singular: 'position',
  plural: 'stage positions',
}

// What the image's positions are: stage positions unless the reader says
// otherwise (a BigDataViewer dataset's tiles, angles or views).
export function morphologyPositionNoun(
  positions: Pick<MorphologyImagePositions, 'noun'>,
): ImagePyramidPositionNoun {
  return positions.noun ?? STAGE_POSITION
}

export function capitalized(word: string): string {
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`
}

// The position's name in the file, or its number: "Position 3" ("Tile 3" for
// a BigDataViewer dataset's tiles).
export function morphologyPositionName(
  positions: Pick<MorphologyImagePositions, 'names' | 'noun'>,
  position: number,
): string {
  const name = positions.names?.[position]?.trim()

  return name === undefined || name === ''
    ? `${capitalized(morphologyPositionNoun(positions).singular)} ${(position + 1).toString()}`
    : name
}
