import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testDatasetInfoModel, testDatasetLibraryModel } from '../../test/sectionModels'
import { DEMO_DATASET_URL } from '../../store/viewerStore'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import {
  collectionLinkHref,
  datasetLinkHref,
  exampleKindLabel,
  examplesUnavailableMessage,
  isPlainLeftClick,
  platformDisplayName,
} from './datasetLibraryModel'
import {
  DEFAULT_EXAMPLES_INDEX_URL,
  fetchExamplesIndex,
  type CollectionExample,
  type DatasetExample,
} from './examplesIndex'
import type { RecentDataset } from './recentDatasets'
import { ExampleGallery, StartScreen } from './StartScreen'
import { useExamplesIndex } from './useExamplesIndex'

const SKIN: DatasetExample = {
  id: 'bia/S-BIAD2214',
  name: 'Human skin, inflamed eczema (Xenium 5K)',
  manifestUrl:
    'https://raw.githubusercontent.com/cellgeni/explorer/main/examples/bia/S-BIAD2214.json',
  platform: 'xenium',
  description: 'Fresh-frozen adult skin.',
  source: {
    repository: 'BioImage Archive',
    accession: 'S-BIAD2214',
    url: 'https://www.ebi.ac.uk/biostudies/BioImages/studies/S-BIAD2214',
    license: 'CC0 1.0',
  },
}

const LIVER: CollectionExample = {
  id: 'zenodo/21110855-liver-sections',
  name: 'Human liver serial sections, 3D (LYNX NIH_F5)',
  collectionUrl:
    'https://raw.githubusercontent.com/cellgeni/explorer/main/examples/zenodo/21110855-liver-sections.json',
  datasets: 7,
  platform: 'collection',
  source: { repository: 'Zenodo', accession: '21110855', license: 'CC BY-NC-ND 4.0' },
}

function renderStartScreen(
  library = testDatasetLibraryModel(),
  error: StructuredLoadError | null = null,
) {
  render(
    <StartScreen open={testDatasetInfoModel().open} library={library} error={error} />,
  )
  return screen.getByRole('region', { name: 'Open a dataset' })
}

afterEach(() => {
  window.sessionStorage.clear()
})

describe('datasetLibraryModel', () => {
  it('links to this deployment with the dataset in the query', () => {
    expect(datasetLinkHref(SKIN.manifestUrl, '/explorer/')).toBe(
      `/explorer/?dataset=${encodeURIComponent(SKIN.manifestUrl)}`,
    )
    expect(datasetLinkHref('https://example.test/f/7', '/', 'h5ad')).toBe(
      `/?dataset=${encodeURIComponent('https://example.test/f/7')}&reader=h5ad`,
    )
  })

  it('links to an S3 address with its endpoint settings', () => {
    expect(
      datasetLinkHref('s3://gbmspace/run/', '/', 'h5ad', {
        endpoint: 'https://cog.sanger.ac.uk',
        region: 'default',
        style: 'virtual',
      }),
    ).toBe(
      '/?dataset=s3%3A%2F%2Fgbmspace%2Frun%2F&s3Endpoint=https%3A%2F%2Fcog.sanger.ac.uk&s3Region=default&s3Style=virtual&reader=h5ad',
    )
    expect(collectionLinkHref('s3://study/c.json', '/', { region: 'eu-west-2' })).toBe(
      '/?collection=s3%3A%2F%2Fstudy%2Fc.json&s3Region=eu-west-2',
    )
  })

  it('links to a collection with it in the query', () => {
    expect(collectionLinkHref(LIVER.collectionUrl, '/explorer/')).toBe(
      `/explorer/?collection=${encodeURIComponent(LIVER.collectionUrl)}`,
    )
  })

  it('answers only a plain left click itself', () => {
    const plain = {
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    }

    expect(isPlainLeftClick(plain)).toBe(true)
    expect(isPlainLeftClick({ ...plain, button: 1 })).toBe(false)
    expect(isPlainLeftClick({ ...plain, metaKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...plain, ctrlKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...plain, shiftKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...plain, altKey: true })).toBe(false)
  })

  it('says what an example is', () => {
    expect(exampleKindLabel(SKIN)).toBe('Xenium')
    expect(exampleKindLabel(LIVER)).toBe('Collection of 7 datasets')
    expect(exampleKindLabel({ ...LIVER, datasets: 1 })).toBe('Collection of 1 dataset')
    expect(
      exampleKindLabel({
        id: LIVER.id,
        name: LIVER.name,
        collectionUrl: LIVER.collectionUrl,
      }),
    ).toBe('Collection')
  })

  it('names platforms', () => {
    expect(platformDisplayName('visium-hd')).toBe('Visium HD')
    expect(platformDisplayName('slide-seq')).toBe('Slide-seq')
    expect(platformDisplayName('toString')).toBe('ToString')
    expect(platformDisplayName(undefined)).toBeNull()
  })

  it('says where the examples could not be loaded from', () => {
    expect(examplesUnavailableMessage(DEFAULT_EXAMPLES_INDEX_URL)).toBe(
      "Examples couldn't be loaded from GitHub.",
    )
    expect(examplesUnavailableMessage('https://data.example.test/index.json')).toBe(
      "Examples couldn't be loaded from data.example.test.",
    )
  })
})

