import {
  useEffect,
  useEffectEvent,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import {
  BoxSelectIcon,
  Button,
  ChevronDownIcon,
  EmbeddingIcon,
  HelpIcon,
  IconButton,
  InfoIcon,
  Kbd,
  LassoIcon,
  LensIcon,
  LinkIcon,
  PanelsIcon,
  PanIcon,
  PlotsIcon,
  Popover,
  QueryIcon,
  PythonIcon,
  RulerIcon,
  SettingsIcon,
  Slider,
  Switch,
  Tooltip,
} from '../../components/ui'
import { withMicrometers } from '../../data/units'
import { ScreenshotButton } from '../screenshot/ScreenshotButton'
import { isTextEntryTarget } from '../../components/ui/textEntry'
import type { ActiveTool } from '../app-shell/activeToolModel'
import {
  BoundaryLimitField,
  OpenDatasetForm,
  SimplifyOutlinesSwitch,
} from '../sections/DatasetInfoBlocks'
import type { DatasetReader } from '../../datasets/datasetReader'
import type { DatasetInfoModel, OpenDatasetModel } from '../sections/datasetInfoModel'
import { useCopyLinkStatus } from '../sections/useCopyLinkStatus'
import {
  CoordinateUnitControl,
  AxesToggle,
  HoverTooltipsToggle,
  LegendToggle,
  MinimapToggle,
  MeasureToolOptions,
  NavigationToggle,
  ScaleBarToggle,
} from '../sections/ViewSettingsBlocks'
import type { ViewSettingsModel } from '../sections/viewSettingsModel'
import type { DatasetLibraryModel } from '../start/datasetLibraryModel'
import { ExampleGallery, RecentDatasetList } from '../start/StartScreen'
import { SavedDataSettings } from './SavedDataSettings'
import {
  buildCommit,
  buildRelease,
  HELP_LINKS,
  HOME_URL,
  type BuildCommit,
  type BuildRelease,
} from './docLinks'
import { isHelpKey, SHORTCUTS } from './shortcuts'
import { setSingleKeyShortcuts, useSingleKeyShortcuts } from './singleKeyShortcuts'
import type {
  DatasetSummary,
  MagicLensToolModel,
  PanelToggle,
  ToolGroupModel,
  TopBarModel,
} from './topBarModel'

const TOOL_ICONS: Readonly<Record<ActiveTool, ReactNode>> = {
  pan: <PanIcon />,
  box: <BoxSelectIcon />,
  lasso: <LassoIcon />,
  measure: <RulerIcon />,
  'magic-lens': <LensIcon />,
}

const PANEL_BUTTONS: Readonly<
  Record<
    PanelToggle['panel'],
    {
      readonly label: string
      readonly icon: ReactNode
      readonly showTitle: string
      readonly hideTitle: string
    }
  >
> = {
  embedding: {
    label: 'Embedding',
    icon: <EmbeddingIcon />,
    showTitle: 'Show the UMAP or t-SNE window',
    hideTitle: 'Hide the embedding window',
  },
  plots: {
    label: 'Plots',
    icon: <PlotsIcon />,
    showTitle: 'Show a dot plot of the selected genes by class',
    hideTitle: 'Hide the plots window',
  },
  query: {
    label: 'Query',
    icon: <QueryIcon />,
    showTitle: 'Find cells by their classes and values, in a table',
    hideTitle: 'Hide the cell query window',
  },
  python: {
    label: 'Python',
    icon: <PythonIcon />,
    showTitle: 'Choose and colour cells with Python code',
    hideTitle: 'Hide the Python console',
  },
}

function panelTitle(toggle: PanelToggle): string {
  const button = PANEL_BUTTONS[toggle.panel]
  return toggle.open ? button.hideTitle : button.showTitle
}

interface TopBarProps {
  readonly model: TopBarModel
  readonly info: DatasetInfoModel
  readonly library: DatasetLibraryModel
  readonly settings: ViewSettingsModel
  readonly infoOpen: boolean
  readonly onInfoOpenChange: (open: boolean) => void
  // The windows the dataset has: Embedding, Plots and Cell Query.
  readonly panels?: readonly PanelToggle[] | undefined
  // Under 860 px the tools and the window toggles fold into menus and Share
  // drops its label (15.2-I).
  readonly narrow?: boolean | undefined
}

// The top bar (plan 15.2-B): the dataset, its
// summary and ⓘ on the left, the tools in the middle, and the window
// toggles, Share, Help and Settings on the right.
export function TopBar({
  model,
  info,
  library,
  settings,
  infoOpen,
  onInfoOpenChange,
  panels = [],
  narrow = false,
}: TopBarProps) {
  return (
    <header className="shell-top-bar">
      <div className="shell-top-bar-start">
        {/* The page's one h1 (15.5-D); under 860 px it is read, not shown,
            so it is no link there: a hidden link would still take focus. */}
        <h1 className="shell-brand">
          {narrow ? 'Explorer' : <a href={HOME_URL}>Explorer</a>}
        </h1>
        <DatasetMenu name={model.datasetName} open={info.open} library={library} />
        <SummaryChip summary={model.summary} />
        <InfoButton
          issueCount={info.diagnostics.errors.length}
          open={infoOpen}
          onOpenChange={onInfoOpenChange}
        />
      </div>
      <div className="shell-top-bar-tools">
        {narrow ? <ToolMenu tools={model.tools} /> : <ToolGroup tools={model.tools} />}
        {model.tools.active === 'measure' ? (
          <Popover
            title="Measure options"
            iconTrigger
            align="start"
            trigger={<ChevronDownIcon />}
            triggerClassName="ui-icon-button"
          >
            <MeasureToolOptions measure={settings.measure} />
          </Popover>
        ) : null}
        {model.magicLens === null ||
        (narrow && model.tools.active !== 'magic-lens') ? null : (
          <Popover
            title="Magic Lens options"
            iconTrigger
            align="start"
            trigger={<ChevronDownIcon />}
            triggerClassName="ui-icon-button"
            className="shell-lens-options"
          >
            <MagicLensOptions lens={model.magicLens} />
          </Popover>
        )}
      </div>
      <div className="shell-top-bar-end">
        {panels.length === 0 ? null : narrow ? (
          <PanelMenu panels={panels} />
        ) : (
          <PanelToggles panels={panels} />
        )}
        {model.screenshot === null ? null : (
          <ScreenshotButton screenshot={model.screenshot} iconOnly={narrow} />
        )}
        <ShareButton info={info} iconOnly={narrow} />
        <HelpMenu />
        <Popover
          title="Settings"
          iconTrigger
          align="end"
          trigger={<SettingsIcon />}
          triggerClassName="ui-icon-button"
          className="shell-settings"
        >
          <HoverTooltipsToggle settings={settings} />
          <LegendToggle settings={settings} />
          <MinimapToggle settings={settings} />
          <NavigationToggle settings={settings} />
          <ScaleBarToggle settings={settings} />
          <AxesToggle settings={settings} />
          <CoordinateUnitControl settings={settings} />
          <BoundaryLimitField open={info.open} />
          <SimplifyOutlinesSwitch open={info.open} />
          <Switch
            title="Show the deck.gl layer stack, budget and zoom level"
            label="Show debug info"
            checked={model.debugMode}
            onChange={model.onDebugModeChange}
          />
          <SingleKeyShortcutsSwitch />
          <SavedDataSettings />
        </Popover>
      </div>
    </header>
  )
}

// Settings' switch for the single-key shortcuts (WCAG 2.1.4).
function SingleKeyShortcutsSwitch() {
  const on = useSingleKeyShortcuts()

  return (
    <Switch
      title="Letters, F, \ and ? act anywhere but in a text field: the tool letters, Fit to view, hide or show the layers, and Help. Turn off if they clash with speech input or assistive technology"
      label="Single-key shortcuts"
      checked={on}
      onChange={setSingleKeyShortcuts}
    />
  )
}

// ⓘ, with a badge counting load issues, which the drawer's Diagnostics lists
// (15.2-F).
function InfoButton({
  issueCount,
  open,
  onOpenChange,
}: {
  readonly issueCount: number
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}) {
  const label =
    issueCount === 0
      ? 'Dataset info'
      : `Dataset info (${issueCount.toLocaleString()} ${issueCount === 1 ? 'issue' : 'issues'})`

  return (
    <span className="shell-info-button">
      <IconButton
        title={label}
        icon={<InfoIcon />}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          onOpenChange(!open)
        }}
      />
      {issueCount === 0 ? null : (
        <span className="shell-issue-badge" aria-hidden="true">
          {issueCount > 9 ? '9+' : issueCount}
        </span>
      )}
    </span>
  )
}

