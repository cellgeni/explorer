import { saveBlob } from '../app-shell/appRuntimeModel'
import { isAbortError } from '../../utils/abort'
import { ScreenshotImageError } from './screenshotImage'
import {
  drawScreenshot,
  type DrawScreenshotOptions,
  type ScreenshotFileInfo,
  type ScreenshotOptions,
  type ScreenshotProgress,
  type ScreenshotSnapshot,
} from './screenshotRun'
import {
  screenshotScene,
  type ScreenshotOrbitSnapshot,
  type ScreenshotPanelSnapshot,
  type ScreenshotScene,
} from './screenshotScene'

// Runs screenshots (plan 27, task G), one at a time. App makes one runner
// and hands it to ViewerCore, which connects the snapshot of its view, to the
// panels beside it and the 3D views over it, which connect theirs, and to the
// top bar's popover, which starts, cancels and retries it. The snapshots and
// the PNG stay in the runner's fields, out of React props.

export type ScreenshotRunState =
  | { readonly status: 'idle' }
  | { readonly status: 'running'; readonly progress: ScreenshotProgress | null }
  | {
      readonly status: 'error'
      readonly message: string
      // A tile that could not be read: Retry reads it again.
      readonly retryable: boolean
    }
  | { readonly status: 'saved'; readonly fileName: string }

export type ScreenshotSource = () => ScreenshotSnapshot | null
// A panel beside the main view; null until it has been measured.
export type ScreenshotPanelSource = () => ScreenshotPanelSnapshot | null
// A 3D view over the main view, or over every viewer; null until measured.
export type ScreenshotCoverSource = () => ScreenshotOrbitSnapshot | null

const IDLE: ScreenshotRunState = { status: 'idle' }
// The view has kept still this long before its snapshot is taken (27,
// step 1), as the render cap waits before it draws the settled view.
export const SCREENSHOT_SETTLE_MS = 200

interface ScreenshotRequest {
  readonly options: ScreenshotOptions
  readonly file: ScreenshotFileInfo
}

export interface ScreenshotRunnerOptions {
  readonly draw?: typeof drawScreenshot
  readonly drawOptions?: Omit<DrawScreenshotOptions, 'signal' | 'onProgress'>
  readonly save?: (fileName: string, blob: Blob) => void
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

export class ScreenshotRunner {
  private source: ScreenshotSource | null = null
  private readonly panelSources = new Set<ScreenshotPanelSource>()
  private readonly coverSources = new Set<ScreenshotCoverSource>()
  private state: ScreenshotRunState = IDLE
  private readonly listeners = new Set<() => void>()
  private controller: AbortController | null = null
  private lastRequest: ScreenshotRequest | null = null

  constructor(private readonly runnerOptions: ScreenshotRunnerOptions = {}) {}

  // ViewerCore's view; the returned function disconnects it.
  connect(source: ScreenshotSource): () => void {
    this.source = source
    this.notify()
    return () => {
      if (this.source !== source) return
      this.source = null
      this.cancel()
      this.notify()
    }
  }

  // A panel beside the main view, drawn with it; the returned function
  // disconnects it.
  connectPanel(source: ScreenshotPanelSource): () => void {
    this.panelSources.add(source)
    return () => {
      this.panelSources.delete(source)
    }
  }

  // A 3D view over the main view or every viewer, drawn in their place; the
  // returned function disconnects it.
  connectCover(source: ScreenshotCoverSource): () => void {
    this.coverSources.add(source)
    return () => {
      this.coverSources.delete(source)
    }
  }

  get connected(): boolean {
    return this.source !== null
  }

