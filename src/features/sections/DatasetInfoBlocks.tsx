import { useId, useRef, useState, type KeyboardEvent } from 'react'
import {
  ActivityLog,
  DataAccessNotes,
  DatasetDiagnosticsPanel,
  DownloadIcon,
  ErrorSummary,
} from '../../components/AppStatusPanels'
import {
  CogIcon,
  Disclosure,
  InfoTip,
  Select,
  Switch,
  type SelectOption,
} from '../../components/ui'
import { classNames } from '../../components/ui/classNames'
import { useKeepFocus } from '../../components/ui/useKeepFocus'
import { BOUNDARY_LIMIT_HELP, SIMPLIFY_OUTLINES_HELP } from '../shell/helpText'
import { isH5Url } from '../store-structure/h5StructureModel'
import { isParquetUrl } from '../store-structure/parquetStructureModel'
import {
  isFolderBrowsableAddress,
  isZarrStoreUrl,
} from '../store-structure/storeStructureModel'
import {
  DATASET_READER_NAMES,
  DATASET_READERS,
  parseDatasetReader,
} from '../../datasets/datasetReader'
import type { SpatialDataSelection } from '../../datasets/spatialDataDataset'
import {
  AWS_S3_REGIONS,
  DEFAULT_S3_REGION,
  hasS3Settings,
  isS3Address,
  parseS3Address,
  parseS3Style,
  previewS3Address,
  type S3AddressingStyle,
  type S3Settings,
} from '../../utils/s3Address'
import { formatVisiumUnits, type VisiumImageKind } from '../../datasets/visiumFormat'
import type { VisiumHdBinSizeMicrometers } from '../../datasets/visiumHdDataset'
import type { DatasetManifestAbout } from '../dataset/datasetManifestModel'
import { formatMerscopeImageSize } from '../dataset/merscopeImageModel'
import type { AteraImageChoice } from '../dataset/ateraImageModel'
import type { SpatialDataControlState } from '../dataset/spatialDataModel'
import { visiumHdBinSizeLabel, type VisiumHdControlState } from '../dataset/visiumHdModel'
import {
  visiumImageLabel,
  visiumSourceLabel,
  type VisiumControlState,
} from '../dataset/visiumModel'
import type {
  DatasetDiagnosticsModel,
  DatasetViewOptionsModel,
  OpenDatasetModel,
  S3AccessModel,
} from './datasetInfoModel'
import { s3DestinationLabel } from '../../data/s3Access'

// The files Browse Local File offers first: HDF5 by name (`isH5FileName`).
const H5_FILE_ACCEPT = '.h5,.h5ad,.hdf5,.loom,.he5'

