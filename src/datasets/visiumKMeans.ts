import type { Annotation, AnnotationGroupOption } from '../data/annotation'
import { isListedAsMissing } from '../data/folderListing'
import { fetchHead, noteReadableResponse } from '../data/hostResponses'
import { readMaybeGzipText } from '../data/readMaybeGzipText'
import type { SpatialElementId } from './spatialDataset'
import { parseVisiumClustersCsv } from './visiumFormat'

// Space Ranger's k-means clusterings of a standard Visium run (plan 14):
// `analysis/clustering/kmeans_{k}_clusters/clusters.csv` for k from 2 to
// 10, beside graphclust, with the `gene_expression_` prefix since Space
// Ranger 2.0. They are listed as sets by asking for each file's head, and
// a file is read only when its set is chosen.

export const VISIUM_KMEANS_CLUSTER_COUNTS: readonly number[] = Array.from(
  { length: 9 },
  (_, index) => index + 2,
)

const GROUP_ID_PREFIX = 'analysis:kmeans-'
const GRAPHCLUST_PATH =
  /\/analysis\/clustering\/(gene_expression_)?graphclust\/clusters\.csv$/u

export interface VisiumKMeansClustering {
  readonly k: number
  readonly url: string
}

// The k-means file beside a graphclust `clusters.csv`, in the same layout;
// null for a clusters file elsewhere, such as one a manifest names.
export function visiumKMeansUrl(graphclustUrl: string, k: number): string | null {
  const match = GRAPHCLUST_PATH.exec(graphclustUrl)

  if (match === null) {
    return null
  }

  const prefix = match[1] ?? ''

  return `${graphclustUrl.slice(0, match.index)}/analysis/clustering/${prefix}kmeans_${k.toString()}_clusters/clusters.csv`
}

export function visiumKMeansGroupId(k: number): string {
  return `${GROUP_ID_PREFIX}${k.toString()}`
}

export function parseVisiumKMeansGroupId(groupId: string | undefined): number | null {
  if (groupId?.startsWith(GROUP_ID_PREFIX) !== true) {
    return null
  }

  const k = Number(groupId.slice(GROUP_ID_PREFIX.length))

  return VISIUM_KMEANS_CLUSTER_COUNTS.includes(k) ? k : null
}

export function visiumKMeansGroups(
  clusterings: readonly VisiumKMeansClustering[],
): readonly AnnotationGroupOption[] {
  return clusterings.map(({ k }) => ({
    id: visiumKMeansGroupId(k),
    label: visiumKMeansLabel(k),
    groupingName: `kmeans_${k.toString()}_clusters`,
    groupCount: k,
  }))
}

// The k-means files the run has: the layout is found with k = 2, trying the
// graphclust candidates in order, then the others are asked for in it. A
// file that answers 403 or 404 (missing keys answer 403 on S3), another
// status, or no answer, is not offered.
export async function probeVisiumKMeansClusterings(
  graphclustCandidates: readonly string[],
  fetcher: typeof fetch,
): Promise<readonly VisiumKMeansClustering[]> {
  const [first = 2, ...rest] = VISIUM_KMEANS_CLUSTER_COUNTS
  let layout: string | null = null

  for (const candidate of graphclustCandidates) {
    const url = visiumKMeansUrl(candidate, first)

    if (url !== null && (await answers(url, fetcher))) {
      layout = candidate
      break
    }
  }

  if (layout === null) {
    return []
  }

  const graphclustUrl = layout
  const others = await Promise.all(
    rest.map(async (k) => {
      const url = visiumKMeansUrl(graphclustUrl, k)
      return url !== null && (await answers(url, fetcher)) ? { k, url } : null
    }),
  )

  return [
    { k: first, url: visiumKMeansUrl(graphclustUrl, first) ?? '' },
    ...others.filter((clustering) => clustering !== null),
  ]
}

// One annotation per cluster, in cluster order, labelled as the table's
// graphclust classes are: `kmeans 4: 2`.
export async function readVisiumKMeansAnnotations(
  clustering: VisiumKMeansClustering,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<readonly Annotation<SpatialElementId>[]> {
  const response = await fetcher(clustering.url, signal === undefined ? {} : { signal })

  if (!response.ok) {
    throw new Error(
      `Unable to read the k-means ${clustering.k.toString()} clusters: HTTP ${response.status.toString()}.`,
    )
  }

  return visiumKMeansAnnotations(
    parseVisiumClustersCsv(await readMaybeGzipText(response)),
    clustering.k,
  )
}

export function visiumKMeansAnnotations(
  clusterByBarcode: ReadonlyMap<string, string>,
  k: number,
): readonly Annotation<SpatialElementId>[] {
  const barcodesByCluster = new Map<string, SpatialElementId[]>()

  for (const [barcode, cluster] of clusterByBarcode) {
    const barcodes = barcodesByCluster.get(cluster)

    if (barcodes === undefined) {
      barcodesByCluster.set(cluster, [barcode])
    } else {
      barcodes.push(barcode)
    }
  }

  return [...barcodesByCluster]
    .sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }))
    .map(([cluster, cellIds]) => ({
      id: `${visiumKMeansGroupId(k)}:${cluster}`,
      label: `${visiumKMeansLabel(k)}: ${cluster}`,
      cellIds,
    }))
}

function visiumKMeansLabel(k: number): string {
  return `kmeans ${k.toString()}`
}

async function answers(url: string, fetcher: typeof fetch): Promise<boolean> {
  if (isListedAsMissing(url)) {
    return false
  }

  try {
    const response = await fetchHead(fetcher, url)
    noteReadableResponse(url, response.status)
    return response.ok
  } catch {
    return false
  }
}
