import { describe, expect, it } from 'vitest'
import { screenshotFileInfo } from './screenshotModel'

describe('screenshotFileInfo', () => {
  it('names the file after the dataset, or after the collection it shows', () => {
    const url = 'https://example.test/sections/section-1.h5ad'

    expect(
      screenshotFileInfo(url, null, null, 'Section 1', null, 'Explorer').fileName,
    ).toBe('section-1-screenshot.png')
    // a11y-ui review ISS-096: the 3D section stack shows the collection.
    expect(
      screenshotFileInfo(url, null, null, 'Section 1', 'Liver sections', 'Explorer')
        .fileName,
    ).toBe('liver-sections-screenshot.png')
  })
})
