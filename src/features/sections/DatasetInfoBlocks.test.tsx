import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { testDatasetInfoModel } from '../../test/sectionModels'
import {
  visiumHdControlFailed,
  visiumHdControlLoading,
  type VisiumHdControlState,
} from '../dataset/visiumHdModel'
import {
  AteraImageSelect,
  DatasetViewOptions,
  OpenDatasetForm,
  SimplifyOutlinesSwitch,
  VisiumHdBinControls,
  VisiumOffTissueToggle,
  VisiumTissueImageSelect,
} from './DatasetInfoBlocks'
import { SIMPLIFY_OUTLINES_HELP } from '../shell/helpText'
import type { S3AccessModel } from './datasetInfoModel'

const VISIUM_VIEW_OPTIONS = testDatasetInfoModel({
  viewOptions: {
    visium: {
      state: {
        status: 'ready',
        source: 'h5ad',
        image: 'hires',
        summary: {
          libraryId: 'V1_Mouse_Brain',
          libraryIds: ['V1_Mouse_Brain', 'V1_Mouse_Kidney'],
          spotCount: 2698,
          offTissueSpotCount: 2294,
          showOffTissue: false,
          spotDiameterMicrometers: 55,
          units: {
            micrometersPerPixel: 0.5404,
            source: 'spot-grid',
            detail: 'array row/column fit (100 µm spot pitch)',
          },
          scalefactors: { tissueHiresScalef: 0.17, tissueLowresScalef: 0.05 },
          images: ['hires', 'lowres'],
        },
      },
    },
    visiumHd: {
      state: {
        status: 'ready',
        url: 'https://example.test/visium-hd',
        selectedBinSize: 16,
        options: [
          { size: 16, available: true, disabled: false },
          { size: 8, available: true, disabled: false },
        ],
      },
    },
  },
}).viewOptions

