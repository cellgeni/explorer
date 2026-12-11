import { S3AccessError, S3_ACCESS_ERROR_NAME } from '../data/s3Access'

// An error as a worker reports it to the page. A posted Error keeps only its
// message and name, so the fields that classify it travel beside them: a
// private bucket's refusal says whether new credentials are the fix, which
// titles the error the user sees (`loadErrorModel.ts`).
export interface WorkerErrorFields {
  readonly error: string
  readonly errorName?: string
  readonly needsCredentials?: true
}

// In a worker: what to post for a caught error.
export function workerErrorFields(cause: unknown): WorkerErrorFields {
  if (!(cause instanceof Error)) {
    return { error: String(cause) }
  }

  return {
    error: cause.message,
    ...(cause.name.length > 0 ? { errorName: cause.name } : {}),
    ...(cause instanceof S3AccessError && cause.needsCredentials
      ? { needsCredentials: true }
      : {}),
  }
}

// On the page: the reported error rebuilt with its name, and as an
// S3AccessError where it was one. `fallbackName` names an error without one.
export function errorFromWorker(fields: WorkerErrorFields, fallbackName: string): Error {
  if (fields.errorName === S3_ACCESS_ERROR_NAME) {
    return new S3AccessError(fields.error, {
      needsCredentials: fields.needsCredentials === true,
    })
  }

  const error = new Error(fields.error)
  error.name = fields.errorName ?? fallbackName
  return error
}
