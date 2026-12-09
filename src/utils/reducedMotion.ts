// Whether the reader asks for less motion: animated scrolls and camera moves
// jump instead (WCAG 2.3.3).
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}