describe('OpenDatasetForm', () => {
  it('offers Browse Store beside Load Dataset for Zarr store addresses', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: '  https://bucket.test/sample.zarr/  ' },
    })
    render(<OpenDatasetForm open={open} />)

    fireEvent.click(screen.getByRole('button', { name: 'Browse Store' }))

    expect(open.onBrowseStructure).toHaveBeenCalledWith(
      'https://bucket.test/sample.zarr/',
    )
    expect(open.onSubmit).not.toHaveBeenCalled()
  })

  it('offers Browse Store for a store its name does not show once the host says it is one', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: ' https://bucket.test/SE_ISS/mouse.sdata ' },
    })
    const { rerender } = render(<OpenDatasetForm open={open} />)

    expect(screen.queryByRole('button', { name: 'Browse Store' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Browse Folder' })).toBeInTheDocument()

    rerender(<OpenDatasetForm open={{ ...open, zarrStoreAtAddress: true }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse Store' }))

    expect(open.onBrowseStructure).toHaveBeenCalledWith(
      'https://bucket.test/SE_ISS/mouse.sdata',
    )
    expect(screen.getByRole('button', { name: 'Browse Folder' })).toBeInTheDocument()
  })

  it('offers Browse Folder for any web or S3 address, whose host may or may not list', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: '  https://bucket.test/run/sample.h5ad  ' },
    })
    const { rerender } = render(<OpenDatasetForm open={open} />)

    fireEvent.click(screen.getByRole('button', { name: 'Browse Folder' }))
    expect(open.onBrowseFolder).toHaveBeenCalledWith(
      'https://bucket.test/run/sample.h5ad',
    )

    for (const datasetUrl of ['s3://bucket/run/', 'http://127.0.0.1:9200/bucket/']) {
      rerender(<OpenDatasetForm open={{ ...open, datasetUrl }} />)
      expect(screen.getByRole('button', { name: 'Browse Folder' })).toBeEnabled()
    }

    // Off rather than gone, so Load Dataset keeps its place (ISS-155).
    for (const datasetUrl of ['', 'not an address', 's3://', 'ftp://host.test/run/']) {
      rerender(<OpenDatasetForm open={{ ...open, datasetUrl }} />)
      expect(screen.getByRole('button', { name: 'Browse Folder' })).toBeDisabled()
    }
  })

  it('offers Browse File for Parquet file addresses', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: 'https://bucket.test/run/cells.parquet' },
    })
    render(<OpenDatasetForm open={open} />)

    expect(screen.queryByRole('button', { name: 'Browse Store' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))

    expect(open.onBrowseStructure).toHaveBeenCalledWith(
      'https://bucket.test/run/cells.parquet',
    )
  })

  it('offers Browse File for HDF5 file addresses', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: 'https://bucket.test/run/sample.h5ad' },
    })
    render(<OpenDatasetForm open={open} />)

    fireEvent.click(screen.getByRole('button', { name: 'Browse File' }))

    expect(open.onBrowseStructure).toHaveBeenCalledWith(
      'https://bucket.test/run/sample.h5ad',
    )
  })

  it('hides Browse Local File for now', () => {
    render(<OpenDatasetForm open={testDatasetInfoModel().open} />)

    expect(screen.queryByLabelText('Browse Local File')).not.toBeInTheDocument()
  })

  it('offers Browse Local File for an HDF5 file on disk, whatever the address', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: 'https://bucket.test/run/' },
    })
    render(<OpenDatasetForm open={open} browseLocalFile />)
    const picker = screen.getByLabelText('Browse Local File')

    // HDF5 files by name first; the picker is not a button of the address.
    expect(picker).toHaveAttribute('type', 'file')
    expect(picker).toHaveAttribute('accept', '.h5,.h5ad,.hdf5,.loom,.he5')
    expect(picker).not.toHaveAttribute('multiple')
    expect(screen.getByRole('button', { name: 'Browse File' })).toBeDisabled()

    const file = new File(['HDF'], 'cell_feature_matrix.h5')
    fireEvent.change(picker, { target: { files: [file] } })

    expect(open.onBrowseLocalFile).toHaveBeenCalledExactlyOnceWith(file)
    expect(open.onBrowseStructure).not.toHaveBeenCalled()
    expect(open.onSubmit).not.toHaveBeenCalled()
    // Cleared, so picking the same file again opens it again.
    expect((picker as HTMLInputElement).value).toBe('')
  })

  it('does nothing when the file picker is cancelled', () => {
    const { open } = testDatasetInfoModel()
    render(<OpenDatasetForm open={open} browseLocalFile />)

    fireEvent.change(screen.getByLabelText('Browse Local File'), {
      target: { files: [] },
    })

    expect(open.onBrowseLocalFile).not.toHaveBeenCalled()
  })

  it('turns the browse buttons off for other addresses, keeping their place', () => {
    render(
      <OpenDatasetForm
        open={
          testDatasetInfoModel({ open: { datasetUrl: 'https://bucket.test/run/' } }).open
        }
      />,
    )

    expect(screen.getByRole('button', { name: 'Load Dataset' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Browse Store' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Browse File' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Browse File' })).toHaveAttribute(
      'title',
      'Type the address of an HDF5 or Parquet file, or a Zarr store, to browse it without loading it',
    )
  })
})

