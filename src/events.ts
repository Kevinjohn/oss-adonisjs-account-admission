import { E_ACCOUNT_KIT_POST_COMMIT } from '@kevinjohn/adonisjs-account-kit/errors'
import type { Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { E_ADMISSION_POST_COMMIT } from './errors.ts'
import type { AdmissionNotification, ResolvedAdmissionConfig } from './types.ts'

/**
 * Deliver an observer event once the transaction has settled. A confirmed commit can still
 * be followed by a Kit transaction cleanup failure. Keep the committed result for that case.
 *
 * @throws {E_ADMISSION_POST_COMMIT} If the observer or transaction cleanup fails after commit.
 * @throws {AggregateError} If transaction work and cleanup both fail before commit.
 * @throws Propagates other errors from the transaction or the notification factory.
 */
export async function withAdmissionEvent<T>(
  config: ResolvedAdmissionConfig,
  run: (capture: (trx: Trx, value: T) => T) => Promise<T>,
  event: (value: T) => AdmissionNotification | null
): Promise<T> {
  let committed: { value: T } | undefined
  let fault: InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT> | undefined
  let value: T
  try {
    value = await run((trx, result) => {
      // Kit confirms the commit before Lucid emits this event. Mark the result before any
      // other listener can throw. On SQLite, a failed attempt never emits commit.
      trx.prependOnceListener('commit', () => {
        committed = { value: result }
      })
      return result
    })
  } catch (error) {
    if (!(error instanceof E_ACCOUNT_KIT_POST_COMMIT) || !committed) throw error
    fault = error
    value = committed.value
  }

  const happened = event(value)
  try {
    if (happened) await config.onEvent?.(happened)
  } catch (cause) {
    throw new E_ADMISSION_POST_COMMIT(undefined, { cause: fault ? [fault.cause, cause] : cause })
  }
  if (fault) throw new E_ADMISSION_POST_COMMIT(undefined, { cause: fault.cause })
  return value
}
