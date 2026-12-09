// What the canvas legend shows (plan 15.1-C). App builds the
// sections from its colour state; ViewerLegend only draws them.

export interface ContinuousLegendSection {
  readonly kind: 'continuous'
  readonly id: string
  readonly title: string
  // A second line, such as "Sum of 2 genes per cell".
  readonly detail?: string | undefined
  // CSS gradient, low on the left.
  readonly gradient: string
  readonly min: string
  readonly max: string
}

export interface CategoryLegendItem {
  readonly id: string
  readonly label: string
  readonly color: string
  readonly count: number
  readonly visible: boolean
}

export interface CategoryLegendSection {
  readonly kind: 'categories'
  readonly id: string
  readonly title: string
  // Every category. The legend lists the first `limit`, LEGEND_CATEGORY_LIMIT
  // by default.
  readonly items: readonly CategoryLegendItem[]
  readonly limit?: number | undefined
  // What the counts count; cells by default.
  readonly noun?: { readonly singular: string; readonly plural: string } | undefined
  // Categories not in items, added to "+n more".
  readonly moreCount?: number | undefined
  // Where the rest are listed; "Cells › Clusters" by default.
  readonly moreWhere?: string | undefined
  // Alt- or Shift-click, or Enter, on an eye shows only that category.
  readonly showOnly?: boolean | undefined
}

export type PythonLegendSwatch =
  | { readonly kind: 'color'; readonly color: string }
  // A highlight's ring.
  | { readonly kind: 'ring'; readonly color: string }
  | {
      readonly kind: 'ramp'
      // CSS gradient, low on the left.
      readonly gradient: string
      readonly min: string
      readonly max: string
    }
  // The cells show() keeps.
  | { readonly kind: 'shown' }

export interface PythonLegendItem {
  readonly id: string
  readonly label: string
  readonly count: number
  readonly swatch: PythonLegendSwatch
}

// The Python console's layers (plan 29-D8), each with a button to clear it.
export interface PythonLegendSection {
  readonly kind: 'python'
  readonly id: string
  readonly title: string
  readonly items: readonly PythonLegendItem[]
  // What happens to the cells no layer colours.
  readonly detail?: string | undefined
  readonly noun: { readonly singular: string; readonly plural: string }
}

// A line in place of a scale, such as what to do when the colour mode has
// nothing to show (a11y-ui review ISS-147). Not printed in a screenshot,
// unless `printed`: a fact the figure needs, such as a 3D stack's depth
// stretch (ISS-137).
export interface NoteLegendSection {
  readonly kind: 'note'
  readonly id: string
  readonly text: string
  readonly printed?: boolean | undefined
}

export type ViewerLegendSection =
  | ContinuousLegendSection
  | CategoryLegendSection
  | PythonLegendSection
  | NoteLegendSection

export const LEGEND_CATEGORY_LIMIT = 12

// Classes largest first, then by name, as Cells › Clusters lists them, so the
// legend and the panel agree and the legend's first 12 are the largest
// (a11y-ui review ISS-142).
export function largestFirst<Item extends Pick<CategoryLegendItem, 'label' | 'count'>>(
  items: readonly Item[],
): Item[] {
  return [...items].sort(
    (left, right) => right.count - left.count || left.label.localeCompare(right.label),
  )
}