// The dataset menu and info drawer put the boundary limit under Advanced (15.2-F), since it
// rarely changes and Settings has it too.
export function OpenDatasetForm({
  open,
  boundaryLimit = 'inline',
  browseLocalFile = false,
  addressErrorId,
}: {
  readonly open: OpenDatasetModel
  // The start screen leaves it to Settings.
  readonly boundaryLimit?: 'inline' | 'advanced' | 'none' | undefined
  // Browse Local File is hidden for now; the picker still works when shown.
  readonly browseLocalFile?: boolean | undefined
  // The element that says why this address failed to load: the address is
  // marked invalid and described by it (ISS-042).
  readonly addressErrorId?: string | undefined
}) {
  const datasetInputId = useId()
  const morphologyInputId = useId()
  const boundaryLimitInputId = useId()
  const simplifyOutlinesInputId = useId()
  const localFileInputId = useId()
  const datasetInputRef = useRef<HTMLInputElement>(null)
  // Load Dataset turns itself off while the dataset loads; focus goes to the
  // address.
  const keepFocus = useKeepFocus(() => datasetInputRef.current)
  const boundaryLimitField = (
    <>
      <div className="ui-label-row">
        <label htmlFor={boundaryLimitInputId}>Boundary limit</label>
        <InfoTip title="Boundary limit">{BOUNDARY_LIMIT_HELP}</InfoTip>
      </div>
      <BoundaryLimitInput id={boundaryLimitInputId} open={open} />
      <div className="ui-label-row">
        <label className="dataset-toggle" htmlFor={simplifyOutlinesInputId}>
          <input
            id={simplifyOutlinesInputId}
            name="simplifyOutlines"
            type="checkbox"
            checked={open.simplifyOutlines}
            title="Draw large outline sets with fewer vertices while zoomed out"
            onChange={(event) => {
              open.onSimplifyOutlinesChange(event.currentTarget.checked)
            }}
          />
          <span>Simplify outlines</span>
        </label>
        <InfoTip title="Simplify outlines">{SIMPLIFY_OUTLINES_HELP}</InfoTip>
      </div>
    </>
  )

  // The app checks the address itself and says why it cannot be read; the
  // browser's URL check would refuse the same-site paths it accepts
  // (`/data/run.h5ad`, `./run-1`) before the app sees them.
  return (
    <form className="dataset-form" noValidate onSubmit={open.onSubmit}>
      <label htmlFor={datasetInputId}>Dataset or image URL</label>
      <span className="dataset-url-field">
        <input
          ref={datasetInputRef}
          id={datasetInputId}
          name="datasetUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={open.datasetUrl}
          placeholder="https://bucket.example/output-or-image.ome.tif"
          title="Dataset or image URL, or an S3 address (s3://bucket/key)"
          aria-invalid={addressErrorId === undefined ? undefined : true}
          aria-describedby={addressErrorId}
          onChange={(event) => {
            open.onDatasetUrlChange(event.currentTarget.value)
          }}
        />
        <DatasetReaderMenu open={open} />
      </span>
      <S3AddressFields open={open} />
      <label className="dataset-toggle" htmlFor={morphologyInputId}>
        <input
          id={morphologyInputId}
          name="loadMorphologyImage"
          type="checkbox"
          checked={open.shouldLoadMorphology}
          title="Toggle morphology image loading"
          onChange={(event) => {
            open.onShouldLoadMorphologyChange(event.currentTarget.checked)
          }}
        />
        <span>{open.morphologyLabel}</span>
      </label>
      {boundaryLimit === 'none' ? null : boundaryLimit === 'inline' ? (
        boundaryLimitField
      ) : (
        <Disclosure
          title="Advanced dataset options"
          summary="Advanced"
          className="dataset-form-advanced"
        >
          {boundaryLimitField}
        </Disclosure>
      )}
      <div className="dataset-form-actions">
        <button
          type="submit"
          disabled={open.isLoading}
          title="Load dataset or image"
          onClick={() => {
            keepFocus()
          }}
        >
          {open.isLoading ? 'Loading…' : 'Load Dataset'}
        </button>
        {/* Both Browse buttons stay, off where the address cannot be
            browsed, so Load Dataset keeps its place while typing and the
            form shows that browsing is there (a11y-ui review ISS-155). */}
        {isZarrStoreUrl(open.datasetUrl) || open.zarrStoreAtAddress ? (
          <button
            type="button"
            className="dataset-browse"
            title="Browse the groups and arrays in this Zarr store without loading it"
            onClick={() => {
              open.onBrowseStructure(open.datasetUrl.trim())
            }}
          >
            Browse Store
          </button>
        ) : (
          <button
            type="button"
            className="dataset-browse"
            disabled={!isParquetUrl(open.datasetUrl) && !isH5Url(open.datasetUrl)}
            title={
              isParquetUrl(open.datasetUrl)
                ? 'Browse the columns, row groups and metadata of this Parquet file without loading it'
                : isH5Url(open.datasetUrl)
                  ? 'Browse the groups, datasets and attributes of this HDF5 file without loading it'
                  : 'Type the address of an HDF5 or Parquet file, or a Zarr store, to browse it without loading it'
            }
            onClick={() => {
              open.onBrowseStructure(open.datasetUrl.trim())
            }}
          >
            Browse File
          </button>
        )}
        <button
          type="button"
          className="dataset-browse"
          disabled={!isFolderBrowsableAddress(open.datasetUrl)}
          title={
            isFolderBrowsableAddress(open.datasetUrl)
              ? 'List the folder this address is in, with its other files and folders, where the host allows listing'
              : 'Type the address of a file or folder to list the folder it is in'
          }
          onClick={() => {
            open.onBrowseFolder(open.datasetUrl.trim())
          }}
        >
          Browse Folder
        </button>
        {browseLocalFile ? (
          <span className="file-action">
            <label
              className="secondary-file-action dataset-browse"
              htmlFor={localFileInputId}
              title="Browse an HDF5 file on this computer without loading it; it is read in place, not uploaded"
            >
              Browse Local File
            </label>
            <input
              id={localFileInputId}
              className="visually-hidden-file"
              type="file"
              accept={H5_FILE_ACCEPT}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''

                if (file !== undefined) open.onBrowseLocalFile(file)
              }}
            />
          </span>
        ) : null}
      </div>
    </form>
  )
}

