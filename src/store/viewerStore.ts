import { create } from 'zustand'
import type { DatasetReader } from '../datasets/datasetReader'
import { setActiveS3Settings, type S3Settings } from '../utils/s3Address'

// The Xenium demo, which the start screen offers when the examples cannot be
// read (plan 15.3-A). The address box starts empty.
export const DEMO_DATASET_URL =
  'https://mp33.cog.sanger.ac.uk/public/xenium/output-XETG00155__0033412__Sob23-BRA-0-FFPE-2-s30__20240829__110328'

export interface ViewerViewState {
  readonly target: readonly [number, number, number]
  readonly zoom: number
  readonly minZoom: number
  readonly maxZoom: number
}

export interface ViewerStoreState {
  readonly datasetUrl: string
  // The address field's reader menu: the reader Load Dataset opens the
  // address with, or null to detect it.
  readonly datasetReader: DatasetReader | null
  // The S3 endpoint settings beside the address field: how an S3 address
  // (`s3://bucket/key`) given there, or by a link, is read.
  readonly s3Settings: S3Settings
  readonly viewState: ViewerViewState
  setDatasetUrl(datasetUrl: string): void
  setDatasetReader(datasetReader: DatasetReader | null): void
  setS3Settings(s3Settings: S3Settings): void
  setViewState(viewState: ViewerViewState): void
}

export const initialViewerState: Pick<
  ViewerStoreState,
  'datasetUrl' | 'datasetReader' | 's3Settings' | 'viewState'
> = {
  datasetUrl: '',
  datasetReader: null,
  s3Settings: {},
  viewState: {
    target: [0, 0, 0],
    zoom: 0,
    minZoom: -4,
    maxZoom: 10,
  },
}

export const useViewerStore = create<ViewerStoreState>((set) => ({
  ...initialViewerState,
  setDatasetUrl(datasetUrl) {
    set({ datasetUrl })
  },
  setDatasetReader(datasetReader) {
    set({ datasetReader })
  },
  // At once, so a load started in the same event reads with them.
  setS3Settings(s3Settings) {
    setActiveS3Settings(s3Settings)
    set({ s3Settings })
  },
  setViewState(viewState) {
    set({ viewState })
  },
}))