describe('OpenDatasetForm S3 endpoint', () => {
  it('stays out of the way of an HTTPS address', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: 'https://example.test/run.h5ad' },
    })
    render(<OpenDatasetForm open={open} />)

    expect(screen.queryByRole('group', { name: 'S3 endpoint' })).toBeNull()
  })

  it('shows the endpoint, region and addressing for an S3 address, and where it reads', () => {
    const { open } = testDatasetInfoModel({
      open: {
        datasetUrl: ' s3://gbmspace/run/image.ome.zarr/ ',
        s3Settings: { endpoint: 'https://cog.sanger.ac.uk', style: 'virtual' },
      },
    })
    render(<OpenDatasetForm open={open} />)
    const group = screen.getByRole('group', { name: 'S3 endpoint' })

    expect(group).toHaveAccessibleDescription(
      'Reads https://gbmspace.cog.sanger.ac.uk/run/image.ome.zarr/',
    )
    expect(screen.getByRole('textbox', { name: 'Endpoint' })).toHaveValue(
      'https://cog.sanger.ac.uk',
    )
    expect(screen.getByRole('combobox', { name: 'Region' })).toHaveAttribute(
      'placeholder',
      'us-east-1',
    )
    expect(screen.getByRole('combobox', { name: 'Addressing' })).toHaveValue('virtual')
  })

  it('changes one setting at a time, an emptied one back to its default', () => {
    const { open } = testDatasetInfoModel({
      open: {
        datasetUrl: 's3://bucket/a.h5ad',
        s3Settings: { endpoint: 'https://s3.example.test', style: 'path' },
      },
    })
    render(<OpenDatasetForm open={open} />)

    fireEvent.change(screen.getByRole('combobox', { name: 'Region' }), {
      target: { value: 'eu-west-2' },
    })
    expect(open.onS3SettingsChange).toHaveBeenLastCalledWith({
      endpoint: 'https://s3.example.test',
      style: 'path',
      region: 'eu-west-2',
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Endpoint' }), {
      target: { value: '' },
    })
    expect(open.onS3SettingsChange).toHaveBeenLastCalledWith({ style: 'path' })
    fireEvent.change(screen.getByRole('combobox', { name: 'Addressing' }), {
      target: { value: '' },
    })
    expect(open.onS3SettingsChange).toHaveBeenLastCalledWith({
      endpoint: 'https://s3.example.test',
    })
  })

  it('says why an S3 address cannot be read before it is loaded', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: 's3://bucket/a/../b', s3Settings: {} },
    })
    render(<OpenDatasetForm open={open} />)

    expect(
      screen.getByRole('group', { name: 'S3 endpoint' }),
    ).toHaveAccessibleDescription(/would resolve to another key/)
  })

  it('stays shown for changed settings while the address is another', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: '', s3Settings: { region: 'eu-west-2' } },
    })
    render(<OpenDatasetForm open={open} />)

    expect(
      screen.getByRole('group', { name: 'S3 endpoint' }),
    ).toHaveAccessibleDescription('Applies to S3 addresses (s3://bucket/key).')
  })
})

