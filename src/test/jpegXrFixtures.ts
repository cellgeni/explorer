// The JPEG XR images in src/test/fixtures/jpegxr (see make_fixtures.py
// there), 45 × 37 pixels, and their source samples, red first.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const JPEG_XR_FIXTURE_WIDTH = 45
export const JPEG_XR_FIXTURE_HEIGHT = 37

export function jpegXrFixture(name: string): Uint8Array {
  return new Uint8Array(
    readFileSync(join(process.cwd(), 'src/test/fixtures/jpegxr', name)),
  )
}
