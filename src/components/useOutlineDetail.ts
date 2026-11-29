import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  cellBoundaryLayerGeometryWithRings,
  cellBoundaryRings,
  cellBoundaryVertexCount,
  EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY,
  simplifyCellBoundaryLayerGeometry,
} from '../rendering/cellBoundaryRenderer'
import type { CellBoundaryLayerGeometry } from '../rendering/deckLayerTypes'
import {
  OUTLINE_DETAIL_MIN_VERTICES,
  outlineDetailLevel,
  outlineDetailTolerance,
} from '../rendering/outlineDetail'
import {
  sharedOutlineDetailSession,
  type OutlineDetailSession,
} from '../rendering/outlineDetailSession'

// The outlines to draw at a zoom: as read, or, for a large set with detail on,
// simplified to the screen in a worker once per half zoom level. Until the
// worker answers for a new set or level, the outlines drawn before stay, so a
// pan or zoom never blanks them; the colours, styles and picks follow the
// outlines drawn, whose IDs they are keyed by.
export function useOutlineDetail(
  geometry: CellBoundaryLayerGeometry,
  zoom: number,
  enabled: boolean,
  session: () => OutlineDetailSession = sharedOutlineDetailSession,
): CellBoundaryLayerGeometry {
  const simplified =
    enabled && cellBoundaryVertexCount(geometry) >= OUTLINE_DETAIL_MIN_VERTICES
  const level = outlineDetailLevel(zoom)
  const [store] = useState(() => new OutlineDetailStore(session))
  const shown = useSyncExternalStore(store.subscribe, store.getSnapshot)

  useEffect(() => {
    if (simplified) {
      store.want(geometry, level)
    } else {
      store.showAsRead(geometry)
    }
  }, [geometry, level, simplified, store])
  useEffect(
    () => () => {
      store.release()
    },
    [store],
  )

  return simplified ? shown : geometry
}

// The outlines of a screenshot taken at `pixelRatio` pixels a CSS pixel:
// simplified on this thread for its pixels when the view draws them
// simplified, or as read.
export function outlineGeometryForPixels(
  read: CellBoundaryLayerGeometry,
  drawn: CellBoundaryLayerGeometry,
  zoom: number,
  pixelRatio: number,
): CellBoundaryLayerGeometry {
  return drawn === read
    ? read
    : simplifyCellBoundaryLayerGeometry(
        read,
        outlineDetailTolerance(outlineDetailLevel(zoom), pixelRatio),
      )
}

// Levels kept per set, so zooming back and forth asks the worker for none.
const LEVELS_KEPT = 4

interface DetailRequest {
  readonly geometry: CellBoundaryLayerGeometry
  readonly level: number
}

// One outline layer's simplified sets: one request in flight, for the level
// last wanted, and the worker holding one set's rings.
export class OutlineDetailStore {
  private shown = EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY
  private readonly listeners = new Set<() => void>()
  private wanted: DetailRequest | null = null
  private inFlight: DetailRequest | null = null
  private held: CellBoundaryLayerGeometry | null = null
  private readonly levels = new WeakMap<
    CellBoundaryLayerGeometry,
    Map<number, CellBoundaryLayerGeometry>
  >()

  constructor(private readonly session: () => OutlineDetailSession) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getSnapshot = (): CellBoundaryLayerGeometry => this.shown

  // A set drawn as read: what shows while the next large set is simplified.
  showAsRead(geometry: CellBoundaryLayerGeometry): void {
    this.wanted = null
    this.shown = geometry
    this.releaseHeld()
  }

  want(geometry: CellBoundaryLayerGeometry, level: number): void {
    this.wanted = { geometry, level }
    const ready = this.levels.get(geometry)?.get(level)

    if (ready !== undefined) {
      this.show(ready)
      return
    }

    this.requestWanted()
  }

  // The worker forgets the set held; a later request sends it again.
  release(): void {
    this.wanted = null
    this.releaseHeld()
  }

  private requestWanted(): void {
    const wanted = this.wanted
    if (this.inFlight !== null || wanted === null) return
    const { geometry, level } = wanted
    const ready = this.levels.get(geometry)?.get(level)

    if (ready !== undefined) {
      this.show(ready)
      return
    }

    if (this.held !== geometry) {
      this.releaseHeld()
      this.held = geometry
    }

    this.inFlight = wanted
    this.session()
      .simplify(cellBoundaryRings(geometry), outlineDetailTolerance(level))
      .then(
        (rings) => {
          this.inFlight = null
          const simplified = cellBoundaryLayerGeometryWithRings(geometry, rings)
          this.keep(geometry, level, simplified)

          // A set no longer wanted is dropped; one wanted at another level
          // shows this level until that one is ready.
          if (this.wanted?.geometry === geometry) {
            this.show(simplified)
          }
          this.requestWanted()
        },
        () => {
          this.inFlight = null

          // The set as read rather than nothing, and no retry of the same.
          if (this.wanted?.geometry === geometry && this.wanted.level === level) {
            this.show(geometry)
            this.wanted = null
          }
          this.requestWanted()
        },
      )
  }

  private keep(
    geometry: CellBoundaryLayerGeometry,
    level: number,
    simplified: CellBoundaryLayerGeometry,
  ): void {
    let levels = this.levels.get(geometry)

    if (levels === undefined) {
      levels = new Map()
      this.levels.set(geometry, levels)
    }

    levels.set(level, simplified)

    for (const oldest of levels.keys()) {
      if (levels.size <= LEVELS_KEPT) break
      levels.delete(oldest)
    }
  }

  private show(geometry: CellBoundaryLayerGeometry): void {
    if (this.shown === geometry) return
    this.shown = geometry
    for (const listener of this.listeners) listener()
  }

  private releaseHeld(): void {
    if (this.held === null) return
    this.session().release(cellBoundaryRings(this.held))
    this.held = null
  }
}