describe('OpenDatasetForm private bucket credentials', () => {
  const settings = { endpoint: 'https://s3.example.test', region: 'eu-west-2' }

  function renderForm(grants: S3AccessModel['grants'] = []) {
    const { open } = testDatasetInfoModel({
      open: {
        datasetUrl: 's3://lab/run/a.h5ad',
        s3Settings: settings,
        s3Access: { grants, onGrant: vi.fn(), onRevoke: vi.fn() },
      },
    })
    const submitted = vi.fn()
    render(
      <OpenDatasetForm
        open={{
          ...open,
          onSubmit: (event) => {
            event.preventDefault()
            submitted([...new FormData(event.currentTarget).keys()])
          },
        }}
      />,
    )
    fireEvent.click(screen.getByText('Credentials for a private bucket'))
    return { open, submitted }
  }

  it('names the destination before applying, and binds the credentials to it', () => {
    const { open } = renderForm()

    expect(screen.getByRole('textbox', { name: 'Bucket' })).toHaveValue('lab')
    fireEvent.change(screen.getByRole('textbox', { name: 'Access key ID' }), {
      target: { value: 'AKIDTEST' },
    })
    fireEvent.change(screen.getByLabelText('Secret access key'), {
      target: { value: 'test-secret' },
    })
    fireEvent.change(screen.getByLabelText('Session token (optional)'), {
      target: { value: 'token' },
    })
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use for s3://lab on s3.example.test (eu-west-2)',
      }),
    )

    expect(open.s3Access.onGrant).toHaveBeenCalledWith(
      { bucket: 'lab', settings },
      { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret', sessionToken: 'token' },
    )
    expect(screen.getByLabelText('Secret access key')).toHaveValue('')
    expect(screen.getByLabelText('Session token (optional)')).toHaveValue('')
    expect(
      screen.getByText(
        'Reading s3://lab on s3.example.test (eu-west-2) with these credentials, in this tab only.',
      ),
    ).toHaveRole('status')
  })

  it('applies on Enter, never submitting Load Dataset with the credentials', () => {
    const { open, submitted } = renderForm()

    fireEvent.change(screen.getByRole('textbox', { name: 'Access key ID' }), {
      target: { value: 'AKIDTEST' },
    })
    fireEvent.change(screen.getByLabelText('Secret access key'), {
      target: { value: 'test-secret' },
    })
    fireEvent.keyDown(screen.getByLabelText('Secret access key'), { key: 'Enter' })
    expect(open.s3Access.onGrant).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    expect(submitted).toHaveBeenCalledWith(
      expect.not.arrayContaining(['accessKeyId', 'secretAccessKey', 'sessionToken']),
    )
  })

  it('says why credentials cannot be used', () => {
    const { open } = renderForm()
    vi.mocked(open.s3Access.onGrant).mockImplementation(() => {
      throw new Error('An access key ID and a secret access key are needed.')
    })

    expect(screen.getByRole('button', { name: /^Use for/ })).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox', { name: 'Access key ID' }), {
      target: { value: 'AKID' },
    })
    fireEvent.change(screen.getByLabelText('Secret access key'), {
      target: { value: 'x' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Use for/ }))
    expect(screen.getByRole('alert')).toHaveTextContent(
      'An access key ID and a secret access key are needed.',
    )
    // What was typed stays, to correct.
    expect(screen.getByLabelText('Secret access key')).toHaveValue('x')
  })

  it('lists each bucket with credentials, to replace or disconnect', () => {
    const grant = {
      generation: 'g1',
      bucket: 'shared',
      settings,
      region: 'eu-west-2',
      root: 'https://s3.example.test/shared/',
      label: 's3://shared on s3.example.test (eu-west-2)',
    }
    const { open } = renderForm([grant])
    const list = screen.getByRole('list', { name: 'Buckets with credentials' })

    fireEvent.click(within(list).getByRole('button', { name: 'Replace' }))
    expect(screen.getByRole('textbox', { name: 'Bucket' })).toHaveValue('shared')
    fireEvent.click(within(list).getByRole('button', { name: 'Disconnect' }))
    expect(open.s3Access.onRevoke).toHaveBeenCalledWith(grant)
  })
})

describe('OpenDatasetForm reader menu', () => {
  it('detects by default and offers each reader from the cog', () => {
    const { open } = testDatasetInfoModel()
    render(<OpenDatasetForm open={open} />)
    const reader = screen.getByRole('combobox', { name: 'Reader' })

    expect(reader).toHaveValue('')
    expect(reader).toHaveAttribute('title', 'Reader: detect automatically')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Detect automatically',
      'Xenium',
      'Atera',
      'Visium',
      'Visium HD',
      'MERSCOPE',
      'CosMx',
      'H5AD',
      'SpatialData',
      'Image',
    ])
    expect(reader.parentElement).not.toHaveClass('dataset-reader--chosen')

    fireEvent.change(reader, { target: { value: 'h5ad' } })
    expect(open.onDatasetReaderChange).toHaveBeenCalledWith('h5ad')
    fireEvent.change(reader, { target: { value: '' } })
    expect(open.onDatasetReaderChange).toHaveBeenLastCalledWith(null)
  })

  it('marks a chosen reader and submits it with the address', () => {
    const { open } = testDatasetInfoModel({
      open: { datasetUrl: 'https://example.test/f/7', datasetReader: 'image' },
    })
    const submitted = vi.fn()
    render(
      <OpenDatasetForm
        open={{
          ...open,
          onSubmit: (event) => {
            event.preventDefault()
            submitted(new FormData(event.currentTarget).get('datasetReader'))
          },
        }}
      />,
    )
    const reader = screen.getByRole('combobox', { name: 'Reader' })

    expect(reader).toHaveAttribute('title', 'Reader: Image, in place of detection')
    expect(reader.parentElement).toHaveClass('dataset-reader--chosen')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    expect(submitted).toHaveBeenCalledWith('image')
  })
})

