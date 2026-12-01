import { sqlTimestamp } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Invitation, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { admissionTable, readAdmissionRow, upsertAdmissionRow } from './store.ts'
import type { AdmissionInvitationEvidenceOptions } from './types.ts'

type InvitationAccepted = (user: AccountUser, invitation: Invitation, trx: Trx) => Promise<void>

/**
 * Returns an `onInvitationAccepted` callback that records invitation evidence through `trx`, then
 * runs `next`. A throwing `next` rolls back the evidence and the account together. Evidence already
 * on the account is kept: the first invitation is the history.
 *
 * With `{ approve: true }`, an account without an approval decision is also approved, with the
 * inviter as the approver, when the inviter's own approval stands. Anyone who can invite can then
 * admit; leave it off where inviting and approving are separate duties. On PostgreSQL the approval
 * locks the inviter's user row, so acceptance can rarely fail with a deadlock; retry it.
 *
 * @example
 * ```ts
 * import { withInvitationEvidence } from '@kevinjohn/adonisjs-account-admission'
 *
 * const callbacks = { onInvitationAccepted: withInvitationEvidence() }
 * const approving = { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
 * ```
 */
export function withInvitationEvidence(
  next?: InvitationAccepted,
  options?: AdmissionInvitationEvidenceOptions
): InvitationAccepted
export function withInvitationEvidence(
  options: AdmissionInvitationEvidenceOptions
): InvitationAccepted
export function withInvitationEvidence(
  nextOrOptions?: InvitationAccepted | AdmissionInvitationEvidenceOptions,
  maybeOptions?: AdmissionInvitationEvidenceOptions
): InvitationAccepted {
  const next = typeof nextOrOptions === 'function' ? nextOrOptions : undefined
  const { approve = false } =
    (nextOrOptions !== null && typeof nextOrOptions === 'object' ? nextOrOptions : maybeOptions) ??
    {}
  return async (user, invitation, trx) => {
    const existing = await readAdmissionRow(trx, user.id)
    const now = sqlTimestamp(trx, DateTime.utc())
    if (!existing || existing.invitation_recorded_at === null) {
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
    // The row exists now. A recorded decision, including a refusal, is never replaced. Only an
    // inviter whose own approval stands can approve: a revoked inviter's pending invitations, and
    // ones kept after the inviter was deleted (null), leave the account waiting.
    if (approve && invitation.inviterId !== null && (await inviterApproved(trx, invitation)))
      await trx.from(admissionTable).where('user_id', user.id).whereNull('approval_status').update({
        approval_status: 'approved',
        approval_actor_id: invitation.inviterId,
        approval_decided_at: now,
        updated_at: now,
      })
    if (next) await next(user, invitation, trx)
  }
}

async function inviterApproved(trx: Trx, { inviterId }: Invitation): Promise<boolean> {
  const row = await readAdmissionRow(trx, inviterId!)
  return row?.approval_status === 'approved'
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