describe('StartScreen', () => {
  it('asks for the examples, and offers the address form and a guide link', () => {
    const library = testDatasetLibraryModel({ examples: { status: 'loading' } })
    const start = renderStartScreen(library)

    expect(library.onLoadExamples).toHaveBeenCalledTimes(1)
    expect(within(start).getByLabelText('Dataset or image URL')).toHaveValue('')
    expect(within(start).getByRole('button', { name: 'Load Dataset' })).toBeVisible()
    expect(within(start).queryByLabelText('Boundary limit')).not.toBeInTheDocument()
    expect(within(start).getByRole('link', { name: 'What can I open?' })).toHaveAttribute(
      'href',
      expect.stringContaining('user-guide.md#loading-data'),
    )
    expect(within(start).getByRole('status')).toHaveTextContent('Loading examples…')
    expect(
      within(start).queryByRole('list', { name: 'Recent datasets' }),
    ).not.toBeInTheDocument()
  })

  it('shows each example as a card that opens in place', () => {
    const library = testDatasetLibraryModel({
      examples: { status: 'ready', examples: [SKIN] },
    })
    const start = renderStartScreen(library)
    const card = within(within(start).getByRole('list', { name: 'Examples' })).getByRole(
      'listitem',
    )

    expect(card).toHaveTextContent('Xenium')
    expect(card).toHaveTextContent('Fresh-frozen adult skin.')
    expect(card).toHaveTextContent('BioImage Archive S-BIAD2214 · CC0 1.0')
    expect(
      within(card).getByRole('link', { name: 'BioImage Archive S-BIAD2214' }),
    ).toHaveAttribute('href', SKIN.source?.url)

    const link = within(card).getByRole('link', { name: SKIN.name })
    expect(link).toHaveAttribute(
      'href',
      `/?dataset=${encodeURIComponent(SKIN.manifestUrl)}`,
    )

    // A modified click is left to the browser (a new tab).
    fireEvent.click(link, { metaKey: true })
    expect(library.onOpen).not.toHaveBeenCalled()

    fireEvent.click(link)
    expect(library.onOpen).toHaveBeenCalledWith(SKIN.manifestUrl)
  })

  it('opens a collection card in place, and keeps its link for a new tab', () => {
    const library = testDatasetLibraryModel({
      examples: { status: 'ready', examples: [LIVER] },
    })
    const start = renderStartScreen(library)
    const card = within(within(start).getByRole('list', { name: 'Examples' })).getByRole(
      'listitem',
    )

    expect(card).toHaveTextContent('Collection of 7 datasets')
    expect(card).toHaveTextContent('Zenodo 21110855 · CC BY-NC-ND 4.0')

    const link = within(card).getByRole('link', { name: LIVER.name })
    expect(link).toHaveAttribute(
      'href',
      `/?collection=${encodeURIComponent(LIVER.collectionUrl)}`,
    )

    // A modified or middle click is left to the browser (a new tab).
    expect(fireEvent.click(link, { metaKey: true })).toBe(true)
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true)
    expect(fireEvent.click(link, { shiftKey: true })).toBe(true)
    expect(fireEvent.click(link, { button: 1 })).toBe(true)
    expect(library.onOpenCollection).not.toHaveBeenCalled()

    // A plain click opens it here, not by following the link.
    expect(fireEvent.click(link)).toBe(false)
    expect(library.onOpenCollection).toHaveBeenCalledExactlyOnceWith(LIVER.collectionUrl)
    expect(library.onOpen).not.toHaveBeenCalled()
  })

  it('opens a collection in place from the menu list too', () => {
    const library = testDatasetLibraryModel({
      examples: { status: 'ready', examples: [LIVER, SKIN] },
    })
    render(<ExampleGallery library={library} variant="menu" />)

    fireEvent.click(screen.getByRole('link', { name: LIVER.name }))
    expect(library.onOpenCollection).toHaveBeenCalledExactlyOnceWith(LIVER.collectionUrl)

    fireEvent.click(screen.getByRole('link', { name: SKIN.name }))
    expect(library.onOpen).toHaveBeenCalledExactlyOnceWith(SKIN.manifestUrl)
    expect(library.onOpenCollection).toHaveBeenCalledOnce()
  })

  it('offers Retry and the demo when the examples cannot be loaded', () => {
    const library = testDatasetLibraryModel({
      examples: { status: 'error', message: 'HTTP 503' },
    })
    const start = renderStartScreen(library)

    expect(start).toHaveTextContent("Examples couldn't be loaded from GitHub.")
    fireEvent.click(within(start).getByRole('button', { name: 'Retry' }))
    expect(library.onRetryExamples).toHaveBeenCalledTimes(1)

    fireEvent.click(
      within(within(start).getByRole('list', { name: 'Demo dataset' })).getByRole(
        'link',
        { name: 'Human brain (Xenium 5K demo)' },
      ),
    )
    expect(library.onOpen).toHaveBeenCalledWith(DEMO_DATASET_URL)
  })

  it('lists recent datasets, which can be removed', () => {
    const library = testDatasetLibraryModel({
      examples: { status: 'ready', examples: [] },
      recent: [
        { url: 'https://example.test/run-2', name: 'run-2', platform: 'visium-hd' },
        { url: 'https://example.test/run-1', name: 'run-1' },
        {
          url: 'https://example.test/f/7',
          name: 'f-7',
          platform: 'h5ad',
          reader: 'h5ad',
        },
      ],
    })
    const start = renderStartScreen(library)
    const recent = within(start).getByRole('list', { name: 'Recent datasets' })

    expect(within(recent).getAllByRole('listitem')[0]).toHaveTextContent(
      'run-2Visium HD · https://example.test/run-2',
    )
    fireEvent.click(within(recent).getByRole('link', { name: 'run-1' }))
    expect(library.onOpen).toHaveBeenCalledWith('https://example.test/run-1')
    // One opened with a chosen reader opens with it again.
    const chosen = within(recent).getByRole('link', { name: 'f-7' })
    expect(chosen.getAttribute('href')).toMatch(/&reader=h5ad$/)
    fireEvent.click(chosen)
    expect(library.onOpen).toHaveBeenLastCalledWith('https://example.test/f/7', 'h5ad')

    fireEvent.click(
      within(recent).getByRole('button', { name: 'Remove run-2 from recent datasets' }),
    )
    expect(library.onRemoveRecent).toHaveBeenCalledWith('https://example.test/run-2')

    // An empty index still leaves something to open.
    expect(
      within(within(start).getByRole('list', { name: 'Examples' })).getByRole('link', {
        name: 'Human brain (Xenium 5K demo)',
      }),
    ).toBeInTheDocument()
  })

  it('lists a signed dataset without a link, as its signature was not kept', () => {
    const library = testDatasetLibraryModel({
      examples: { status: 'ready', examples: [] },
      recent: [
        {
          url: 'https://bucket.s3.amazonaws.com/run.h5ad',
          name: 'run',
          platform: 'h5ad',
          signed: true,
        },
      ],
    })
    const recent = within(renderStartScreen(library)).getByRole('list', {
      name: 'Recent datasets',
    })

    expect(within(recent).queryByRole('link')).toBeNull()
    expect(within(recent).getByRole('listitem')).toHaveTextContent(
      'runH5AD · https://bucket.s3.amazonaws.com/run.h5ad · signed address not kept',
    )
  })

  it('says why the last load failed', () => {
    const start = renderStartScreen(testDatasetLibraryModel(), {
      source: 'Dataset overview',
      code: 'not-found',
      title: 'Dataset not found',
      message: 'Nothing answered at https://example.test/missing.',
      action: 'Check the address.',
    })

    expect(within(start).getByRole('alert')).toHaveTextContent(
      'Dataset not foundNothing answered at https://example.test/missing.Check the address.',
    )
  })

  it('ties the address to its error until the address changes (ISS-042)', () => {
    const error: StructuredLoadError = {
      source: 'Dataset overview',
      code: 'not-found',
      title: 'Dataset not found',
      message: 'missing.h5ad was not found at this address.',
      action: 'Check the address.',
    }
    function Harness() {
      const [datasetUrl, setDatasetUrl] = useState('https://example.test/missing.h5ad')
      const open = {
        ...testDatasetInfoModel().open,
        datasetUrl,
        onDatasetUrlChange: setDatasetUrl,
      }
      return <StartScreen open={open} library={testDatasetLibraryModel()} error={error} />
    }
    render(<Harness />)
    const address = screen.getByLabelText('Dataset or image URL')

    expect(address).toHaveAttribute('aria-invalid', 'true')
    expect(address).toHaveAccessibleDescription(
      'Dataset not found missing.h5ad was not found at this address. Check the address.',
    )

    fireEvent.change(address, { target: { value: 'https://example.test/found.h5ad' } })

    expect(address).not.toHaveAttribute('aria-invalid')
    expect(address).not.toHaveAttribute('aria-describedby')
  })
})

