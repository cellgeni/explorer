// Which expression matrix of an AnnData table the gene colours, Plots, cell and
// ROI gene numbers and collection previews read: /X, /raw/X, or one of
// /layers/<name>. A matrix is named by its path in the file, which is also its
// label, since files differ in what their layers hold.

export const DEFAULT_EXPRESSION_MATRIX = '/X'

export const RAW_EXPRESSION_MATRIX = '/raw/X'

const LAYERS_PREFIX = '/layers/'

// The path of a layer.
export function layerExpressionMatrix(name: string): string {
  return `${LAYERS_PREFIX}${name}`
}

// A layer's name, or null for /X and /raw/X.
export function expressionMatrixLayerName(path: string): string | null {
  return path.startsWith(LAYERS_PREFIX) && path.length > LAYERS_PREFIX.length
    ? path.slice(LAYERS_PREFIX.length)
    : null
}

// Whether `path` names a matrix: /X, /raw/X or /layers/<name>.
export function isExpressionMatrixPath(path: string): boolean {
  return (
    path === DEFAULT_EXPRESSION_MATRIX ||
    path === RAW_EXPRESSION_MATRIX ||
    expressionMatrixLayerName(path) !== null
  )
}

// A link's `matrix=` value: `raw` or `layers/<name>`; /X is left out, as the
// default. Undefined for /X.
export function expressionMatrixToLink(path: string): string | undefined {
  if (path === RAW_EXPRESSION_MATRIX) return 'raw'

  const layer = expressionMatrixLayerName(path)
  return layer === null ? undefined : `layers/${layer}`
}

// The path a link's `matrix=` value names, or undefined for a value that
// names none (the link then reads /X).
export function expressionMatrixFromLink(value: string): string | undefined {
  if (value === 'raw') return RAW_EXPRESSION_MATRIX

  const layer = value.startsWith('layers/') ? value.slice('layers/'.length) : ''
  return layer === '' ? undefined : layerExpressionMatrix(layer)
}
