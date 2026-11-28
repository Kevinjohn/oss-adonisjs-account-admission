import { sqlTimestamp } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Invitation, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { admissionTable, readAdmissionRow, upsertAdmissionRow } from './store.ts'

type InvitationAccepted = (user: AccountUser, invitation: Invitation, trx: Trx) => Promise<void>

/**
 * Returns an `onInvitationAccepted` callback that records invitation evidence through `trx`, then
 * runs `next`. A throwing `next` rolls back the evidence and the account together. Evidence already
 * on the account is kept: the first invitation is the history.
 *
 * @example
 * ```ts
 * import { withInvitationEvidence } from '@kevinjohn/adonisjs-account-admission'
 *
 * const callbacks = { onInvitationAccepted: withInvitationEvidence() }
 * ```
 */
export function withInvitationEvidence(next?: InvitationAccepted): InvitationAccepted {
  return async (user, invitation, trx) => {
    const existing = await readAdmissionRow(trx, user.id)
    if (!existing || existing.invitation_recorded_at === null) {
      const now = sqlTimestamp(trx, DateTime.utc())
      const evidence = {
        invitation_id: invitation.id,
        invited_email: invitation.email,
        invited_role: invitation.role,
        invitation_source: 'invitation',
        invitation_recorded_at: now,
      }
      // Only the invitation the bootstrap issued claims the approval waiting for its address.
      const attached =
        !existing &&
        Number(
          await trx
            .from(admissionTable)
            .where('bootstrap_email', invitation.email)
            .where('invitation_id', invitation.id)
            .whereNull('user_id')
            .update({ ...evidence, user_id: user.id, bootstrap_email: null, updated_at: now })
        ) > 0
      if (!attached) await upsertAdmissionRow(trx, user.id, evidence, now)
    }
    if (next) await next(user, invitation, trx)
  }
}

type AccountDeleting = (user: AccountUser, trx: Trx) => Promise<void>

/**
 * Returns an `onAccountDeletingTransaction` callback that deletes the user's admission row and
 * clears them as the approver of other rows, then runs `next`. It does not rely on foreign-key
 * cascades, which a custom schema may lack.
 *
 * @example
 * ```ts
 * import { withAdmissionCleanup } from '@kevinjohn/adonisjs-account-admission'
 *
 * const callbacks = { onAccountDeletingTransaction: withAdmissionCleanup() }
 * ```
 */
export function withAdmissionCleanup(next?: AccountDeleting): AccountDeleting {
  return async (user, trx) => {
    await trx.from(admissionTable).where('user_id', user.id).delete()
    await trx
      .from(admissionTable)
      .where('approval_actor_id', user.id)
      .update({ approval_actor_id: null })
    if (next) await next(user, trx)
  }
}