  // Every viewer as it is now, for the popover's size line and notes.
  preview(): ScreenshotScene | null {
    return this.scene(null)
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getState = (): ScreenshotRunState => this.state

  start(options: ScreenshotOptions, file: ScreenshotFileInfo): void {
    if (this.state.status === 'running') return
    this.lastRequest = { options, file }
    void this.run({ options, file })
  }

  // Starts the last screenshot again, with new tile caches.
  retry(): void {
    if (this.lastRequest === null || this.state.status === 'running') return
    void this.run(this.lastRequest)
  }

  cancel(): void {
    if (this.controller === null) return
    this.controller.abort()
    this.controller = null
    this.setState(IDLE)
  }

  // Clears a message once it has been read.
  dismiss(): void {
    if (this.state.status === 'error' || this.state.status === 'saved') {
      this.setState(IDLE)
    }
  }

  private async run(request: ScreenshotRequest): Promise<void> {
    const controller = new AbortController()
    this.controller = controller
    this.setState({ status: 'running', progress: null })
    const current = () => this.controller === controller

    try {
      const scene = await this.settledScene(controller.signal, request.file.datasetName)
      const blob = await (this.runnerOptions.draw ?? drawScreenshot)(
        scene,
        request.options,
        request.file,
        {
          ...this.runnerOptions.drawOptions,
          signal: controller.signal,
          onProgress: (progress) => {
            if (current()) this.setState({ status: 'running', progress })
          },
        },
      )
      if (!current()) return
      ;(this.runnerOptions.save ?? saveBlob)(request.file.fileName, blob)
      this.controller = null
      this.setState({ status: 'saved', fileName: request.file.fileName })
    } catch (error) {
      if (!current()) return
      this.controller = null
      if (isAbortError(error)) {
        this.setState(IDLE)
        return
      }
      this.setState({
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
        retryable: error instanceof ScreenshotImageError,
      })
    }
  }

  // The main view, or the 3D view over it, and the panels beside it, laid
  // out as on screen; or the 3D view over them all.
  private scene(mainName: string | null): ScreenshotScene | null {
    const covers = [...this.coverSources]
      .map((source) => source())
      .filter((cover): cover is ScreenshotOrbitSnapshot => cover !== null)
    const whole = covers.find((cover) => cover.covers === 'all')
    if (whole !== undefined) return screenshotScene(whole, [], null)

    const main = covers[0] ?? this.source?.() ?? null
    if (main === null) return null
    const panels = [...this.panelSources]
      .map((source) => source())
      .filter((panel): panel is ScreenshotPanelSnapshot => panel !== null)
    return screenshotScene(main, panels, mainName)
  }

  // Every viewer once all have kept still for SCREENSHOT_SETTLE_MS.
  private async settledScene(
    signal: AbortSignal,
    mainName: string | null,
  ): Promise<ScreenshotScene> {
    const now = this.runnerOptions.now ?? (() => performance.now())
    const sleep = this.runnerOptions.sleep ?? sleepMs

    for (;;) {
      signal.throwIfAborted()
      const scene = this.scene(mainName)
      if (scene === null) throw new Error('There is no view to save.')
      const wait = SCREENSHOT_SETTLE_MS - (now() - scene.viewChangedAt)
      if (wait <= 0) return scene
      await sleep(wait)
    }
  }

  private setState(state: ScreenshotRunState): void {
    this.state = state
    this.notify()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

// "Reading image tiles", "Drawing cells" or "Writing the PNG", for the
// loading list, which shows how far it has got beside it.
export function screenshotStageText(progress: ScreenshotProgress | null): string {
  if (progress === null) return 'Starting'
  return progress.stage === 'image'
    ? 'Reading image tiles'
    : progress.stage === 'cells'
      ? 'Drawing cells'
      : 'Writing the PNG'
}

// The stage and how far it has got, for the popover, in steps of `step`
// percent: 25 for what is announced, so a reader is not told every percent
// (a11y-ui review ISS-084).
export function screenshotProgressText(
  progress: ScreenshotProgress | null,
  step = 1,
): string {
  if (progress === null) return 'Starting'
  const percent = (progress.done / Math.max(1, progress.total)) * 100
  return `${screenshotStageText(progress)} · ${(Math.floor(percent / step) * step).toString()}%`
}

// What the popover's one status line says of the run: its progress in
// quarters, or the file it saved. A failure is an alert of its own
// (a11y-ui review ISS-092).
export function screenshotAnnouncement(state: ScreenshotRunState): string {
  if (state.status === 'running') {
    return `Screenshot: ${screenshotProgressText(state.progress, 25)}`
  }
  return state.status === 'saved' ? `Saved ${state.fileName}.` : ''
}
