import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  testDatasetInfoModel,
  testDatasetLibraryModel,
  testTopBarModel,
  testViewSettingsModel,
} from '../../test/sectionModels'
import { memoryStorage } from '../../test/memoryStorage'
import { setSingleKeyShortcutsStorage } from './singleKeyShortcuts'
import { DEFAULT_HOME_URL } from './docLinks'
import { BuildCommitNote, TopBar } from './TopBar'
import { toolOptions } from './topBarModel'

function renderTopBar(
  props: Partial<Parameters<typeof TopBar>[0]> = {},
): ReturnType<typeof render> {
  return render(
    <TopBar
      model={testTopBarModel()}
      info={testDatasetInfoModel()}
      library={testDatasetLibraryModel()}
      settings={testViewSettingsModel()}
      infoOpen={false}
      onInfoOpenChange={vi.fn()}
      {...props}
    />,
  )
}

describe('TopBar', () => {
  it('links the brand to the hosted app, except where it is hidden', () => {
    const { unmount } = renderTopBar()

    const heading = screen.getByRole('heading', { level: 1, name: 'Explorer' })
    expect(within(heading).getByRole('link', { name: 'Explorer' })).toHaveAttribute(
      'href',
      DEFAULT_HOME_URL,
    )

    unmount()
    renderTopBar({ narrow: true })

    expect(
      screen.getByRole('heading', { level: 1, name: 'Explorer' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Explorer' })).toBeNull()
  })

  it('shows the dataset, its summary and the active tool', () => {
    renderTopBar({ model: testTopBarModel({ tools: { active: 'lasso' } }) })

    expect(screen.getByRole('button', { name: /Sob23 brain/ })).toBeInTheDocument()
    expect(screen.getByText('Xenium · 1.41 M cells · 5,001 genes')).toHaveAttribute(
      'role',
      'status',
    )

    const tools = screen.getByRole('toolbar', { name: 'Tools' })
    expect(
      within(tools)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Pan', 'Box selection', 'Lasso selection', 'Measure', 'Magic Lens'])
    expect(
      within(tools).getByRole('button', { name: 'Lasso selection' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(within(tools).getByRole('button', { name: 'Pan' })).toHaveAttribute(
      'aria-keyshortcuts',
      'P',
    )
  })

  it('says which dataset is opening', () => {
    renderTopBar({
      model: testTopBarModel({
        datasetName: null,
        summary: { status: 'loading', name: 'next-run' },
      }),
    })

    expect(screen.getByRole('button', { name: /Open a dataset/ })).toBeInTheDocument()
    expect(screen.getByText('Opening next-run…')).toBeInTheDocument()
  })

  // A load that ends with nothing open is said where its "Opening" was
  // (a11y-ui review ISS-051).
  it('says when a load stops with no dataset open', () => {
    const props = (summary: Parameters<typeof testTopBarModel>[0]) => ({
      model: testTopBarModel({ datasetName: null, ...summary }),
      info: testDatasetInfoModel(),
      library: testDatasetLibraryModel(),
      settings: testViewSettingsModel(),
      infoOpen: false,
      onInfoOpenChange: vi.fn(),
    })
    const { rerender } = renderTopBar(
      props({ summary: { status: 'loading', name: 'next-run' } }),
    )
    const status = screen.getByText('Opening next-run…')

    rerender(<TopBar {...props({ summary: { status: 'empty' } })} />)
    expect(status).toHaveTextContent('Stopped opening next-run')
    expect(status).toHaveAttribute('role', 'status')

    rerender(<TopBar {...props({ summary: { status: 'loading', name: 'other' } })} />)
    expect(status).toHaveTextContent('Opening other…')
  })

  it('picks tools and explains disabled ones', () => {
    const model = testTopBarModel({
      tools: {
        options: toolOptions({
          datasetReady: false,
          canDrawRoi: false,
          magicLens: null,
        }),
      },
    })
    renderTopBar({ model })

    const box = screen.getByRole('button', { name: 'Box selection' })
    expect(box).toHaveAttribute('aria-disabled', 'true')
    fireEvent.focus(box)
    // The reason is the description; the tooltip shows it with the name.
    expect(box).toHaveAccessibleDescription('Open a dataset')
    expect(screen.getByRole('tooltip', { hidden: false })).toHaveTextContent(
      'Box selection: Open a dataset',
    )
    expect(screen.queryByRole('button', { name: 'Magic Lens' })).not.toBeInTheDocument()

    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Pan' }))

    expect(model.tools.onSelect).toHaveBeenCalledWith('box')
    expect(model.tools.onSelect).toHaveBeenCalledWith('pan')
  })

  it('has one tab stop in the tools, and moves between them with arrows (15.5-D)', () => {
    renderTopBar()

    const toolbar = screen.getByRole('toolbar', { name: 'Tools' })
    const pan = within(toolbar).getByRole('button', { name: 'Pan' })
    const tools = within(toolbar).getAllByRole('button')
    expect(tools.filter((tool) => tool.tabIndex === 0)).toEqual([pan])

    pan.focus()
    fireEvent.keyDown(pan, { key: 'ArrowRight' })
    expect(within(toolbar).getByRole('button', { name: 'Box selection' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(tools.at(-1)).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(pan).toHaveFocus()
    fireEvent.keyDown(pan, { key: 'ArrowLeft' })
    expect(tools.at(-1)).toHaveFocus()
  })

  it('sets the lens radius and summarises the view from the Magic Lens popover', () => {
    const model = testTopBarModel()
    renderTopBar({ model })

    fireEvent.click(screen.getByRole('button', { name: 'Magic Lens options' }))
    const popover = screen.getByRole('dialog', { name: 'Magic Lens options' })
    fireEvent.change(within(popover).getByLabelText('Radius'), {
      target: { value: '120' },
    })
    fireEvent.click(within(popover).getByRole('button', { name: 'Summarise View' }))

    expect(within(popover).getByText('80 µm')).toBeInTheDocument()
    expect(model.magicLens?.onRadiusChange).toHaveBeenCalledWith(120)
    expect(model.magicLens?.onSummariseView).toHaveBeenCalledTimes(1)
    expect(within(popover).queryByLabelText('Min QV')).not.toBeInTheDocument()
  })

  it('opens another dataset from the name menu and closes it', () => {
    const info = testDatasetInfoModel({ open: { datasetUrl: 'https://example.test/a' } })
    renderTopBar({ info })

    fireEvent.click(screen.getByRole('button', { name: /Sob23 brain/ }))
    const menu = screen.getByRole('dialog', { name: 'Open dataset' })
    fireEvent.change(within(menu).getByLabelText('Dataset or image URL'), {
      target: { value: 'https://example.test/b' },
    })
    fireEvent.click(within(menu).getByRole('button', { name: 'Load Dataset' }))

    expect(info.open.onDatasetUrlChange).toHaveBeenCalledWith('https://example.test/b')
    expect(info.open.onSubmit).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Open dataset' })).not.toBeInTheDocument()
  })

  it('opens an example collection in place from the name menu and closes it', () => {
    const library = testDatasetLibraryModel({
      examples: {
        status: 'ready',
        examples: [
          {
            id: 'zenodo/liver',
            name: 'Liver serial sections',
            collectionUrl: 'https://example.test/liver/collection.json',
          },
        ],
      },
    })
    renderTopBar({ library })

    fireEvent.click(screen.getByRole('button', { name: /Sob23 brain/ }))
    const menu = screen.getByRole('dialog', { name: 'Open dataset' })
    fireEvent.click(within(menu).getByRole('link', { name: 'Liver serial sections' }))

    expect(library.onOpenCollection).toHaveBeenCalledExactlyOnceWith(
      'https://example.test/liver/collection.json',
    )
    expect(screen.queryByRole('dialog', { name: 'Open dataset' })).not.toBeInTheDocument()
  })

  it('toggles the info drawer', () => {
    const onInfoOpenChange = vi.fn()
    renderTopBar({ onInfoOpenChange })

    fireEvent.click(screen.getByRole('button', { name: 'Dataset info' }))

    expect(onInfoOpenChange).toHaveBeenCalledWith(true)
    expect(document.querySelector('.shell-issue-badge')).toBeNull()
  })

  it('opens and closes the Embedding, Plots and Cell Query windows', () => {
    const onEmbeddingOpenChange = vi.fn()
    const onPlotsOpenChange = vi.fn()
    renderTopBar({
      panels: [
        { panel: 'embedding', open: true, onOpenChange: onEmbeddingOpenChange },
        { panel: 'plots', open: false, onOpenChange: onPlotsOpenChange },
        { panel: 'query', open: false, onOpenChange: vi.fn() },
      ],
    })

    const toggles = screen.getByRole('group', { name: 'Panels' })
    expect(
      within(toggles)
        .getAllByRole('button')
        .map((button) => [button.textContent, button.getAttribute('aria-pressed')]),
    ).toEqual([
      ['Embedding', 'true'],
      ['Plots', 'false'],
      ['Query', 'false'],
    ])
    const embedding = within(toggles).getByRole('button', { name: 'Embedding' })
    expect(embedding).toHaveAttribute('title', 'Hide the embedding window')

    fireEvent.click(embedding)
    fireEvent.click(within(toggles).getByRole('button', { name: 'Plots' }))

    expect(onEmbeddingOpenChange).toHaveBeenCalledWith(false)
    expect(onPlotsOpenChange).toHaveBeenCalledWith(true)
  })

  it('leaves the window toggles out where there are no windows', () => {
    renderTopBar()

    expect(screen.queryByRole('group', { name: 'Panels' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Panels' })).toBeNull()
  })

  it('folds the window toggles into a menu on narrow screens', () => {
    const onQueryOpenChange = vi.fn()
    renderTopBar({
      narrow: true,
      panels: [
        { panel: 'embedding', open: true, onOpenChange: vi.fn() },
        { panel: 'query', open: false, onOpenChange: onQueryOpenChange },
      ],
    })

    expect(screen.queryByRole('group', { name: 'Panels' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Panels' }))
    const menu = screen.getByRole('dialog', { name: 'Panels' })
    expect(within(menu).getByRole('button', { name: 'Embedding' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    fireEvent.click(within(menu).getByRole('button', { name: 'Query' }))

    expect(onQueryOpenChange).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('dialog', { name: 'Panels' })).toBeNull()
  })

  it('counts load issues on ⓘ', () => {
    const error = { title: 'Boundaries failed', message: 'HTTP 403' } as never
    renderTopBar({
      info: testDatasetInfoModel({ diagnostics: { errors: [error, error] } }),
    })

    expect(
      screen.getByRole('button', { name: 'Dataset info (2 issues)' }),
    ).toBeInTheDocument()
    expect(document.querySelector('.shell-issue-badge')).toHaveTextContent('2')
  })

  it('keeps the boundary limit under Advanced in the dataset menu', () => {
    renderTopBar()

    fireEvent.click(screen.getByRole('button', { name: /Sob23 brain/ }))

    expect(
      screen.getByTitle('Advanced dataset options').closest('details'),
    ).not.toHaveAttribute('open')
  })

  it('shows measure options only while measuring', () => {
    const settings = testViewSettingsModel()
    const { rerender } = renderTopBar({ settings })

    expect(
      screen.queryByRole('button', { name: 'Measure options' }),
    ).not.toBeInTheDocument()

    rerender(
      <TopBar
        model={testTopBarModel({ tools: { active: 'measure' } })}
        info={testDatasetInfoModel()}
        library={testDatasetLibraryModel()}
        settings={settings}
        infoOpen={false}
        onInfoOpenChange={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Measure options' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear Measurement' }))

    expect(settings.measure.onClear).toHaveBeenCalledTimes(1)
  })

  it('holds view settings and debug info in Settings', () => {
    const model = testTopBarModel()
    const settings = testViewSettingsModel()
    const info = testDatasetInfoModel()
    renderTopBar({ model, settings, info })

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const panel = screen.getByRole('dialog', { name: 'Settings' })
    fireEvent.click(within(panel).getByLabelText('Hover tooltips'))
    fireEvent.click(within(panel).getByLabelText('Show navigation buttons'))
    fireEvent.click(within(panel).getByLabelText('Show legend'))
    fireEvent.click(within(panel).getByLabelText('Show scale bar'))
    const boundaryLimit = within(panel).getByLabelText('Boundary limit')
    fireEvent.change(boundaryLimit, { target: { value: '20000' } })
    // The limit applies when the field is left.
    fireEvent.blur(boundaryLimit)
    fireEvent.click(within(panel).getByRole('switch', { name: 'Show debug info' }))

    expect(settings.onShowHoverTooltipsChange).toHaveBeenCalledWith(false)
    expect(settings.onShowNavigationChange).toHaveBeenCalledWith(false)
    expect(settings.onShowLegendChange).toHaveBeenCalledWith(false)
    expect(settings.onShowScaleBarChange).toHaveBeenCalledWith(false)
    expect(info.open.onBoundaryCellLimitChange).toHaveBeenCalledWith(20000)
    expect(model.onDebugModeChange).toHaveBeenCalledWith(true)
  })

  it('offers Clear Saved Data and the Python history choice in Settings', () => {
    renderTopBar()

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const panel = screen.getByRole('dialog', { name: 'Settings' })

    expect(
      within(panel).getByRole('button', { name: 'Clear Saved Data' }),
    ).toBeInTheDocument()
    expect(
      within(panel).getByRole('switch', { name: 'Keep Python history' }),
    ).toBeInTheDocument()
  })

  describe('single-key shortcuts (WCAG 2.1.4)', () => {
    afterEach(() => {
      setSingleKeyShortcutsStorage()
    })

    function switchOff() {
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      const panel = screen.getByRole('dialog', { name: 'Settings' })
      const single = within(panel).getByRole('switch', { name: 'Single-key shortcuts' })
      fireEvent.click(single)
      return single
    }

    it('turns off from Settings, is remembered, and is on to begin with', () => {
      const storage = memoryStorage()
      setSingleKeyShortcutsStorage(storage)
      renderTopBar()

      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      const single = within(screen.getByRole('dialog', { name: 'Settings' })).getByRole(
        'switch',
        { name: 'Single-key shortcuts' },
      )
      expect(single).toBeChecked()
      expect(single).toHaveAttribute('title', expect.stringContaining('text field'))

      fireEvent.click(single)

      expect(single).not.toBeChecked()
      expect(storage.getItem('explorer.singleKeyShortcuts')).toBe('false')

      fireEvent.click(single)
      expect(single).toBeChecked()
      expect(storage.getItem('explorer.singleKeyShortcuts')).toBe('true')
    })

    it('stops ? opening Help, but Help still opens from its button and says so', () => {
      setSingleKeyShortcutsStorage(memoryStorage())
      renderTopBar()
      switchOff()
      fireEvent.keyDown(document.body, { key: 'Escape' })

      const notTaken = fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
      expect(notTaken).toBe(true)
      expect(screen.queryByRole('dialog', { name: 'Help' })).not.toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Help' }))
      const help = screen.getByRole('dialog', { name: 'Help' })
      expect(help).toHaveTextContent(
        'Single-key shortcuts are off in Settings: the tool letters, F, \\ and ? do nothing.',
      )
      expect(within(help).getByText('Fit the data to the view')).toBeInTheDocument()
    })

    it('drops the note from Help once they are on again', () => {
      setSingleKeyShortcutsStorage(memoryStorage())
      renderTopBar()
      const single = switchOff()
      fireEvent.click(single)

      fireEvent.click(screen.getByRole('button', { name: 'Help' }))
      const help = screen.getByRole('dialog', { name: 'Help' })
      expect(help).not.toHaveTextContent('Single-key shortcuts are off')
    })

    it('takes the shortcut keys off the tools while they are off', () => {
      setSingleKeyShortcutsStorage(memoryStorage())
      renderTopBar()
      const tools = screen.getByRole('toolbar', { name: 'Tools' })
      expect(within(tools).getByRole('button', { name: 'Pan' })).toHaveAttribute(
        'aria-keyshortcuts',
        'P',
      )

      switchOff()

      expect(within(tools).getByRole('button', { name: 'Pan' })).not.toHaveAttribute(
        'aria-keyshortcuts',
      )
      expect(
        within(tools).getByRole('button', { name: 'Lasso selection' }),
      ).not.toHaveAttribute('aria-keyshortcuts')
    })

    it('takes the shortcut keys off the tool menu on a narrow screen', () => {
      setSingleKeyShortcutsStorage(memoryStorage())
      renderTopBar({ narrow: true })
      const trigger = screen.getByRole('button', { name: /Tools/ })
      const letters = (dialog: HTMLElement) =>
        [...dialog.querySelectorAll('kbd')].map((kbd) => kbd.textContent)

      fireEvent.click(trigger)
      expect(letters(screen.getByRole('dialog', { name: 'Tools' }))).toEqual([
        'P',
        'R',
        'L',
        'M',
        'O',
      ])
      fireEvent.click(trigger)

      switchOff()
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      fireEvent.click(trigger)

      expect(letters(screen.getByRole('dialog', { name: 'Tools' }))).toEqual([])
    })
  })

  it('lists the shortcuts in Help', () => {
    renderTopBar()

    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    const tools = screen.getByRole('region', { name: 'Tools shortcuts' })

    expect(within(tools).getByText('Lasso selection tool')).toBeInTheDocument()
    expect(within(tools).getAllByText('L', { selector: 'kbd' })).toHaveLength(1)
  })

  it('shares the link and says it was copied', async () => {
    const info = testDatasetInfoModel({ share: { canCopyLink: true } })
    renderTopBar({ info })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Share' }))
      await Promise.resolve()
    })

    expect(info.share.onCopyLink).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Link copied')).toBeInTheDocument()
  })

  it('says what the link holds and that contrast is left out (ISS-174)', async () => {
    const info = testDatasetInfoModel({
      share: {
        canCopyLink: true,
        contents: () => ['view', 'genes', '1 panel beside'],
        leavesOutContrast: true,
      },
    })
    renderTopBar({ info })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Share' }))
      await Promise.resolve()
    })

    expect(
      screen.getByText(
        'Link copied: view, genes and 1 panel beside. Contrast windows are not in links',
      ),
    ).toBeInTheDocument()
  })

  it('says when the link leaves out access credentials (S1)', async () => {
    const info = testDatasetInfoModel({
      share: {
        canCopyLink: true,
        onCopyLink: vi.fn(async () => 'copied-without-access' as const),
      },
    })
    renderTopBar({ info })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Share' }))
      await Promise.resolve()
    })

    expect(
      screen.getByText('Link copied without access keys; others need their own access'),
    ).toBeInTheDocument()
  })

  describe('a Share when the link leaves the shapes out', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('says so after the copy message, unless the copy failed', async () => {
      vi.useFakeTimers()
      const notice = '3 shapes are too large for the link; export them as GeoJSON.'
      const info = testDatasetInfoModel({
        share: { canCopyLink: true, shapesNotice: notice },
      })
      renderTopBar({ info })
      const share = async () => {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Share' }))
          await vi.advanceTimersByTimeAsync(0)
        })
      }

      await share()
      expect(screen.getByText(`Link copied. ${notice}`)).toBeInTheDocument()

      vi.mocked(info.share.onCopyLink).mockResolvedValueOnce('copied-without-access')
      await share()
      expect(
        screen.getByText(
          `Link copied without access keys; others need their own access. ${notice}`,
        ),
      ).toBeInTheDocument()

      // A clipboard that refused copied nothing: only that is said.
      vi.mocked(info.share.onCopyLink).mockResolvedValueOnce('failed')
      await share()
      expect(
        screen.getByText('Could not copy; copy the address bar instead'),
      ).toBeInTheDocument()
    })
  })

  describe('a second Share', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('keeps "Link copied" until the next action and says it again (ISS-174)', async () => {
      vi.useFakeTimers()
      const info = testDatasetInfoModel({ share: { canCopyLink: true } })
      renderTopBar({ info })
      const share = async () => {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Share' }))
          await vi.advanceTimersByTimeAsync(0)
        })
      }

      await share()
      const first = screen.getByText('Link copied')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(first).toBeInTheDocument()
      await share()

      // A new node, so the status region announces the second copy.
      const second = screen.getByText('Link copied')
      expect(second).not.toBe(first)
      fireEvent.keyDown(document.body, { key: 'Tab' })
      expect(screen.queryByText('Link copied')).toBeNull()
      expect(document.querySelector('.shell-share-status')).toBeEmptyDOMElement()

      await share()
      expect(screen.getByText('Link copied')).toBeInTheDocument()
      fireEvent.pointerDown(document.body)
      expect(screen.queryByText('Link copied')).toBeNull()
    })
  })

  it('opens Help with ?, listing the shortcuts and the guides (15.3-B)', () => {
    renderTopBar()

    fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
    const help = screen.getByRole('dialog', { name: 'Help' })
    expect(within(help).getByText('Show or hide this help')).toBeInTheDocument()
    expect(within(help).getByText('Fit the data to the view')).toBeInTheDocument()
    // The view's own keys need it focused, and Help says so.
    const inView = within(help).getByRole('region', { name: 'In the view shortcuts' })
    expect(inView).toHaveTextContent('With the view focused')
    expect(within(inView).getByText('Zoom in or out')).toBeInTheDocument()
    expect(
      within(within(help).getByRole('region', { name: 'View shortcuts' })).queryByText(
        'Zoom in or out',
      ),
    ).toBeNull()
    const guides = within(help).getByRole('navigation', { name: 'Guides' })
    expect(within(guides).getByRole('link', { name: 'User guide' })).toHaveAttribute(
      'href',
      'https://github.com/cellgeni/explorer/blob/main/docs/user-guide.md',
    )
    expect(
      within(guides).getByRole('link', { name: 'Hosting your own data' }),
    ).toHaveAttribute('target', '_blank')

    fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
    expect(screen.queryByRole('dialog', { name: 'Help' })).not.toBeInTheDocument()
  })

  it('names the deployed commit at the foot of Help', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567'
    vi.stubEnv('VITE_COMMIT_SHA', sha)
    try {
      renderTopBar()
      fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
      const help = screen.getByRole('dialog', { name: 'Help' })
      expect(within(help).getByRole('link', { name: '0123456' })).toHaveAttribute(
        'href',
        `https://github.com/cellgeni/explorer/commit/${sha}`,
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('leaves ? alone while typing', () => {
    renderTopBar()
    const search = document.createElement('input')
    document.body.append(search)

    fireEvent.keyDown(search, { key: '?', shiftKey: true })
    expect(screen.queryByRole('dialog', { name: 'Help' })).not.toBeInTheDocument()
    search.remove()
  })
})

describe('BuildCommitNote', () => {
  const commit = {
    short: '0123456',
    href: 'https://github.com/cellgeni/explorer/commit/0123456',
  }

  it("names a release build's tag beside its commit", () => {
    const { container, rerender } = render(
      <BuildCommitNote
        commit={commit}
        release={{
          tag: 'v0.1.0',
          href: 'https://github.com/cellgeni/explorer/releases/tag/v0.1.0',
        }}
      />,
    )

    expect(container.textContent).toBe('Release v0.1.0, build 0123456')
    expect(screen.getByRole('link', { name: 'v0.1.0' })).toHaveAttribute(
      'href',
      'https://github.com/cellgeni/explorer/releases/tag/v0.1.0',
    )

    rerender(<BuildCommitNote commit={commit} release={null} />)
    expect(container.textContent).toBe('Build 0123456')
  })
})