// Controls that take themselves away would otherwise leave focus on the page.
describe('StartScreen focus', () => {
  it('focuses the address when it comes back with a load error (EXP-316)', () => {
    renderStartScreen(testDatasetLibraryModel(), {
      source: 'Dataset overview',
      code: 'not-found',
      title: 'Not a web address',
      message: 'hello world is not a web address.',
      action: 'Check the address.',
    })

    expect(screen.getByLabelText('Dataset or image URL')).toHaveFocus()
  })

  it('leaves focus alone without an error, or when it is elsewhere', () => {
    renderStartScreen()
    expect(document.body).toHaveFocus()
    cleanup()

    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    elsewhere.focus()
    renderStartScreen(testDatasetLibraryModel(), {
      source: 'Dataset overview',
      code: 'not-found',
      title: 'Dataset not found',
      message: 'Nothing answered.',
      action: 'Check the address.',
    })
    expect(elsewhere).toHaveFocus()
    elsewhere.remove()
  })

  const RUNS: readonly RecentDataset[] = [
    { url: 'https://example.test/run-1', name: 'run-1' },
    { url: 'https://example.test/run-2', name: 'run-2' },
    { url: 'https://example.test/run-3', name: 'run-3' },
  ]

  function RecentStartScreen() {
    const [recent, setRecent] = useState(RUNS)

    return (
      <StartScreen
        open={testDatasetInfoModel().open}
        library={testDatasetLibraryModel({
          examples: { status: 'ready', examples: [] },
          recent,
          onRemoveRecent: (url) => {
            setRecent((current) => current.filter((entry) => entry.url !== url))
          },
        })}
        error={null}
      />
    )
  }

  function removeButton(name: string) {
    return screen.getByRole('button', { name: `Remove ${name} from recent datasets` })
  }

  function remove(name: string) {
    const button = removeButton(name)
    button.focus()
    fireEvent.click(button)
  }

  it('moves to the next Remove, then the address field once Recent is empty', async () => {
    render(<RecentStartScreen />)

    remove('run-2')
    expect(removeButton('run-3')).toHaveFocus()

    remove('run-3')
    expect(removeButton('run-1')).toHaveFocus()

    remove('run-1')
    expect(screen.queryByRole('list', { name: 'Recent datasets' })).toBeNull()
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Dataset or image URL' })).toHaveFocus()
    })
  })

  it('follows Retry to "Loading examples…" and then to the examples', () => {
    const open = testDatasetInfoModel().open
    const library = testDatasetLibraryModel({
      examples: { status: 'error', message: 'HTTP 503' },
    })
    const { rerender } = render(
      <StartScreen open={open} library={library} error={null} />,
    )
    const retry = screen.getByRole('button', { name: 'Retry' })
    // One status line, whose text changes (ISS-050).
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent("Examples couldn't be loaded")

    retry.focus()
    fireEvent.click(retry)
    expect(library.onRetryExamples).toHaveBeenCalledTimes(1)

    rerender(
      <StartScreen
        open={open}
        library={{ ...library, examples: { status: 'loading' } }}
        error={null}
      />,
    )
    expect(
      screen.getByText('Loading examples…', { selector: '.start-screen-note' }),
    ).toHaveFocus()
    expect(screen.getByRole('status')).toBe(status)
    expect(status).toHaveTextContent('Loading examples…')

    // A second failure offers Retry again.
    rerender(<StartScreen open={open} library={library} error={null} />)
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    rerender(
      <StartScreen
        open={open}
        library={{ ...library, examples: { status: 'ready', examples: [SKIN] } }}
        error={null}
      />,
    )
    expect(screen.getByRole('link', { name: SKIN.name })).toHaveFocus()
  })

  it('leaves focus alone when the examples arrive without a Retry', () => {
    const open = testDatasetInfoModel().open
    const library = testDatasetLibraryModel({ examples: { status: 'loading' } })
    const { rerender } = render(
      <StartScreen open={open} library={library} error={null} />,
    )
    const address = screen.getByRole('textbox', { name: 'Dataset or image URL' })
    address.focus()

    rerender(
      <StartScreen
        open={open}
        library={{ ...library, examples: { status: 'ready', examples: [SKIN] } }}
        error={null}
      />,
    )
    expect(address).toHaveFocus()
  })
})

