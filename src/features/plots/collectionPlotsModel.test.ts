import { describe, expect, it } from 'vitest'
import type { DatasetCollection } from '../../datasets/datasetCollection'
import type {
  CollectionPlotsDatasetState,
  CollectionPlotsSnapshot,
} from './collectionPlots'
import {
  collectionFileStem,
  collectionPlotDatasets,
  collectionPlotsMessage,
  collectionPlotsStatus,
  collectionPlotsView,
  collectionReadTitle,
  labelList,
} from './collectionPlotsModel'
import { DATASET_GROUP_COLOR, type PlotGroup } from './plotsPanelModel'

const MIB = 1024 * 1024

function datasets(...labels: readonly string[]): readonly PlotGroup[] {
  return labels.map((label) => ({
    id: `https://host/${label}`,
    label,
    color: DATASET_GROUP_COLOR,
    kind: 'dataset',
    cellIds: [],
  }))
}

function snapshot(
  states: Readonly<Record<string, CollectionPlotsDatasetState>>,
  plotted: readonly string[] = [],
  geneErrors: Readonly<Record<string, Readonly<Record<string, string>>>> = {},
): CollectionPlotsSnapshot {
  return {
    datasets: new Map(
      Object.entries(states).map(([label, state]) => [`https://host/${label}`, state]),
    ),
    plotted: plotted.map((label) => `https://host/${label}`),
    stats: new Map(),
    geneErrors: new Map(
      Object.entries(geneErrors).map(([label, errors]) => [
        `https://host/${label}`,
        new Map(Object.entries(errors)),
      ]),
    ),
  }
}

describe('collection plots view (Group by › Datasets)', () => {
  it('plots the datasets read, in order, and counts those still reading', () => {
    const view = collectionPlotsView(
      snapshot(
        {
          A: { status: 'ready' },
          B: { status: 'reading' },
          C: { status: 'ready' },
          D: { status: 'waiting' },
        },
        ['A', 'C'],
      ),
      datasets('A', 'B', 'C', 'D'),
      ['Actb'],
    )

    expect(view.groups.map((group) => group.label)).toEqual(['A', 'C'])
    expect(view).toMatchObject({ reading: true, settled: 2, total: 4, confirm: null })
    expect(collectionPlotsStatus(view, 1)).toBe('Reading 2 of 4 datasets')
    expect(collectionPlotsMessage(view)).toBe(
      'Reading the selected genes in each dataset…',
    )
  })

  it('adds up the reads waiting for Read, and names the datasets left out', () => {
    const view = collectionPlotsView(
      snapshot(
        {
          A: { status: 'ready' },
          B: {
            status: 'confirm',
            bytes: 40 * MIB,
            detail: 'The matrix is stored by cell (CSR), so any gene reads all of it.',
          },
          C: {
            status: 'confirm',
            bytes: 60 * MIB,
            detail: 'The matrix is stored by cell (CSR), so any gene reads all of it.',
          },
          D: { status: 'too-large', bytes: 300 * MIB, detail: null },
          E: { status: 'unavailable', reason: 'No cells to plot.' },
          F: { status: 'unavailable', reason: 'No cells to plot.' },
          G: { status: 'error', message: 'Network down' },
        },
        ['A'],
        { A: { Sst: 'Sst is not in /X.' } },
      ),
      datasets('A', 'B', 'C', 'D', 'E', 'F', 'G'),
      ['Actb', 'Sst'],
    )

    expect(view.confirm).toEqual({ datasets: 2, bytes: 100 * MIB })
    expect(view.canRetry).toBe(true)
    expect(view.notes).toEqual([
      'Waiting for Read: B and C. Reading Actb and Sst there reads about 100 MiB of their matrices, uncompressed. The matrix is stored by cell (CSR), so any gene reads all of it.',
      'Not read: D (300 MiB). Each is over the 256 MiB the panel reads from a dataset.',
      'Not plotted: E and F. No cells to plot.',
      'Could not be read: G. Network down',
      'A: Sst is not in /X.',
    ])
    expect(collectionPlotsStatus(view, 2)).toBe('2 genes across 1 dataset')
    expect(collectionReadTitle({ datasets: 2, bytes: 100 * MIB }, ['Actb'])).toBe(
      'Read Actb in 2 datasets: about 100 MiB of their matrices, uncompressed',
    )
  })

  it('waits for Read before any dataset is plotted', () => {
    const view = collectionPlotsView(
      snapshot({ A: { status: 'confirm', bytes: 40 * MIB, detail: null } }),
      datasets('A'),
      ['Actb'],
    )

    expect(collectionPlotsStatus(view, 1)).toBe('Waiting for Read')
    expect(collectionPlotsMessage(view)).toBe('Read to plot the datasets waiting for it.')
  })

  it('lists at most five labels', () => {
    expect(labelList(['A'])).toBe('A')
    expect(labelList(['A', 'B', 'C'])).toBe('A, B and C')
    expect(labelList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D and E')
    expect(labelList(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('A, B, C, D and 2 more')
  })

  it('names the datasets as the bar does, in the collection’s order', () => {
    const collection: DatasetCollection = {
      url: 'https://host/study/collection.json',
      datasets: [
        {
          path: 'b.zarr',
          url: 'https://host/study/b.zarr',
          name: 'Section B',
          group: 'Sham',
        },
        { path: 'a.h5ad', url: 'https://host/study/a.h5ad', group: 'Injured' },
      ],
    }

    expect(collectionPlotDatasets(collection)).toEqual([
      { url: 'https://host/study/b.zarr', label: 'Section B' },
      { url: 'https://host/study/a.h5ad', label: 'a.h5ad' },
    ])
  })

  it('names exported files after the collection', () => {
    expect(collectionFileStem('https://host/study/collection.json', 'SPCOX')).toBe(
      'SPCOX',
    )
    expect(
      collectionFileStem('https://host/Burnside%20SCI/collection.json', undefined),
    ).toBe('Burnside SCI')
    expect(collectionFileStem('https://host/study/sections.json', undefined)).toBe(
      'sections',
    )
  })
})
