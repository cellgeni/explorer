import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { Button, Checkbox, NumberField, Segmented } from '../../components/ui'
import { focusFirst } from '../../components/ui/useDismiss'
import { useKeepFocus } from '../../components/ui/useKeepFocus'
import { formatBytes } from '../store-structure/storeStructureModel'
import type { ScreenshotModel } from './screenshotModel'
import type { ScreenshotBackground, ScreenshotInclude } from './screenshotOverlay'
import {
  DEFAULT_SCREENSHOT_DPI,
  DEFAULT_SCREENSHOT_SCALE,
  formatUnitsPerPixel,
  SCREENSHOT_ASK_BYTES,
  SCREENSHOT_SCALES,
  screenshotChannelRead,
  screenshotGrid,
  screenshotNotes,
  screenshotPixelSize,
  screenshotPrintSize,
  screenshotSizeLimitReason,
  screenshotUnitsPerPixel,
  type ScreenshotScale,
} from './screenshotPlan'
import { screenshotAnnouncement, screenshotProgressText } from './screenshotRunner'
import { isOrbitSnapshot, sceneMainView, type ScreenshotScene } from './screenshotScene'

const BACKGROUNDS: readonly {
  readonly value: ScreenshotBackground
  readonly label: string
  readonly title: string
}[] = [
  { value: 'canvas', label: 'Canvas', title: 'Black, as on screen' },
  { value: 'white', label: 'White', title: 'White, with white boxes and dark text' },
  {
    value: 'transparent',
    label: 'Transparent',
    title: 'No background: the image and the cells over nothing',
  },
]

