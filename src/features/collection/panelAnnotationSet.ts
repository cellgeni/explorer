import {
  largestFirst,
  type CategoryLegendSection,
  type ViewerLegendSection,
} from '../../components/viewerLegendTypes'
import type { AnnotationGroupOption } from '../../data/annotation'
import type { CollectionBarAnnotations } from './CollectionBar'
import type { PreviewClasses } from './collectionPreviewData'

// A panel's cells coloured by an annotation set of its own (plan 30-D10):
// niche beside cell state, in the same section or in two. The main view's
// sets are offered, as a collection's sections share their columns; a section
// without the set says so. The classes take the colours their dataset stores,
// else the palette's, one per class in every panel showing the set. A class
// hidden from a panel's legend is drawn grey there, as the main view's are;
// the link keeps the set, not the hidden classes.

// A class without a colour, as the 3D stack's legend shows one.
const NO_CLASS_COLOR = '#8a867c'

// The set a panel colours its cells by itself: null to colour them as the
// main view does, which it also does when the main view colours them by the
// same set.
export function panelOwnSet(
  annotationSet: string | null,
  main: Pick<CollectionBarAnnotations, 'groupId'> | null,
): string | null {
  return annotationSet !== null && annotationSet !== main?.groupId ? annotationSet : null
}

// A set's name as the main view lists it, else its ID (a link's set the open
// dataset does not have).
export function annotationSetLabel(
  sets: readonly Pick<AnnotationGroupOption, 'id' | 'label'>[],
  id: string,
): string {
  return sets.find((set) => set.id === id)?.label ?? id
}

// A panel's legend: its own set's classes, in their colours, each with its
// cells in the section. None without an own set, or until it is read.
export function panelClassesLegend(
  annotations: CollectionBarAnnotations | null,
  classes: PreviewClasses | null,
): readonly ViewerLegendSection[] {
  if (annotations === null || classes === null || classes.classes.length === 0) {
    return []
  }

  const prefix = `${annotations.label}: `
  const section: CategoryLegendSection = {
    kind: 'categories',
    id: 'cells',
    title: annotations.label,
    items: largestFirst(
      classes.classes.map(({ id, label, color, cellCount }) => ({
        id,
        label: label.startsWith(prefix) ? label.slice(prefix.length) : label,
        color: annotations.colors[id] ?? color ?? NO_CLASS_COLOR,
        count: cellCount,
        visible: !annotations.hiddenIds.has(id),
      })),
    ),
    // Every class: the panel lists them nowhere else. Its legend scrolls.
    limit: classes.classes.length,
    showOnly: true,
  }

  return [section]
}

// The classes hidden after a legend eye is clicked: one shown or hidden, or,
// with `only`, every other one hidden, and all shown again when it already
// was the only one shown. As the main view's legend.
export function panelHiddenClasses(
  hidden: ReadonlySet<string>,
  classes: PreviewClasses | null,
  id: string,
  visible: boolean,
  only = false,
): ReadonlySet<string> {
  if (only) {
    const others = (classes?.classes ?? [])
      .map((item) => item.id)
      .filter((other) => other !== id)

    return !hidden.has(id) && others.every((other) => hidden.has(other))
      ? new Set()
      : new Set(others)
  }

  const next = new Set(hidden)
  if (visible) next.delete(id)
  else next.add(id)
  return next
}