// The dataset name opens a menu to open another dataset, with recent
// datasets and the examples (15.3-A).
function DatasetMenu({
  name,
  open,
  library,
}: {
  readonly name: string | null
  readonly open: OpenDatasetModel
  readonly library: DatasetLibraryModel
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const openFromMenu = (url: string, reader?: DatasetReader | null) => {
    library.onOpen(url, reader)
    setMenuOpen(false)
  }
  const openCollectionFromMenu = (url: string) => {
    library.onOpenCollection(url)
    setMenuOpen(false)
  }

  return (
    <Popover
      title="Open dataset"
      open={menuOpen}
      onOpenChange={(nextOpen) => {
        setMenuOpen(nextOpen)
        if (nextOpen) library.onLoadExamples()
      }}
      triggerClassName="shell-dataset-name"
      className="shell-dataset-menu"
      trigger={
        <>
          {/* The whole name on hover, where the bar cuts it short (a11y-ui
              review ISS-159); the button keeps its "Open dataset" tip. */}
          <span title={name ?? undefined}>{name ?? 'Open a dataset'}</span>
          <ChevronDownIcon />
        </>
      }
    >
      <OpenDatasetForm
        boundaryLimit="advanced"
        open={{
          ...open,
          onSubmit: (event) => {
            open.onSubmit(event)
            setMenuOpen(false)
          },
          onBrowseStructure: (url) => {
            open.onBrowseStructure(url)
            setMenuOpen(false)
          },
          onBrowseFolder: (address) => {
            open.onBrowseFolder(address)
            setMenuOpen(false)
          },
          onBrowseLocalFile: (file) => {
            open.onBrowseLocalFile(file)
            setMenuOpen(false)
          },
        }}
      />
      {library.recent.length === 0 ? null : (
        // Not named regions: the start screen behind has its own Recent and
        // Examples (15.5-D). Headings start at h2 in a dialog.
        <section className="shell-dataset-menu-section">
          <h2>Recent</h2>
          <RecentDatasetList
            recent={library.recent}
            onOpen={openFromMenu}
            onRemove={library.onRemoveRecent}
          />
        </section>
      )}
      <section className="shell-dataset-menu-section">
        <h2>Examples</h2>
        <ExampleGallery
          library={{
            ...library,
            onOpen: openFromMenu,
            onOpenCollection: openCollectionFromMenu,
          }}
          variant="menu"
        />
      </section>
    </Popover>
  )
}

function SummaryChip({ summary }: { readonly summary: DatasetSummary }) {
  // A load that ends with nothing open, cancelled or failed, is said here,
  // where its "Opening" was, rather than going quiet (a11y-ui review
  // ISS-051); a failure's reason is in its own alert.
  const loadingName = summary.status === 'loading' ? summary.name : null
  const [loads, setLoads] = useState<{
    readonly loading: string | null
    readonly stopped: string | null
  }>({ loading: loadingName, stopped: null })
  if (loads.loading !== loadingName) {
    setLoads({
      loading: loadingName,
      stopped: loadingName === null && summary.status === 'empty' ? loads.loading : null,
    })
  }

  return (
    <span className="shell-summary" role="status">
      {summary.status === 'ready'
        ? summary.text
        : summary.status === 'loading'
          ? `Opening ${summary.name}…`
          : loads.stopped === null
            ? ''
            : `Stopped opening ${loads.stopped}`}
    </span>
  )
}

// One tool at a time (D8). A tool that cannot be used stays focusable, so its
// tooltip can say why.
// One tab stop, on the active tool; arrows, Home and End move between the
// tools, as the ARIA toolbar pattern has it (15.5-D).
export function ToolGroup({ tools }: { readonly tools: ToolGroupModel }) {
  const singleKeys = useSingleKeyShortcuts()

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button.shell-tool'),
    ]
    const index = buttons.findIndex((button) => button === event.target)
    if (index < 0) return

    const nextIndex =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? (index + 1) % buttons.length
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? (index - 1 + buttons.length) % buttons.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : undefined
    if (nextIndex === undefined) return

    event.preventDefault()
    buttons[nextIndex]?.focus()
  }

  return (
    <div
      className="shell-tools"
      role="toolbar"
      aria-label="Tools"
      onKeyDown={handleKeyDown}
    >
      {tools.options.map((option) => (
        <Tooltip
          key={option.tool}
          placement="bottom"
          title={
            option.reason === undefined
              ? option.label
              : `${option.label}: ${option.reason}`
          }
          detail={
            singleKeys ? (
              <Kbd title={`${option.label} shortcut`}>{option.shortcut}</Kbd>
            ) : undefined
          }
        >
          <button
            type="button"
            className="shell-tool"
            aria-label={option.label}
            aria-pressed={tools.active === option.tool}
            aria-disabled={option.disabled}
            aria-keyshortcuts={singleKeys ? option.shortcut : undefined}
            tabIndex={tools.active === option.tool ? 0 : -1}
            onClick={() => {
              tools.onSelect(option.tool)
            }}
          >
            {TOOL_ICONS[option.tool]}
          </button>
        </Tooltip>
      ))}
    </div>
  )
}