const INCLUDE: readonly {
  readonly key: keyof ScreenshotInclude
  readonly label: string
  readonly title: string
}[] = [
  {
    key: 'scaleBar',
    label: 'Scale bar',
    title: 'Draw the scale bar at the bottom right',
  },
  { key: 'legend', label: 'Legend', title: 'Draw the legend at the bottom left' },
  { key: 'axes', label: 'Axes', title: 'Draw the rulers along the top and left edges' },
  {
    key: 'selections',
    label: 'Selections',
    title: 'Draw the outlines of the saved and active selections',
  },
  {
    key: 'measurement',
    label: 'Measurement',
    title: 'Draw the line drawn with the Measure tool, and its length',
  },
]
// With panels beside the main view.
const NAMES_OPTION = {
  key: 'names',
  label: 'Names',
  title: 'Draw each viewer’s name at its top, as its header shows it',
} as const
// The Screenshot popover's form (ScreenshotButton.tsx), mounted while the
// popover is open, so the view is read when it opens.
export function ScreenshotPanel({
  screenshot,
}: {
  readonly screenshot: ScreenshotModel
}) {
  const { runner } = screenshot
  const state = useSyncExternalStore(runner.subscribe, runner.getState)
  const [preview] = useState(() => runner.preview())
  const [scale, setScale] = useState<ScreenshotScale>(() =>
    preview === null ? DEFAULT_SCREENSHOT_SCALE : largestScaleWithin(preview),
  )
  const [dpi, setDpi] = useState(DEFAULT_SCREENSHOT_DPI)
  const [include, setInclude] = useState<ScreenshotInclude>(screenshot.include)
  const [background, setBackground] = useState<ScreenshotBackground>('canvas')
  const [askingToRead, setAskingToRead] = useState(false)
  const read = useImageReadEstimate(preview, scale)
  const firstRowRef = useRef<HTMLDivElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  // Save PNG turns itself off while the screenshot runs: focus goes to its
  // Cancel, and back to Save PNG when the run ends (a11y-ui review ISS-091).
  const keepFocus = useKeepFocus(() => cancelRef.current)
  // The first time the popover opens, this form arrives after the popover
  // has focused itself, as it had nothing else to focus: focus moves on to
  // the form's first control (a11y-ui review ISS-097).
  useLayoutEffect(() => {
    const popover = firstRowRef.current?.closest<HTMLElement>('.ui-popover')
    if (popover != null && document.activeElement === popover) focusFirst(popover)
  }, [])
  // "Saved {file}" is of the save that just ended: closed, the popover
  // forgets it, so it does not stand for the next view (a11y-ui review
  // ISS-139).
  useEffect(
    () => () => {
      if (runner.getState().status === 'saved') runner.dismiss()
    },
    [runner],
  )

  if (preview === null) {
    return (
      <p className="shell-screenshot-note">
        The view has not drawn yet. Open the popover again once it has.
      </p>
    )
  }

  const { frame } = preview
  const shownMain = sceneMainView(preview).snapshot
  // The 2D main view; null under a 3D view, which has no one pixel size.
  const main = isOrbitSnapshot(shownMain) ? null : shownMain
  const withPanels = preview.views.length > 1
  const anyMap = preview.views.some(({ snapshot }) => !isOrbitSnapshot(snapshot))
  const size = screenshotPixelSize(frame, scale)
  const running = state.status === 'running'
  // A Measure line, in the main view or a panel.
  const measured = preview.views.some(
    ({ snapshot }) => !isOrbitSnapshot(snapshot) && snapshot.overlays.measurement != null,
  )
  // A 3D view's marks are its legend: the scale bar is the 2D viewers', the
  // axes and selections the 2D main view's, and the Measurement where a line
  // is drawn.
  const includeOptions = [
    ...INCLUDE.filter((option) =>
      option.key === 'legend'
        ? true
        : option.key === 'scaleBar'
          ? anyMap
          : option.key === 'measurement'
            ? measured
            : main !== null,
    ),
    ...(withPanels ? [NAMES_OPTION] : []),
  ]
  const notes = screenshotNotes({
    // The expression and transcripts notes are of the 2D main view.
    cells: main?.cells ?? null,
    expressionSampled: main !== null && screenshot.expressionSampled,
    transcriptsAsDensity: main !== null && screenshot.transcriptsAsDensity,
    loadingLabels: [...screenshot.loadingLabels, ...preview.loadingNames],
    unscaledNames: include.scaleBar ? preview.unscaledNames : [],
  })
  // Panels at another zoom, or in another unit, have pixels of another size.
  const otherPixelSize =
    main !== null &&
    preview.views.some(
      ({ snapshot }) =>
        !isOrbitSnapshot(snapshot) &&
        (snapshot.viewState.zoom !== main.viewState.zoom ||
          snapshot.unitLabel !== main.unitLabel),
    )
  const needsAsk = read.bytes !== null && read.bytes > SCREENSHOT_ASK_BYTES
  const save = () => {
    if (needsAsk && !askingToRead) {
      setAskingToRead(true)
      return
    }
    setAskingToRead(false)
    keepFocus()
    runner.start({ scale, dpi, include, background }, screenshot.file)
  }

  return (
    <>
      <div ref={firstRowRef} className="shell-screenshot-row">
        <span className="ui-field-label">Scale</span>
        <Segmented
          title="How many PNG pixels each pixel on screen becomes"
          label="Scale"
          value={String(scale) as `${ScreenshotScale}`}
          disabled={running}
          options={SCREENSHOT_SCALES.map((option) => {
            const reason = screenshotSizeLimitReason(screenshotPixelSize(frame, option))
            return {
              value: String(option) as `${ScreenshotScale}`,
              label: `${option.toString()}×`,
              title:
                reason === null
                  ? `${option.toString()} times the size on screen`
                  : `${reason}: too large to draw`,
              disabled: reason !== null,
            }
          })}
          onChange={(value) => {
            setScale(Number(value) as ScreenshotScale)
            setAskingToRead(false)
          }}
        />
      </div>
      <p className="shell-screenshot-size">
        {[
          `${size.width.toLocaleString()} × ${size.height.toLocaleString()} px`,
          ...(main === null
            ? []
            : [
                `${formatUnitsPerPixel(screenshotUnitsPerPixel(main.viewState.zoom, scale))} ${
                  main.unitLabel
                } per pixel${otherPixelSize ? ' in the main view' : ''}`,
              ]),
          screenshotPrintSize(size, dpi),
        ].join(' · ')}
      </p>
      <NumberField
        title="Dots per inch, written into the PNG; the pixels stay the same"
        label="DPI"
        value={dpi}
        min={30}
        max={2400}
        step={1}
        disabled={running}
        onChange={(value) => {
          setDpi(Math.round(value))
        }}
        className="ui-field--inline"
      />
      <fieldset className="shell-screenshot-include" disabled={running}>
        <legend className="ui-field-label">Include</legend>
        {includeOptions.map((option) => (
          <Checkbox
            key={option.key}
            title={option.title}
            label={option.label}
            checked={include[option.key]}
            onChange={(checked) => {
              setInclude((current) => ({ ...current, [option.key]: checked }))
            }}
          />
        ))}
      </fieldset>
      <div className="shell-screenshot-row is-stacked">
        <span className="ui-field-label">Background</span>
        <Segmented
          title="What the PNG has under the image and the cells"
          label="Background"
          value={background}
          disabled={running}
          options={BACKGROUNDS}
          onChange={setBackground}
        />
      </div>
      {read.tiles === 0 ? null : (
        <p className="shell-screenshot-note">
          {`Reads ${read.tiles.toLocaleString()} image ${read.tiles === 1 ? 'tile' : 'tiles'}${
            read.bytes === null ? '' : ` (${formatBytes(read.bytes)})`
          }.`}
        </p>
      )}
      {notes.length === 0 ? null : (
        <ul className="shell-screenshot-notes">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {/* One status line from the start, whose text changes, so each change
          is announced (a11y-ui review ISS-092). */}
      <p className="visually-hidden" role="status">
        {screenshotAnnouncement(state)}
      </p>
      <ScreenshotStatus
        state={state}
        cancelRef={cancelRef}
        saveRef={saveRef}
        onCancel={() => {
          runner.cancel()
        }}
        onRetry={() => {
          runner.retry()
        }}
      />
      {askingToRead && read.bytes !== null && !running ? (
        <p className="shell-screenshot-ask" role="alert">
          {`This reads ${formatBytes(read.bytes)} of image tiles, which can take minutes on a slow host.`}
        </p>
      ) : null}
      <div className="shell-screenshot-actions">
        {askingToRead && !running ? (
          <Button
            title="Keep the options and do not save"
            variant="ghost"
            onClick={() => {
              setAskingToRead(false)
            }}
          >
            Back
          </Button>
        ) : null}
        <Button
          ref={saveRef}
          title={`Save ${screenshot.file.fileName}`}
          variant="primary"
          disabled={running || screenshotSizeLimitReason(size) !== null}
          onClick={save}
        >
          {askingToRead && read.bytes !== null
            ? `Read ${formatBytes(read.bytes)} and save`
            : 'Save PNG'}
        </Button>
      </div>
    </>
  )
}

function ScreenshotStatus({
  state,
  cancelRef,
  saveRef,
  onCancel,
  onRetry,
}: {
  readonly state: ReturnType<ScreenshotModel['runner']['getState']>
  readonly cancelRef: RefObject<HTMLButtonElement | null>
  readonly saveRef: RefObject<HTMLButtonElement | null>
  readonly onCancel: () => void
  readonly onRetry: () => void
}) {
  if (state.status === 'running') {
    return (
      <ScreenshotProgress
        progress={state.progress}
        cancelRef={cancelRef}
        saveRef={saveRef}
        onCancel={onCancel}
      />
    )
  }

  if (state.status === 'error') {
    return (
      <div className="shell-screenshot-error">
        <p role="alert">{`The screenshot failed. ${state.message}`}</p>
        {state.retryable ? (
          <Button
            title="Read the image again and save the screenshot"
            variant="ghost"
            onClick={onRetry}
          >
            Retry
          </Button>
        ) : null}
      </div>
    )
  }

  if (state.status === 'saved') {
    return (
      <p className="shell-screenshot-note shell-screenshot-saved">{`Saved ${state.fileName}.`}</p>
    )
  }

  return null
}

// The run's progress and its Cancel, there while the screenshot runs. Cancel
// goes as the run ends or is cancelled: focus on it moves back to Save PNG
// (a11y-ui review ISS-091). A layout cleanup runs while it is still in the
// page.
function ScreenshotProgress({
  progress,
  cancelRef,
  saveRef,
  onCancel,
}: {
  readonly progress: Extract<
    ReturnType<ScreenshotModel['runner']['getState']>,
    { readonly status: 'running' }
  >['progress']
  readonly cancelRef: RefObject<HTMLButtonElement | null>
  readonly saveRef: RefObject<HTMLButtonElement | null>
  readonly onCancel: () => void
}) {
  useLayoutEffect(() => {
    const cancel = cancelRef.current
    const save = saveRef.current
    return () => {
      if (cancel === null || document.activeElement !== cancel) return
      window.setTimeout(() => {
        const active = document.activeElement
        if (active === null || active === document.body) save?.focus()
      }, 0)
    }
  }, [cancelRef, saveRef])

  return (
    <div className="shell-screenshot-progress">
      <progress
        max={1}
        value={progress === null ? 0 : progress.done / Math.max(1, progress.total)}
        aria-label="Screenshot progress"
      />
      <span>{screenshotProgressText(progress)}</span>
      <Button
        ref={cancelRef}
        title="Stop the screenshot"
        variant="ghost"
        onClick={onCancel}
      >
        Cancel
      </Button>
    </div>
  )
}

// D3: 2× to start, or the largest scale under the size limit below it.
function largestScaleWithin({ frame }: ScreenshotScene): ScreenshotScale {
  const fits = SCREENSHOT_SCALES.filter(
    (scale) =>
      scale <= DEFAULT_SCREENSHOT_SCALE &&
      screenshotSizeLimitReason(screenshotPixelSize(frame, scale)) === null,
  )
  return fits.at(-1) ?? 1
}

interface ImageReadEstimate {
  // Reads of every tile of the frame, a tile under two of them counted twice.
  readonly tiles: number
  // The bytes of the image's tiles, where the file's tile index says.
  readonly bytes: number | null
}

// D4: the tiles the screenshot reads at a scale, over every viewer, and
// their size from the TIFF tile index where there is one.
function useImageReadEstimate(
  preview: ScreenshotScene | null,
  scale: ScreenshotScale,
): ImageReadEstimate {
  const tiles = imageReads(preview, scale).reduce(
    (count, { read }) => count + read.reads,
    0,
  )
  const [bytes, setBytes] = useState<{
    readonly scale: ScreenshotScale
    readonly bytes: number | null
  } | null>(null)

  useEffect(() => {
    if (preview === null) return
    const controller = new AbortController()

    void Promise.all(
      imageReads(preview, scale).map(
        ({ loader, read }) =>
          loader.tileReadBytes?.(read.level, read.frameTiles, controller.signal) ??
          Promise.resolve(null),
      ),
    ).then(
      (sizes) => {
        if (controller.signal.aborted) return
        setBytes({
          scale,
          bytes:
            sizes.length === 0 || sizes.some((size) => size === null)
              ? null
              : sizes.reduce<number>((total, size) => total + (size ?? 0), 0),
        })
      },
      () => {
        if (!controller.signal.aborted) setBytes({ scale, bytes: null })
      },
    )

    return () => {
      controller.abort()
    }
  }, [preview, scale])

  return { tiles, bytes: bytes?.scale === scale ? bytes.bytes : null }
}

// Each channel's read in each viewer.
function imageReads(preview: ScreenshotScene | null, scale: ScreenshotScale) {
  return (preview?.views ?? []).flatMap(({ snapshot, frame }) => {
    // A 3D view draws the volume it has read.
    if (isOrbitSnapshot(snapshot)) return []
    const grid = screenshotGrid(frame, scale)
    return snapshot.image.channels.map((channel) => ({
      loader: channel.loader,
      read: screenshotChannelRead(channel.loader, snapshot.viewState, frame, grid, scale),
    }))
  })
}