describe('OpenDatasetForm focus', () => {
  it('moves from Load Dataset, off while the dataset loads, to the address (EXP-316)', () => {
    const form = (isLoading: boolean) => (
      <OpenDatasetForm
        open={
          testDatasetInfoModel({
            open: { datasetUrl: 'https://example.test/run', isLoading },
          }).open
        }
      />
    )
    const { rerender } = render(form(false))
    const load = screen.getByRole('button', { name: 'Load Dataset' })
    load.focus()
    fireEvent.click(load)

    rerender(form(true))
    expect(screen.getByRole('button', { name: 'Loading…' })).toBeDisabled()
    expect(screen.getByLabelText('Dataset or image URL')).toHaveFocus()
  })
})

describe('OpenDatasetForm addresses', () => {
  it.each(['/data/run.h5ad', './run-1', 'bucket.test/run.h5ad'])(
    'leaves %s for the app to check, as the browser would refuse it',
    (address) => {
      const { open } = testDatasetInfoModel({ open: { datasetUrl: address } })
      render(<OpenDatasetForm open={open} />)

      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(open.onSubmit).toHaveBeenCalledTimes(1)
    },
  )
})

describe('Boundary limit', () => {
  function renderLimit() {
    const { open } = testDatasetInfoModel({ open: { boundaryCellLimit: 2_500 } })
    render(<OpenDatasetForm open={open} />)
    const input = screen.getByRole<HTMLInputElement>('spinbutton', {
      name: 'Boundary limit',
    })
    return { open, input }
  }

  it('can be emptied while a number is typed, and keeps the limit if left empty', () => {
    const { open, input } = renderLimit()

    fireEvent.change(input, { target: { value: '' } })
    expect(input.value).toBe('')
    fireEvent.blur(input)

    expect(open.onBoundaryCellLimitChange).not.toHaveBeenCalled()
    expect(input.value).toBe('2500')
  })

  it('applies the typed number when the field is left', () => {
    const { open, input } = renderLimit()

    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.change(input, { target: { value: '10000' } })
    expect(open.onBoundaryCellLimitChange).not.toHaveBeenCalled()
    fireEvent.blur(input)

    expect(open.onBoundaryCellLimitChange).toHaveBeenCalledTimes(1)
    expect(open.onBoundaryCellLimitChange).toHaveBeenCalledWith(10_000)
  })

  it('applies on Enter without loading the dataset', () => {
    const { open, input } = renderLimit()

    fireEvent.change(input, { target: { value: '8000' } })
    // A browser submits the form on Enter in a field unless the key is
    // cancelled; jsdom does not, so the cancel is what is checked.
    const notCancelled = fireEvent.keyDown(input, { key: 'Enter' })

    expect(notCancelled).toBe(false)
    expect(open.onBoundaryCellLimitChange).toHaveBeenCalledWith(8_000)
    expect(open.onSubmit).not.toHaveBeenCalled()
  })

  it('puts the limit back on Escape', () => {
    const { open, input } = renderLimit()

    fireEvent.change(input, { target: { value: '9' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('2500')
    fireEvent.blur(input)

    expect(open.onBoundaryCellLimitChange).not.toHaveBeenCalled()
  })
})

describe('Simplify outlines', () => {
  it('turns large outline sets simplification off and on beside the Boundary limit', () => {
    const { open } = testDatasetInfoModel()
    const { rerender } = render(<OpenDatasetForm open={open} />)
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Simplify outlines',
    })

    expect(checkbox.checked).toBe(true)
    fireEvent.click(checkbox)
    expect(open.onSimplifyOutlinesChange).toHaveBeenCalledWith(false)

    rerender(<OpenDatasetForm open={{ ...open, simplifyOutlines: false }} />)
    expect(checkbox.checked).toBe(false)
    expect(
      screen.getByRole('button', { name: 'About Simplify outlines' }),
    ).toHaveAccessibleDescription(SIMPLIFY_OUTLINES_HELP)
  })

  it('has a switch for Settings', () => {
    const { open } = testDatasetInfoModel()
    render(<SimplifyOutlinesSwitch open={open} />)
    const control = screen.getByRole('switch', { name: 'Simplify outlines' })

    expect(control).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(control)
    expect(open.onSimplifyOutlinesChange).toHaveBeenCalledWith(false)
  })
})

describe('DatasetViewOptions', () => {
  it('leaves section controls to the layer panel (15.2-C)', () => {
    render(<DatasetViewOptions viewOptions={VISIUM_VIEW_OPTIONS} />)

    expect(screen.getByTitle('Visium library to show')).toBeInTheDocument()
    expect(screen.queryByTitle('Visium tissue image to show')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Show off-tissue spots')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Bin size' })).not.toBeInTheDocument()
  })
})