// The cursor lens's radius, and Summarise View, whose result opens in the
// Magic Lens card (D14).
function MagicLensOptions({ lens }: { readonly lens: MagicLensToolModel }) {
  return (
    <>
      <Slider
        title="Magic lens radius"
        label="Radius"
        min={10}
        max={500}
        step={10}
        value={lens.radiusMicrometers}
        formatValue={
          lens.formatRadius ?? ((value) => withMicrometers(value.toLocaleString()))
        }
        onChange={lens.onRadiusChange}
      />
      <Button
        title="Summarise the whole view with Magic Lens"
        disabled={!lens.canSummariseView}
        onClick={lens.onSummariseView}
      >
        Summarise View
      </Button>
    </>
  )
}

// The tools as a menu, for narrow screens: the trigger shows the active
// tool, and picking one closes the menu.
export function ToolMenu({ tools }: { readonly tools: ToolGroupModel }) {
  const [open, setOpen] = useState(false)
  const singleKeys = useSingleKeyShortcuts()
  const active = tools.options.find((option) => option.tool === tools.active)

  return (
    <Popover
      title="Tools"
      align="end"
      open={open}
      onOpenChange={setOpen}
      triggerClassName="shell-tool-menu-trigger"
      className="shell-tool-menu"
      trigger={
        <>
          {TOOL_ICONS[tools.active]}
          <span className="visually-hidden">Tools: {active?.label ?? 'Pan'}</span>
          <ChevronDownIcon />
        </>
      }
    >
      <div role="group" aria-label="Tools" className="shell-tool-menu-list">
        {tools.options.map((option) => (
          <button
            key={option.tool}
            type="button"
            className="shell-tool-menu-item"
            title={
              option.reason === undefined
                ? option.label
                : `${option.label}: ${option.reason}`
            }
            aria-pressed={tools.active === option.tool}
            aria-disabled={option.disabled}
            aria-keyshortcuts={singleKeys ? option.shortcut : undefined}
            onClick={() => {
              tools.onSelect(option.tool)
              if (!option.disabled) setOpen(false)
            }}
          >
            {TOOL_ICONS[option.tool]}
            <span>{option.label}</span>
            {option.reason === undefined ? null : (
              <small className="shell-tool-menu-reason">{option.reason}</small>
            )}
            {singleKeys ? (
              <Kbd title={`${option.label} shortcut`}>{option.shortcut}</Kbd>
            ) : null}
          </button>
        ))}
      </div>
    </Popover>
  )
}

