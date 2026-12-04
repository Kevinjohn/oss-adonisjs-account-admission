import { RuntimeException } from '@adonisjs/core/exceptions'
import { E_ACCOUNT_KIT_POST_COMMIT } from '@kevinjohn/adonisjs-account-kit/errors'
import type { Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { E_ADMISSION_POST_COMMIT } from './errors.ts'
import type { AdmissionNotification, ResolvedAdmissionConfig } from './types.ts'

type Capture<T> =
  { state: 'awaiting_capture' } | { state: 'captured'; trx: Trx; value: T } | { state: 'closed' }

type Committed<T> =
  { state: 'committed'; value: T } | { state: 'cleanup_failed'; value: T; cause: unknown }

/**
 * Deliver an observer notification once the transaction has settled. A confirmed commit can still
 * be followed by a Kit transaction cleanup failure. Keep the committed result for that case.
 * Capture the result once per transaction attempt, after the operation's database work.
 *
 * @throws {E_ADMISSION_POST_COMMIT} If the observer or transaction cleanup fails after commit.
 * @throws {AggregateError} If transaction work and cleanup both fail before commit.
 * @throws Propagates other errors from the transaction.
 */
export async function withAdmissionNotification<T>(
  config: ResolvedAdmissionConfig,
  run: (capture: (trx: Trx, value: T) => T) => Promise<T>,
  event: (value: T) => AdmissionNotification | null
): Promise<T> {
  const capture: { attempt: Capture<T> } = { attempt: { state: 'awaiting_capture' } }
  let committed: Committed<T>
  try {
    await run((trx, result) => {
      if (capture.attempt.state !== 'awaiting_capture' || trx.isCompleted)
        throw new RuntimeException('An admission transaction attempt can only capture one result')
      const attempt = { state: 'captured', trx, value: result } as const
      capture.attempt = attempt
      trx.once('rollback', () => {
        // SQLite can rerun the work after rolling back a failed attempt.
        if (capture.attempt === attempt) capture.attempt = { state: 'awaiting_capture' }
      })
      return result
    })
    if (capture.attempt.state !== 'captured')
      throw new RuntimeException('The admission transaction completed without capturing a result')
    committed = { state: 'committed', value: capture.attempt.value }
  } catch (error) {
    const attempt = capture.attempt
    if (!(error instanceof E_ACCOUNT_KIT_POST_COMMIT) || attempt.state !== 'captured') throw error
    // Knex completion can also resolve on rollback. The rollback listener discards that capture.
    // Check completion directly so a throwing Lucid commit listener cannot hide the result.
    if (
      !attempt.trx.isCompleted ||
      !(await attempt.trx.getWriteClient().executionPromise.then(
        () => true,
        () => false
      ))
    )
      throw error
    committed = { state: 'cleanup_failed', value: attempt.value, cause: error.cause }
  } finally {
    capture.attempt = { state: 'closed' }
  }

  const notification = event(committed.value)
  if (notification && config.onEvent) {
    try {
      await config.onEvent(notification)
    } catch (observer) {
      throw new E_ADMISSION_POST_COMMIT(
        committed.state === 'cleanup_failed'
          ? {
              kind: 'transaction_and_observer',
              transaction: committed.cause,
              observer,
              notification,
            }
          : { kind: 'observer', observer, notification }
      )
    }
  }
  if (committed.state === 'cleanup_failed')
    throw new E_ADMISSION_POST_COMMIT({ kind: 'transaction', transaction: committed.cause })
  return committed.value
}
