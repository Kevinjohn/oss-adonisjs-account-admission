import app from '@adonisjs/core/services/app'
import { sqlTimestamp } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Invitation, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { recordInviterApproval } from './decisions.ts'
import { readAdmissionEvidence } from './domain.ts'
import {
  admissionTable,
  deleteStaleBootstrapApprovals,
  readAdmissionRow,
  upsertAdmissionRow,
  type UserBound,
} from './store.ts'
import type { AdmissionInvitationEvidenceOptions } from './types.ts'

/** @inline */
interface InvitationAccepted {
  (user: AccountUser, invitation: Invitation, trx: Trx): Promise<void>
}

/**
 * Returns an `onInvitationAccepted` callback that records invitation evidence through `trx`, then
 * runs `next`. A throwing `next` rolls back the evidence and the account together. Evidence already
 * on the account is kept: the first invitation is the history.
 *
 * The operator invitation issued by `admission.operator.bootstrap` attaches its waiting approval.
 * When the account already has an admission row, the approval moves onto it only if that row has
 * no decision; a recorded decision is kept and the waiting approval is discarded.
 *
 * This hook is the only way an accepted invitation records evidence, whatever
 * `config.invitation` says; that setting decides whether evidence gates admission and whether
 * `admission:grant-invitation` may run. With `invitation: { required: true }` and no hook, only
 * operator grants supply evidence.
 *
 * Evidence carries no scope: the first accepted invitation, from any Account Kit invitation scope,
 * is kept and can meet the application-wide `invitation` requirement. Recording evidence does not
 * recheck the inviter; only `{ approve: true }` checks the inviter at acceptance. When an inviter
 * loses authority, revoke their outstanding invitations with `kit.invitations.revoke`.
 *
 * Evidence is permanent history while the account exists. Without approval configured, no
 * per-user action withdraws the admission it grants; deleting the account is the per-user exit.
 *
 * With `{ approve: true }`, also approve an account without a decision when the locked inviter
 * meets admission requirements and `authorize.decide` allows the decision (receiving
 * `invitation.scope` in `context.scope`). Approval remains account-wide. Account Kit locks the
 * inviters it finds before it consumes the invitations. Someone who first invites the address while
 * the acceptance runs may not be among them, and PostgreSQL can then abort the acceptance with a
 * deadlock; retry it.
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
    const evidence = {
      invitation_id: invitation.id,
      invited_email: invitation.email,
      invited_role: invitation.role,
      invitation_source: 'invitation' as const,
      invitation_recorded_at: now,
    }
    const bootstrapClaimed = await claimBootstrap(trx, user, invitation, existing, evidence, now)
    if (!bootstrapClaimed) {
      if (!readAdmissionEvidence(existing).invitation)
        await upsertAdmissionRow(trx, user.id, evidence, now)
      // The raw column on purpose: an incomplete rejected or revoked decision is never approved
      // automatically, although the gate and operator decisions treat it as no decision.
      if (approve && invitation.inviterId !== null && !existing?.approval_status) {
        const admission = await app.container.make('admission')
        await admission[recordInviterApproval](user, trx, invitation.inviterId, invitation.scope)
      }
      // After the inviter lock: an operator decision locks its subject before sweeping, so both
      // take a user row before the waiting rows and cannot deadlock on each other.
      await deleteStaleBootstrapApprovals(trx)
    }
    if (next) await next(user, invitation, trx)
  }
}

/**
 * Bind only the consumed operator invitation: its waiting approval becomes the account's row, or
 * moves onto an existing row without a decision. Returns false when no claim happened; the caller
 * then discards stale waiting approvals.
 */
async function claimBootstrap(
  trx: Trx,
  user: AccountUser,
  invitation: Invitation,
  existing: UserBound | null,
  evidence: Record<string, unknown>,
  now: string
): Promise<boolean> {
  if (invitation.scope === null && invitation.inviterId === null) {
    const matching = () =>
      trx
        .from(admissionTable)
        .where('bootstrap_email', invitation.email)
        .whereNull('user_id')
        .where('invitation_id', invitation.id)
    if (existing) {
      const pending = existing.approval_status === null ? await matching().first() : null
      if (pending)
        await trx.from(admissionTable).where('user_id', user.id).update({
          approval_status: pending.approval_status,
          approval_actor_kind: pending.approval_actor_kind,
          approval_actor_id: pending.approval_actor_id,
          approval_decided_at: pending.approval_decided_at,
          updated_at: now,
        })
      await matching().delete()
    } else if (
      Number(
        await matching().update({
          ...evidence,
          user_id: user.id,
          bootstrap_email: null,
          updated_at: now,
        })
      ) > 0
    )
      return true
  }
  return false
}

/** @inline */
interface AccountDeleting {
  (user: AccountUser, trx: Trx): Promise<void>
}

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