// The Embedding, Plots and Cell Query windows, which open at the top right
// of the canvas, below these toggles. They are named in full where the bar
// has room, and show only their icons where it does not (shell.css).
function PanelToggles({ panels }: { readonly panels: readonly PanelToggle[] }) {
  return (
    <div className="shell-panel-toggles" role="group" aria-label="Panels">
      {panels.map((toggle) => (
        <Button
          key={toggle.panel}
          title={panelTitle(toggle)}
          variant="ghost"
          className="shell-panel-toggle"
          aria-pressed={toggle.open}
          onClick={() => {
            toggle.onOpenChange(!toggle.open)
          }}
        >
          {PANEL_BUTTONS[toggle.panel].icon}
          <span className="shell-panel-toggle-label">
            {PANEL_BUTTONS[toggle.panel].label}
          </span>
        </Button>
      ))}
    </div>
  )
}

// The window toggles as a menu, for narrow screens, where one window shows
// at a time; picking one closes the menu.
function PanelMenu({ panels }: { readonly panels: readonly PanelToggle[] }) {
  const [open, setOpen] = useState(false)

  return (
    <Popover
      title="Panels"
      align="end"
      open={open}
      onOpenChange={setOpen}
      triggerClassName="shell-tool-menu-trigger"
      className="shell-tool-menu"
      trigger={
        <>
          <PanelsIcon />
          <ChevronDownIcon />
        </>
      }
    >
      <div role="group" aria-label="Panels" className="shell-tool-menu-list">
        {panels.map((toggle) => (
          <button
            key={toggle.panel}
            type="button"
            className="shell-tool-menu-item"
            title={panelTitle(toggle)}
            aria-pressed={toggle.open}
            onClick={() => {
              toggle.onOpenChange(!toggle.open)
              setOpen(false)
            }}
          >
            {PANEL_BUTTONS[toggle.panel].icon}
            <span>{PANEL_BUTTONS[toggle.panel].label}</span>
          </button>
        ))}
      </div>
    </Popover>
  )
}

