import { lazy } from 'react'
import { LazyPanel } from '../../components/LazyPanel'
import { CameraIcon, Popover } from '../../components/ui'
import type { ScreenshotModel } from './screenshotModel'

const TITLE = 'Save the spatial view as a high-resolution PNG'

// The popover's form loads the first time it opens, not with the app (O21),
// or as the pointer or focus comes to the button, so that it is there when
// the popover opens (a11y-ui review ISS-097).
let panelModule: Promise<typeof import('./ScreenshotPanel')> | undefined
function loadScreenshotPanel(): Promise<typeof import('./ScreenshotPanel')> {
  panelModule ??= import('./ScreenshotPanel')
  return panelModule
}
const ScreenshotPanel = lazy(async () => {
  const module = await loadScreenshotPanel()
  return { default: module.ScreenshotPanel }
})

// Screenshot in the top bar (plan 27-D1), beside Share: a popover with the
// scale, what to include and the background, and Save PNG. A screenshot keeps
// running when the popover closes; the loading list shows it too.
export function ScreenshotButton({
  screenshot,
  iconOnly,
}: {
  readonly screenshot: ScreenshotModel
  readonly iconOnly: boolean
}) {
  return (
    <span
      className="shell-screenshot-anchor"
      onPointerEnter={() => {
        void loadScreenshotPanel()
      }}
      onFocus={() => {
        void loadScreenshotPanel()
      }}
    >
      <Popover
        title={TITLE}
        label="Screenshot"
        iconTrigger={iconOnly}
        triggerLabel="Screenshot"
        align="end"
        disabled={!screenshot.available}
        trigger={
          <>
            <CameraIcon />
            {iconOnly ? null : <span className="shell-screenshot-label">Screenshot</span>}
          </>
        }
        triggerClassName={iconOnly ? 'ui-icon-button' : 'shell-screenshot-trigger'}
        className="shell-screenshot"
      >
        <LazyPanel label="Screenshot">
          <ScreenshotPanel screenshot={screenshot} />
        </LazyPanel>
      </Popover>
    </span>
  )
}