describe('Visium section blocks', () => {
  it('render the tissue image, off-tissue spots and bin size on their own', () => {
    render(
      <>
        <VisiumTissueImageSelect visium={VISIUM_VIEW_OPTIONS.visium} />
        <VisiumOffTissueToggle visium={VISIUM_VIEW_OPTIONS.visium} />
        <VisiumHdBinControls visiumHd={VISIUM_VIEW_OPTIONS.visiumHd} />
      </>,
    )

    fireEvent.change(screen.getByTitle('Visium tissue image to show'), {
      target: { value: 'lowres' },
    })
    fireEvent.click(screen.getByLabelText('Show off-tissue spots'))
    fireEvent.click(screen.getByRole('button', { name: '8 µm' }))

    expect(VISIUM_VIEW_OPTIONS.visium.onImageChange).toHaveBeenCalledWith('lowres')
    expect(VISIUM_VIEW_OPTIONS.visium.onViewChange).toHaveBeenCalledWith({
      showOffTissue: true,
    })
    expect(VISIUM_VIEW_OPTIONS.visiumHd.onBinSizeChange).toHaveBeenCalledWith(8)
  })

  it('name the drawn tier in Active bins while another loads or after it fails', () => {
    const ready16: VisiumHdControlState = {
      status: 'ready',
      url: 'https://example.test/visium-hd',
      selectedBinSize: 16,
      options: [
        { size: 16, available: true, disabled: false, binCount: 54_504 },
        { size: 8, available: true, disabled: false },
        { size: 2, available: true, disabled: false },
      ],
      binCount: 54_504,
    }
    const loading2 = visiumHdControlLoading(ready16, 2)
    const activeBins = (state: VisiumHdControlState) => {
      const { visiumHd } = testDatasetInfoModel({
        viewOptions: { visiumHd: { state } },
      }).viewOptions
      const { unmount } = render(<VisiumHdBinControls visiumHd={visiumHd} />)
      const text = screen.getByText('Active bins').nextElementSibling?.textContent
      unmount()
      return text
    }

    expect(activeBins(ready16)).toBe('54,504 at 16 µm')
    expect(activeBins(loading2)).toBe('54,504 at 16 µm view; 2 µm selected')
    expect(activeBins(visiumHdControlFailed(loading2, 'Read failed'))).toBe(
      '54,504 at 16 µm view; 2 µm selected',
    )
  })

  it('render nothing for other platforms', () => {
    const { container } = render(
      <>
        <VisiumTissueImageSelect visium={testDatasetInfoModel().viewOptions.visium} />
        <VisiumOffTissueToggle visium={testDatasetInfoModel().viewOptions.visium} />
        <VisiumHdBinControls visiumHd={testDatasetInfoModel().viewOptions.visiumHd} />
      </>,
    )

    expect(container).toBeEmptyDOMElement()
  })
})

describe('AteraImageSelect', () => {
  it('switches between the 2D image and the 3D DAPI stack', () => {
    const onImageChange = vi.fn()
    render(
      <AteraImageSelect
        atera={{
          state: { status: 'ready', choice: '2d' },
          disabled: false,
          onImageChange,
        }}
      />,
    )

    const select = screen.getByLabelText('Morphology')
    expect(select).toHaveValue('2d')
    fireEvent.change(select, { target: { value: '3d' } })
    expect(onImageChange).toHaveBeenCalledWith('3d')
  })

  it('renders nothing without a 3D stack', () => {
    const { container } = render(
      <AteraImageSelect atera={testDatasetInfoModel().viewOptions.atera} />,
    )

    expect(container).toBeEmptyDOMElement()
  })
})