// How an S3 address in the field is read: the endpoint, region and
// addressing beside it, shown while the field holds one or a setting is
// changed, and the HTTPS address it is read at, unsigned. Left empty, Amazon
// S3 in us-east-1. A changed setting is another place to read from, so it
// applies when the address is loaded again.
function S3AddressFields({ open }: { readonly open: OpenDatasetModel }) {
  const endpointId = useId()
  const regionId = useId()
  const regionsId = useId()
  const previewId = useId()
  const address = open.datasetUrl.trim()
  const settings = open.s3Settings
  const s3 = isS3Address(address)

  if (!s3 && !hasS3Settings(settings)) return null

  const preview = s3 ? previewS3Address(address, settings) : null
  const change = open.onS3SettingsChange

  return (
    <fieldset className="dataset-s3" aria-describedby={previewId}>
      <legend>S3 endpoint</legend>
      <label htmlFor={endpointId}>Endpoint</label>
      <input
        id={endpointId}
        name="s3Endpoint"
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={settings.endpoint ?? ''}
        placeholder="Amazon S3"
        title="An S3-compatible endpoint, such as https://cog.sanger.ac.uk; empty for Amazon S3"
        onChange={(event) => {
          change(withSetting(settings, 'endpoint', event.currentTarget.value))
        }}
      />
      <label htmlFor={regionId}>Region</label>
      <input
        id={regionId}
        name="s3Region"
        type="text"
        list={regionsId}
        autoComplete="off"
        spellCheck={false}
        value={settings.region ?? ''}
        placeholder={DEFAULT_S3_REGION}
        title={`The bucket's region; empty for ${DEFAULT_S3_REGION}`}
        onChange={(event) => {
          change(withSetting(settings, 'region', event.currentTarget.value))
        }}
      />
      <datalist id={regionsId}>
        {AWS_S3_REGIONS.map((region) => (
          <option key={region} value={region} />
        ))}
      </datalist>
      <Select
        className="dataset-s3-style"
        title="Whether the bucket goes in the host or in the path"
        label="Addressing"
        value={settings.style ?? ''}
        options={S3_STYLE_OPTIONS}
        onChange={(style) => {
          change(withSetting(settings, 'style', style))
        }}
      />
      <output id={previewId} className="dataset-s3-preview" htmlFor={endpointId}>
        {preview === null ? (
          'Applies to S3 addresses (s3://bucket/key).'
        ) : 'url' in preview ? (
          <>
            Reads <span className="dataset-s3-url">{preview.url}</span>
          </>
        ) : (
          <span className="dataset-s3-error">{preview.error}</span>
        )}
      </output>
      <PrivateBucketFields
        access={open.s3Access}
        settings={settings}
        addressBucket={s3 ? s3BucketOf(address) : undefined}
      />
    </fieldset>
  )
}

