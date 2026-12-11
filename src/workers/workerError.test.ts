import { describe, expect, it } from 'vitest'
import { S3AccessError } from '../data/s3Access'
import { createStructuredLoadError } from '../features/errors/loadErrorModel'
import { errorFromWorker, workerErrorFields } from './workerError'

// What crosses postMessage: a structured clone of the fields.
function posted(cause: unknown) {
  return structuredClone(workerErrorFields(cause))
}

describe('worker errors', () => {
  it('keeps the message and name, and leaves out an empty name', () => {
    const named = new Error('HTTP 404.')
    named.name = 'ParquetDecodeError'
    const unnamed = new Error('Stopped.')
    unnamed.name = ''

    expect(posted(named)).toEqual({ error: 'HTTP 404.', errorName: 'ParquetDecodeError' })
    expect(posted(unnamed)).toEqual({ error: 'Stopped.' })
    expect(posted('not an error')).toEqual({ error: 'not an error' })
    expect(errorFromWorker(posted(named), 'TestWorkerError')).toMatchObject({
      message: 'HTTP 404.',
      name: 'ParquetDecodeError',
    })
    expect(errorFromWorker(posted(unnamed), 'TestWorkerError').name).toBe(
      'TestWorkerError',
    )
  })

  it('keeps whether a private bucket asks for credentials', () => {
    const expired = new S3AccessError(
      'The credentials for s3://lab on s3.example.test have expired (HTTP 403). Give new ones to keep reading.',
      { needsCredentials: true },
    )
    const redirected = new S3AccessError('s3://lab answered with a redirect')

    const needed = errorFromWorker(posted(expired), 'TestWorkerError')
    const failed = errorFromWorker(posted(redirected), 'TestWorkerError')

    expect(posted(redirected)).not.toHaveProperty('needsCredentials')
    expect(needed).toBeInstanceOf(S3AccessError)
    expect(needed).toMatchObject({ message: expired.message, needsCredentials: true })
    expect(failed).toMatchObject({ name: 'S3AccessError', needsCredentials: false })
    // The title the user sees: before, a worker's error always read "failed".
    expect(createStructuredLoadError('Dataset overview', needed).title).toBe(
      'Private bucket needs credentials',
    )
    expect(createStructuredLoadError('Dataset overview', failed).title).toBe(
      'Private bucket read failed',
    )
  })
})