function ShareButton({
  info,
  iconOnly,
}: {
  readonly info: DatasetInfoModel
  readonly iconOnly: boolean
}) {
  const { copy, copies, message } = useCopyLinkStatus(info.share)
  const title = 'Copy a link that opens this dataset with the current view'

  return (
    <span className="shell-share">
      {iconOnly ? (
        <IconButton
          title={title}
          aria-label="Share"
          icon={<LinkIcon />}
          disabled={!info.share.canCopyLink}
          onClick={copy}
        />
      ) : (
        <Button
          title={title}
          variant="ghost"
          disabled={!info.share.canCopyLink}
          onClick={copy}
        >
          <LinkIcon />
          Share
        </Button>
      )}
      <span role="status" className="shell-share-status">
        {message === '' ? null : <span key={copies}>{message}</span>}
      </span>
    </span>
  )
}

// Help (15.3-B): the shortcuts and links to the guides. ? opens and closes
// it, except while typing.
function HelpMenu() {
  const [open, setOpen] = useState(false)
  const toggle = useEffectEvent(() => {
    setOpen((current) => !current)
  })

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || isTextEntryTarget(event.target)) {
        return
      }
      if (!isHelpKey(event)) return

      event.preventDefault()
      toggle()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  return (
    <Popover
      title="Help"
      iconTrigger
      align="end"
      open={open}
      onOpenChange={setOpen}
      trigger={<HelpIcon />}
      triggerClassName="ui-icon-button"
      className="shell-help"
    >
      <ShortcutList />
      <nav className="shell-help-links" aria-label="Guides">
        <h2>Guides</h2>
        <ul>
          {HELP_LINKS.map((link) => (
            <li key={link.href}>
              <a href={link.href} target="_blank" rel="noopener noreferrer">
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <BuildCommitNote />
    </Popover>
  )
}

export function BuildCommitNote({
  commit = buildCommit(),
  release = buildRelease(),
}: {
  readonly commit?: BuildCommit | null
  readonly release?: BuildRelease | null
}) {
  if (commit === null) return null

  return (
    <p className="shell-help-build">
      {release === null ? null : (
        <>
          Release{' '}
          <a href={release.href} target="_blank" rel="noopener noreferrer">
            {release.tag}
          </a>
          ,{' '}
        </>
      )}
      {release === null ? 'Build' : 'build'}{' '}
      <a href={commit.href} target="_blank" rel="noopener noreferrer">
        <code>{commit.short}</code>
      </a>
    </p>
  )
}

// The view's own keys need it focused; the others work anywhere but in a
// text field.
const SHORTCUT_GROUPS = [
  { group: 'Tools', heading: 'Tools', note: null },
  { group: 'View', heading: 'View', note: null },
  {
    group: 'Canvas',
    heading: 'In the view',
    note: 'With the view focused: click it, or Tab to it.',
  },
] as const

function ShortcutList() {
  const singleKeys = useSingleKeyShortcuts()

  return (
    <div className="shell-shortcuts">
      {singleKeys ? null : (
        <p className="shell-shortcuts-note">
          Single-key shortcuts are off in Settings: the tool letters, F, \ and ? do
          nothing.
        </p>
      )}
      {SHORTCUT_GROUPS.map(({ group, heading, note }) => (
        <section key={group} aria-label={`${heading} shortcuts`}>
          <h2>{heading}</h2>
          {note === null ? null : <p className="shell-shortcuts-note">{note}</p>}
          <dl>
            {SHORTCUTS.filter((shortcut) => shortcut.group === group).map((shortcut) => (
              <div key={shortcut.action}>
                <dt>
                  {shortcut.keys.map((key) => (
                    <Kbd key={key} title={shortcut.action}>
                      {key}
                    </Kbd>
                  ))}
                </dt>
                <dd>{shortcut.action}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}
