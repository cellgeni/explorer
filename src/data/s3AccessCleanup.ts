import { dropDatasetsWhere } from '../datasets/datasetCache'
import { clearFolderListings } from './folderListing'
import { s3AccessGrants, subscribeS3Access, type S3AccessGrant } from './s3Access'

// What goes when credentials for a private bucket are disconnected or
// replaced (plan 37, M2): every dataset opened from the bucket is dropped
// from the dataset caches, and disposed, with the files it kept open, once
// nothing shows it (datasetCache.ts, datasetResources.ts); and the folder
// listings read are forgotten. Reads of the bucket are refused from then on
// (s3Access.ts), so what still shows it fails rather than reading on without
// the credentials. `onEnded` closes what is on screen.

export interface EndedS3Access {
  readonly root: string
  readonly label: string
  // Whether `url`, an HTTPS address, is the bucket's or under it.
  readonly reads: (url: string) => boolean
}

export function forgetEndedS3Access(onEnded: (ended: EndedS3Access) => void): () => void {
  let previous = s3AccessGrants()

  return subscribeS3Access(() => {
    const current = s3AccessGrants()
    const kept = new Set(current.map((grant) => grant.generation))
    const ended = previous.filter((grant) => !kept.has(grant.generation))
    previous = current

    for (const grant of ended) {
      const access = endedAccess(grant)
      dropDatasetsWhere(access.reads)
      onEnded(access)
    }

    if (ended.length > 0) clearFolderListings()
  })
}

function endedAccess(grant: S3AccessGrant): EndedS3Access {
  return {
    root: grant.root,
    label: grant.label,
    reads: (url) => url.startsWith(grant.root) || `${url}/` === grant.root,
  }
}