describe('useExamplesIndex', () => {
  it('fetches once, keeps the result for the session, and retries', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ version: 1, examples: [SKIN] }))
    const { result, unmount } = renderHook(() =>
      useExamplesIndex({
        url: DEFAULT_EXAMPLES_INDEX_URL,
        loadIndex: (url, { signal }) => fetchExamplesIndex(url, { fetchImpl, signal }),
      }),
    )

    expect(result.current.state).toEqual({ status: 'idle' })
    await act(async () => {
      result.current.load()
      result.current.load()
    })
    expect(result.current.state).toEqual({ status: 'ready', examples: [SKIN] })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    await act(async () => {
      result.current.load()
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    unmount()

    // The session's copy: no fetch.
    const reopened = renderHook(() =>
      useExamplesIndex({
        url: DEFAULT_EXAMPLES_INDEX_URL,
        loadIndex: (url, { signal }) => fetchExamplesIndex(url, { fetchImpl, signal }),
      }),
    )
    expect(reopened.result.current.state).toEqual({ status: 'ready', examples: [SKIN] })

    await act(async () => {
      reopened.result.current.retry()
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('reports a failure, and load tries again', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ version: 1, examples: [] }))
    const { result } = renderHook(() =>
      useExamplesIndex({
        url: DEFAULT_EXAMPLES_INDEX_URL,
        loadIndex: (url, { signal }) => fetchExamplesIndex(url, { fetchImpl, signal }),
      }),
    )

    await act(async () => {
      result.current.load()
    })
    expect(result.current.state).toEqual({
      status: 'error',
      message: 'The examples index answered HTTP 503.',
    })

    await act(async () => {
      result.current.load()
    })
    expect(result.current.state).toEqual({ status: 'ready', examples: [] })
  })
})