// Credentials for a private bucket, bound to the bucket named here and the
// endpoint, region and addressing above, and to nothing else. They stay in
// this tab's memory: the fields are emptied once applied, and are left out
// of the form, so Load Dataset never sends them. The button names the
// destination before anything is applied; each bucket with credentials is
// listed with Replace and Disconnect.
function PrivateBucketFields({
  access,
  settings,
  addressBucket,
}: {
  readonly access: S3AccessModel
  readonly settings: S3Settings
  readonly addressBucket: string | undefined
}) {
  const bucketId = useId()
  const keyId = useId()
  const secretId = useId()
  const tokenId = useId()
  const expiresId = useId()
  const [open, setOpen] = useState(false)
  const [bucket, setBucket] = useState<string | null>(null)
  const [accessKeyId, setAccessKeyId] = useState('')
  const [secretAccessKey, setSecretAccessKey] = useState('')
  const [sessionToken, setSessionToken] = useState('')
  const [expires, setExpires] = useState('')
  const [status, setStatus] = useState<{
    readonly error: boolean
    readonly text: string
  } | null>(null)
  const shownBucket = (bucket ?? addressBucket ?? '').trim()
  const destination = { bucket: shownBucket, settings }
  const label = shownBucket === '' ? undefined : s3DestinationLabel(destination)

  const apply = () => {
    if (label === undefined) {
      setStatus({
        error: true,
        text: 'Give the bucket, and an endpoint and region that make an address.',
      })
      return
    }

    const expiration = expires.trim() === '' ? undefined : new Date(expires)

    if (expiration !== undefined && Number.isNaN(expiration.getTime())) {
      setStatus({ error: true, text: 'The expiry is not a date and time.' })
      return
    }

    try {
      access.onGrant(destination, {
        accessKeyId,
        secretAccessKey,
        ...(sessionToken.trim() === '' ? {} : { sessionToken }),
        ...(expiration === undefined ? {} : { expiration }),
      })
    } catch (error) {
      setStatus({
        error: true,
        text: error instanceof Error ? error.message : String(error),
      })
      return
    }

    setAccessKeyId('')
    setSecretAccessKey('')
    setSessionToken('')
    setExpires('')
    setStatus({
      error: false,
      text: `Reading ${label} with these credentials, in this tab only.`,
    })
  }
  // Enter applies the credentials; it never submits Load Dataset with them.
  const applyOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      apply()
    }
  }

  return (
    <div className="dataset-s3-access">
      {access.grants.length === 0 ? null : (
        <ul className="dataset-s3-grants" aria-label="Buckets with credentials">
          {access.grants.map((grant) => (
            <li key={grant.generation}>
              <span>{grant.label}</span>
              <button
                type="button"
                className="dataset-browse"
                title={`Give other credentials for ${grant.label}`}
                onClick={() => {
                  setBucket(grant.bucket)
                  setStatus(null)
                  setOpen(true)
                }}
              >
                Replace
              </button>
              <button
                type="button"
                className="dataset-browse"
                title={`Forget the credentials for ${grant.label}`}
                onClick={() => {
                  access.onRevoke(grant)
                  setStatus({ error: false, text: `Disconnected ${grant.label}.` })
                }}
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
      <Disclosure
        title="Private bucket"
        summary="Credentials for a private bucket"
        className="dataset-s3-credentials"
        open={open}
        onOpenChange={setOpen}
      >
        <p className="dataset-s3-note">
          Kept in this tab only: never saved, shared or put in a link. Reloading needs
          them again.
        </p>
        <label htmlFor={bucketId}>Bucket</label>
        <input
          id={bucketId}
          type="text"
          title="The bucket these credentials read, as in s3://bucket/key"
          autoComplete="off"
          spellCheck={false}
          value={shownBucket}
          onChange={(event) => {
            setBucket(event.currentTarget.value)
          }}
          onKeyDown={applyOnEnter}
        />
        <label htmlFor={keyId}>Access key ID</label>
        <input
          id={keyId}
          type="text"
          title="The access key ID, such as AKIA… or ASIA… for temporary credentials"
          autoComplete="off"
          spellCheck={false}
          value={accessKeyId}
          onChange={(event) => {
            setAccessKeyId(event.currentTarget.value)
          }}
          onKeyDown={applyOnEnter}
        />
        <label htmlFor={secretId}>Secret access key</label>
        <input
          id={secretId}
          type="password"
          title="The secret access key; kept in this tab only"
          autoComplete="off"
          spellCheck={false}
          value={secretAccessKey}
          onChange={(event) => {
            setSecretAccessKey(event.currentTarget.value)
          }}
          onKeyDown={applyOnEnter}
        />
        <label htmlFor={tokenId}>Session token (optional)</label>
        <input
          id={tokenId}
          type="password"
          title="The session token of temporary credentials; empty for long-term keys"
          autoComplete="off"
          spellCheck={false}
          value={sessionToken}
          onChange={(event) => {
            setSessionToken(event.currentTarget.value)
          }}
          onKeyDown={applyOnEnter}
        />
        <label htmlFor={expiresId}>Credentials expire (optional)</label>
        <input
          id={expiresId}
          type="datetime-local"
          title="When temporary credentials end, in local time; reads stop then"
          step="1"
          value={expires}
          onChange={(event) => {
            setExpires(event.currentTarget.value)
          }}
          onKeyDown={applyOnEnter}
        />
        <button
          type="button"
          className="dataset-browse"
          title="Sign reads of this bucket with these credentials, in this tab only"
          disabled={accessKeyId.trim() === '' || secretAccessKey.trim() === ''}
          onClick={apply}
        >
          {label === undefined ? 'Use credentials' : `Use for ${label}`}
        </button>
      </Disclosure>
      {status === null ? null : (
        <p
          className={status.error ? 'dataset-s3-error' : 'dataset-s3-preview'}
          role={status.error ? 'alert' : 'status'}
        >
          {status.text}
        </p>
      )}
    </div>
  )
}

// The bucket an S3 address names, for the credentials' bucket field.
function s3BucketOf(address: string): string | undefined {
  try {
    return parseS3Address(address).bucket
  } catch {
    return undefined
  }
}

const S3_STYLE_OPTIONS: readonly SelectOption<'' | S3AddressingStyle>[] = [
  { value: '', label: 'Automatic' },
  { value: 'virtual', label: 'Virtual-hosted (bucket.host)' },
  { value: 'path', label: 'Path-style (host/bucket)' },
]

function withSetting(
  settings: S3Settings,
  key: 'endpoint' | 'region' | 'style',
  value: string,
): S3Settings {
  const next: { endpoint?: string; region?: string; style?: S3AddressingStyle } = {
    ...settings,
  }

  if (key === 'style') {
    const style = parseS3Style(value)
    if (style === undefined) delete next.style
    else next.style = style
  } else if (value === '') {
    delete next[key]
  } else {
    next[key] = value
  }

  return next
}

// The reader the address opens with, for advanced use: a cog at the end of
// the address field over a select the system draws, so it takes no room
// and the form looks the same until it is used. Detection is the default and
// the way in; a chosen reader is marked on the cog.
function DatasetReaderMenu({ open }: { readonly open: OpenDatasetModel }) {
  const reader = open.datasetReader
  const title =
    reader === null
      ? 'Reader: detect automatically'
      : `Reader: ${DATASET_READER_NAMES[reader]}, in place of detection`

  return (
    <span
      className={classNames(
        'dataset-reader',
        reader !== null && 'dataset-reader--chosen',
      )}
    >
      <CogIcon />
      <select
        name="datasetReader"
        aria-label="Reader"
        title={title}
        value={reader ?? ''}
        onChange={(event) => {
          open.onDatasetReaderChange(parseDatasetReader(event.currentTarget.value))
        }}
      >
        <option value="">Detect automatically</option>
        {DATASET_READERS.map((option) => (
          <option key={option} value={option}>
            {DATASET_READER_NAMES[option]}
          </option>
        ))}
      </select>
    </span>
  )
}

// The boundary limit as typed, applied on Enter or blur, as NumberField is:
// a box emptied to type a new number applied 50,000 at once, whatever the
// device's limit, and Enter in the Open form loaded the dataset. Escape
// puts the limit back.
function BoundaryLimitInput({
  id,
  open,
}: {
  readonly id: string
  readonly open: OpenDatasetModel
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const revertedRef = useRef(false)

  const commit = () => {
    const typed = draft
    setDraft(null)
    if (revertedRef.current) {
      revertedRef.current = false
      return
    }
    if (typed === null || typed.trim() === '') return
    const value = Number(typed)
    if (Number.isFinite(value) && value !== open.boundaryCellLimit) {
      open.onBoundaryCellLimitChange(value)
    }
  }

  return (
    <input
      id={id}
      name="boundaryCellLimit"
      type="number"
      inputMode="numeric"
      min="1"
      max={open.maxBoundaryCellLimit}
      step="1"
      autoComplete="off"
      value={draft ?? String(open.boundaryCellLimit)}
      title="Boundary cell limit"
      disabled={open.boundaryLimitDisabled}
      onChange={(event) => {
        revertedRef.current = false
        setDraft(event.currentTarget.value)
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape') {
          revertedRef.current = draft !== null
          setDraft(null)
        }
      }}
    />
  )
}

// Simplify outlines, for Settings beside the boundary limit.
export function SimplifyOutlinesSwitch({ open }: { readonly open: OpenDatasetModel }) {
  return (
    <Switch
      title={SIMPLIFY_OUTLINES_HELP}
      label="Simplify outlines"
      checked={open.simplifyOutlines}
      onChange={open.onSimplifyOutlinesChange}
    />
  )
}

// The boundary limit alone, for Settings (15.2-B).
export function BoundaryLimitField({ open }: { readonly open: OpenDatasetModel }) {
  const inputId = useId()

  return (
    <div className="shell-setting-field">
      <div className="ui-label-row">
        <label htmlFor={inputId}>Boundary limit</label>
        <InfoTip title="Boundary limit">{BOUNDARY_LIMIT_HELP}</InfoTip>
      </div>
      <BoundaryLimitInput id={inputId} open={open} />
    </div>
  )
}

// The Visium summary and library, and the SpatialData view, whichever the
// dataset has: the info drawer's View options (15.2-F). Visium HD bin size,
// the Visium tissue image and off-tissue spots are in their layer sections.
export function DatasetViewOptions({
  viewOptions: { spatialData, visium },
}: {
  readonly viewOptions: DatasetViewOptionsModel
}) {
  return (
    <>
      {visium.state.status === 'idle' ? null : (
        <VisiumDatasetControls visium={visium} state={visium.state} />
      )}
      {spatialData.state.status === 'idle' ? null : (
        <SpatialDataDatasetControls
          key={`${spatialData.state.coordinateSystem}:${spatialData.state.units.micrometersPerUnit.toString()}`}
          state={spatialData.state}
          disabled={spatialData.disabled}
          onSelectionChange={spatialData.onSelectionChange}
        />
      )}
    </>
  )
}

// Diagnose and download, then the diagnostics report, data access notes,
// issues and the activity log.
export function DatasetDiagnostics({
  diagnostics,
}: {
  readonly diagnostics: DatasetDiagnosticsModel
}) {
  return (
    <>
      <div className="dataset-action-row">
        <button
          type="button"
          className="secondary-action"
          disabled={diagnostics.state.status === 'loading' || !diagnostics.canRun}
          title="Diagnose dataset"
          onClick={diagnostics.onRun}
        >
          {diagnostics.state.status === 'loading' ? 'Diagnosing…' : 'Diagnose Dataset'}
        </button>
        <button
          type="button"
          className="secondary-action icon-action"
          aria-label="Download diagnostics"
          title="Download diagnostics"
          onClick={diagnostics.onDownload}
        >
          <DownloadIcon />
        </button>
      </div>
      <DatasetDiagnosticsPanel state={diagnostics.state} />
      <DataAccessNotes
        matrixState={diagnostics.matrixState}
        notices={diagnostics.fallbackNotices}
      />

      <ErrorSummary errors={diagnostics.errors} onRunDiagnostics={diagnostics.onRun} />
      <ActivityLog entries={diagnostics.log} onClear={diagnostics.onClearLog} />
    </>
  )
}

// The deck.gl layer and budget lines (?debug=1).
export function LayerStackLines({
  diagnostics,
}: {
  readonly diagnostics: DatasetDiagnosticsModel
}) {
  const { layerStack } = diagnostics

  if (layerStack === null) {
    return null
  }

  const { performanceBudget } = layerStack

  return (
    <>
      <p>
        {layerStack.deckLayerCount} Deck Layer - deck.gl {layerStack.deckVersion}
      </p>
      <p>
        Budget {performanceBudget.profile} -{' '}
        {performanceBudget.overviewRenderCellLimit.toLocaleString()} cells -{' '}
        {performanceBudget.maxConcurrentTileRequests} tile requests
      </p>
    </>
  )
}

// Name, description, and source from the dataset manifest, or a collection's,
// so viewers know where the data comes from and how to cite it.
export function DatasetAbout({
  about,
  label = 'About this dataset',
}: {
  readonly about: DatasetManifestAbout
  readonly label?: string
}) {
  const { name, description, source } = about
  const sourceLabel = [source?.repository, source?.accession]
    .filter((part) => part !== undefined)
    .join(' ')

  return (
    <section className="dataset-about" aria-label={label}>
      {name === undefined ? null : <strong className="dataset-about-name">{name}</strong>}
      {description === undefined ? null : <p>{description}</p>}
      {source === undefined ? null : (
        <dl>
          {sourceLabel === '' && source.url === undefined ? null : (
            <>
              <dt>Source</dt>
              <dd>
                {source.url === undefined ? (
                  sourceLabel
                ) : (
                  <a href={source.url} target="_blank" rel="noreferrer">
                    {sourceLabel === '' ? source.url : sourceLabel}
                  </a>
                )}
              </dd>
            </>
          )}
          {source.license === undefined ? null : (
            <>
              <dt>Licence</dt>
              <dd>{source.license}</dd>
            </>
          )}
          {source.citation === undefined ? null : (
            <>
              <dt>Cite</dt>
              <dd>{source.citation}</dd>
            </>
          )}
        </dl>
      )}
    </section>
  )
}

// Visium HD's type, bin count and bin size: the Bins section.
export function VisiumHdBinControls({
  visiumHd,
}: {
  readonly visiumHd: DatasetViewOptionsModel['visiumHd']
}) {
  const inputId = useId()

  return (
    <VisiumHdDatasetControls
      inputId={inputId}
      state={visiumHd.state}
      onBinSizeChange={visiumHd.onBinSizeChange}
    />
  )
}

function VisiumHdDatasetControls({
  inputId,
  state,
  onBinSizeChange,
}: {
  readonly inputId: string
  readonly state: VisiumHdControlState
  readonly onBinSizeChange: (binSize: VisiumHdBinSizeMicrometers) => void
}) {
  if (state.status === 'idle') {
    return null
  }

  const selectedOption = state.options.find(
    (option) => option.size === state.selectedBinSize,
  )
  const loadedBinSize = state.loadedBinSize ?? state.selectedBinSize
  const binCount =
    state.binCount?.toLocaleString() ?? selectedOption?.binCount?.toLocaleString() ?? '…'
  const disabledReason = state.options.find(
    (option) => option.size === 2 && option.reason !== undefined,
  )?.reason

  return (
    <section className="visium-hd-controls" aria-label="Visium HD dataset">
      <div className="dataset-platform-row">
        <span>Dataset type</span>
        <strong>Visium HD</strong>
      </div>
      <div className="dataset-platform-row">
        <span>Active bins</span>
        <strong>
          {binCount} at {visiumHdBinSizeLabel(loadedBinSize)}
          {loadedBinSize === state.selectedBinSize
            ? ''
            : ` view; ${visiumHdBinSizeLabel(state.selectedBinSize)} selected`}
        </strong>
      </div>
      <div className="visium-bin-control">
        <span id={inputId}>Bin size</span>
        <div
          className="visium-bin-segmented"
          role="group"
          aria-labelledby={inputId}
          aria-busy={state.status === 'loading'}
        >
          {state.options.map((option) => (
            <button
              key={option.size}
              type="button"
              aria-pressed={option.size === state.selectedBinSize}
              disabled={option.disabled || state.status === 'loading'}
              title={option.reason ?? `${visiumHdBinSizeLabel(option.size)} bins`}
              onClick={() => {
                onBinSizeChange(option.size)
              }}
            >
              {visiumHdBinSizeLabel(option.size)}
            </button>
          ))}
        </div>
      </div>
      {state.status === 'error' ? (
        <p className="visium-hd-note">{state.error ?? 'Visium HD bin load failed.'}</p>
      ) : null}
      {disabledReason === undefined ? null : (
        <p className="visium-hd-note">{disabledReason}</p>
      )}
    </section>
  )
}

function VisiumDatasetControls({
  visium,
  state,
}: {
  readonly visium: VisiumViewModel
  readonly state: LoadedVisiumState
}) {
  const { disabled, onViewChange } = visium
  const { summary } = state
  const offTissue = summary.offTissueSpotCount.toLocaleString()

  return (
    <section className="visium-hd-controls visium-controls" aria-label="Visium dataset">
      <div className="dataset-platform-row">
        <span>Dataset type</span>
        <strong>{visiumSourceLabel(state.source)}</strong>
      </div>
      <div className="dataset-platform-row">
        <span>Spots</span>
        <strong>
          {summary.spotCount.toLocaleString()} × {summary.spotDiameterMicrometers} µm
          {summary.offTissueSpotCount === 0
            ? ''
            : summary.showOffTissue
              ? ` (incl. ${offTissue} off tissue)`
              : ` (${offTissue} off tissue hidden)`}
        </strong>
      </div>
      {summary.libraryIds.length > 1 ? (
        <label className="visium-bin-control">
          <span>Library</span>
          <select
            title="Visium library to show"
            value={state.requestedView?.libraryId ?? summary.libraryId}
            disabled={disabled}
            onChange={(event) => {
              onViewChange({ libraryId: event.currentTarget.value })
            }}
          >
            {summary.libraryIds.map((libraryId) => (
              <option key={libraryId} value={libraryId}>
                {libraryId}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div className="dataset-platform-row">
          <span>Library</span>
          <strong>{summary.libraryId}</strong>
        </div>
      )}
      {summary.chemistry === undefined ? null : (
        <div className="dataset-platform-row">
          <span>Chemistry</span>
          <strong>{summary.chemistry}</strong>
        </div>
      )}
      <div className="dataset-platform-row">
        <span>Scale</span>
        <strong title={`Source: ${summary.units.source}`}>
          {formatVisiumUnits(summary.units)}
        </strong>
      </div>
    </section>
  )
}

type VisiumViewModel = DatasetViewOptionsModel['visium']
type LoadedVisiumState = Exclude<VisiumControlState, { readonly status: 'idle' }>

// The Visium tissue image, for the Image section.
export function VisiumTissueImageSelect({
  visium,
}: {
  readonly visium: VisiumViewModel
}) {
  const { disabled, onImageChange, state } = visium

  if (state.status === 'idle') {
    return null
  }

  const { summary } = state

  return (
    <Select<VisiumImageKind | ''>
      className="ui-field--inline"
      label="Tissue image"
      title="Visium tissue image to show"
      value={state.image ?? ''}
      disabled={disabled || summary.images.length === 0}
      options={[
        { value: '', label: summary.images.length === 0 ? 'None available' : 'None' },
        ...summary.images.map((image) => ({
          value: image,
          label: visiumImageLabel(image),
        })),
      ]}
      onChange={(value) => {
        onImageChange(value === '' ? null : value)
      }}
    />
  )
}

type MerscopeViewModel = DatasetViewOptionsModel['merscope']

// The MERSCOPE stain and z plane, for the Image section. Each is a separate
// pyramid in the .vzg, read whole, so its size is shown.
export function MerscopeImageSelect({
  merscope,
}: {
  readonly merscope: MerscopeViewModel
}) {
  const { disabled, onImageChange, state } = merscope

  if (state.status === 'idle') {
    return null
  }

  const { options, choice } = state
  const stain = options.stains.find((option) => option.stain === choice?.stain)

  return (
    <div className="merscope-image-controls">
      <Select<string>
        className="ui-field--inline"
        label="Stain"
        title="MERSCOPE stain to show"
        value={choice?.stain ?? ''}
        disabled={disabled}
        options={[
          { value: '', label: 'None' },
          ...options.stains.map((option) => ({
            value: option.stain,
            label: option.stain,
          })),
        ]}
        onChange={(value) => {
          const next = options.stains.find((option) => option.stain === value)

          if (next === undefined) {
            onImageChange(null)
            return
          }

          // Keep the plane when the stain has it, else its middle plane.
          const planes = next.planes.map((plane) => plane.z)
          const z =
            choice !== null && planes.includes(choice.z)
              ? choice.z
              : (planes[Math.floor((planes.length - 1) / 2)] ?? 0)
          onImageChange({ stain: next.stain, z })
        }}
      />
      {stain === undefined || choice === null ? null : (
        <Select<string>
          className="ui-field--inline"
          label="Plane"
          title="MERSCOPE z plane to show"
          value={String(choice.z)}
          disabled={disabled}
          options={stain.planes.map((plane) => ({
            value: String(plane.z),
            label: `z${plane.z} (${formatMerscopeImageSize(plane.byteLength)})`,
          }))}
          onChange={(value) => {
            onImageChange({ stain: stain.stain, z: Number(value) })
          }}
        />
      )}
      <p className="merscope-image-note" title={options.fileName}>
        Each stain and plane is read whole from the .vzg.
      </p>
    </div>
  )
}

type AteraViewModel = DatasetViewOptionsModel['atera']

// The Atera 2D image or 3D DAPI stack, for the Image section.
export function AteraImageSelect({ atera }: { readonly atera: AteraViewModel }) {
  const { disabled, onImageChange, state } = atera

  if (state.status === 'idle') {
    return null
  }

  return (
    <Select<AteraImageChoice>
      className="ui-field--inline"
      label="Morphology"
      title="Atera morphology image to show"
      value={state.choice}
      disabled={disabled}
      options={[
        { value: '2d', label: '2D (all stains)' },
        { value: '3d', label: '3D DAPI stack' },
      ]}
      onChange={onImageChange}
    />
  )
}

// Show off-tissue spots, for the Spots section.
export function VisiumOffTissueToggle({ visium }: { readonly visium: VisiumViewModel }) {
  const { disabled, onViewChange, state } = visium

  if (state.status === 'idle' || state.summary.offTissueSpotCount === 0) {
    return null
  }

  return (
    <label className="dataset-toggle">
      <input
        type="checkbox"
        checked={state.requestedView?.showOffTissue ?? state.summary.showOffTissue}
        disabled={disabled}
        title="Show the spots that are not under tissue"
        onChange={(event) => {
          onViewChange({ showOffTissue: event.currentTarget.checked })
        }}
      />
      <span>Show off-tissue spots</span>
    </label>
  )
}

function SpatialDataDatasetControls({
  state,
  disabled,
  onSelectionChange,
}: {
  readonly state: Exclude<SpatialDataControlState, { readonly status: 'idle' }>
  readonly disabled: boolean
  readonly onSelectionChange: (selection: SpatialDataSelection) => void
}) {
  const { units } = state
  const [unitDraft, setUnitDraft] = useState(
    units.source === 'unknown' ? '' : formatMicrometersPerUnit(units.micrometersPerUnit),
  )
  const parsedDraft = Number(unitDraft)
  const draftValid =
    unitDraft.trim() !== '' && Number.isFinite(parsedDraft) && parsedDraft > 0
  const { micrometersPerUnit: _override, ...withoutOverride } = state.selection
  void _override
  const tableSelection =
    state.selection.table === undefined ? {} : { table: state.selection.table }

  return (
    <section
      className="visium-hd-controls spatialdata-controls"
      aria-label="SpatialData view"
    >
      <div className="dataset-platform-row">
        <span>Dataset type</span>
        <strong>SpatialData</strong>
      </div>
      <label className="visium-bin-control">
        <span>Table</span>
        <select
          title="SpatialData table to read cells and genes from"
          value={state.table ?? ''}
          disabled={disabled || state.tables.length < 2}
          onChange={(event) => {
            // A table's regions decide the coordinate system, and with it the
            // image and units, so those are chosen again.
            onSelectionChange({ table: event.currentTarget.value })
          }}
        >
          {state.tables.length === 0 ? <option value="">None</option> : null}
          {state.tables.map((table) => (
            <option key={table} value={table}>
              {table}
            </option>
          ))}
        </select>
      </label>
      <label className="visium-bin-control">
        <span>Coordinate system</span>
        <select
          title="SpatialData coordinate system to show"
          value={state.coordinateSystem}
          disabled={disabled || state.coordinateSystems.length < 2}
          onChange={(event) => {
            // Images and units belong to a coordinate system.
            onSelectionChange({
              ...tableSelection,
              coordinateSystem: event.currentTarget.value,
            })
          }}
        >
          {state.coordinateSystems.map((system) => (
            <option key={system} value={system}>
              {system}
            </option>
          ))}
        </select>
      </label>
      <label className="visium-bin-control">
        <span>Image</span>
        <select
          title="SpatialData image to show as the morphology layer"
          value={state.image ?? ''}
          disabled={disabled || state.images.length < 2}
          onChange={(event) => {
            onSelectionChange({
              ...state.selection,
              coordinateSystem: state.coordinateSystem,
              image: event.currentTarget.value,
            })
          }}
        >
          {state.images.length === 0 ? <option value="">None</option> : null}
          {state.images.map((image) => (
            <option key={image} value={image}>
              {image}
            </option>
          ))}
        </select>
      </label>
      {state.cellLabels.length === 0 || state.cellShapesOptions.length === 0 ? null : (
        <label className="visium-bin-control">
          <span>Cells from</span>
          <select
            title="Place and outline the table's cells by its labels, or by a shapes element matched to the table's instance ids"
            value={state.cellShapes ?? ''}
            disabled={disabled}
            onChange={(event) => {
              const { cellShapes: _previous, ...rest } = state.selection
              void _previous
              const cellShapes = event.currentTarget.value
              onSelectionChange({
                ...rest,
                coordinateSystem: state.coordinateSystem,
                ...(cellShapes === '' ? {} : { cellShapes }),
              })
            }}
          >
            <option value="">Labels {state.cellLabels.join(', ')}</option>
            {state.cellShapesOptions.map((shapes) => (
              <option key={shapes} value={shapes}>
                Shapes {shapes}
              </option>
            ))}
          </select>
        </label>
      )}
      <form
        className="visium-bin-control spatialdata-units-control"
        onSubmit={(event) => {
          event.preventDefault()

          if (draftValid) {
            onSelectionChange({
              ...state.selection,
              coordinateSystem: state.coordinateSystem,
              micrometersPerUnit: parsedDraft,
            })
          }
        }}
      >
        <span title="Micrometers per coordinate-system unit">µm per unit</span>
        <span className="spatialdata-units-inputs">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            aria-label="Micrometers per coordinate-system unit"
            title="Micrometers per coordinate-system unit"
            placeholder="unknown"
            value={unitDraft}
            disabled={disabled}
            onChange={(event) => {
              setUnitDraft(event.currentTarget.value)
            }}
          />
          <button type="submit" disabled={disabled || !draftValid} title="Use this scale">
            Set
          </button>
          <button
            type="button"
            disabled={disabled || units.source !== 'override'}
            title="Use declared or estimated units"
            onClick={() => {
              onSelectionChange({
                ...withoutOverride,
                coordinateSystem: state.coordinateSystem,
              })
            }}
          >
            Auto
          </button>
        </span>
      </form>
      <p className="visium-hd-note">{spatialDataUnitsNote(units)}</p>
    </section>
  )
}

function spatialDataUnitsNote(
  units: Exclude<SpatialDataControlState, { readonly status: 'idle' }>['units'],
): string {
  switch (units.source) {
    case 'override':
      return 'Scale set in the viewer.'
    case 'declared':
      return `Declared by the store (${units.detail}).`
    case 'estimated':
      return `Estimated from ${units.detail}. Set the scale if you know it.`
    case 'unknown':
      return 'Units unknown: distances are in coordinate units. Set µm per unit if you know the pixel size.'
  }
}

function formatMicrometersPerUnit(value: number): string {
  return Number(value.toPrecision(4)).toString()
}
