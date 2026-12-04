import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { sqlTimestamp, TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, OperatorInviteResult, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import {
  applyTransition,
  approvalDecisionValues,
  approvalStatusByTransition,
  type AdmissionTransition,
} from './decisions.ts'
import { normalizeEmail, readAdmissionEvidence, requireApproval, requireEmail } from './domain.ts'
import {
  E_ADMISSION_CONFLICT,
  E_ADMISSION_INVITATION_DISABLED,
  E_ADMISSION_USER_NOT_FOUND,
} from './errors.ts'
import { withAdmissionNotification } from './notifications.ts'
import {
  admissionTable,
  deleteStaleBootstrapApprovals,
  readAdmissionRow,
  readBootstrapWaiting,
  toAdmissionRecord,
  upsertAdmissionRow,
} from './store.ts'
import type { AdmissionDependencies, AdmissionRecord } from './types.ts'

// Copies Account Kit 0.16.0's invitation role length, which Kit does not export;
// tests/admission_kit_limits.spec.ts compares them.
function requireRole(role: unknown): void {
  if (typeof role !== 'string' || role.length < 1 || role.length > 64)
    throw new InvalidArgumentsException('Invalid role')
}

/** Lock and load the account an operator names by email, or report an unknown user. */
async function lockSubject(
  deps: AdmissionDependencies,
  trx: Trx,
  email: unknown
): Promise<AccountUser> {
  const address = requireEmail(email)
  const found = await deps.kit.users.findByEmail(address, trx)
  if (!found) throw new E_ADMISSION_USER_NOT_FOUND()
  await deps.kit.users.lock(trx, found.id)
  const subject = await deps.kit.users.findById(found.id, trx)
  if (!subject || normalizeEmail(subject.email) !== address) throw new E_ADMISSION_USER_NOT_FOUND()
  return subject
}

/**
 * Approve or revoke by email, with the same transitions as an approver and no actor.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function applyOperatorDecision(
  deps: AdmissionDependencies,
  input: { email: string },
  transition: Extract<AdmissionTransition, 'approve' | 'revoke'>
): Promise<AdmissionRecord> {
  requireApproval(deps.config)
  const operationId = randomUUID()
  return withAdmissionNotification(
    deps.config,
    (capture) =>
      new TransactionManager(deps.db).run(async (trx) => {
        const subject = await lockSubject(deps, trx, input.email)
        const record = await applyTransition(trx, subject, transition, { kind: 'operator' })
        // Recovery path for a bootstrap whose invitation was consumed without the evidence hook.
        await deleteStaleBootstrapApprovals(trx)
        return capture(trx, record)
      }),
    (record) => ({
      type: `admission.${approvalStatusByTransition[transition]}`,
      userId: record.userId,
      actorId: null,
      decidedAt: record.approval!.decidedAt,
      operationId,
      source: 'operator',
    })
  )
}

/**
 * Record operator invitation evidence for an existing account. `role` is stored on the record
 * only; it grants nothing. Refuses an account that already has evidence.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function grantOperatorInvitation(
  deps: AdmissionDependencies,
  input: { email: string; role?: string }
): Promise<AdmissionRecord> {
  if (!deps.config.invitation) throw new E_ADMISSION_INVITATION_DISABLED()
  if (input.role !== undefined) requireRole(input.role)
  const operationId = randomUUID()
  return withAdmissionNotification(
    deps.config,
    (capture) =>
      new TransactionManager(deps.db).run(async (trx) => {
        const subject = await lockSubject(deps, trx, input.email)
        const existing = await readAdmissionRow(trx, subject.id)
        if (readAdmissionEvidence(existing).invitation)
          throw new E_ADMISSION_CONFLICT(
            'invitation_already_recorded',
            'Invitation evidence is already recorded'
          )
        const now = sqlTimestamp(trx, DateTime.utc())
        const row = await upsertAdmissionRow(
          trx,
          subject.id,
          {
            invitation_id: null,
            invited_email: subject.email,
            invited_role: input.role ?? null,
            invitation_source: 'operator',
            invitation_recorded_at: now,
          },
          now
        )
        return capture(trx, toAdmissionRecord(row, subject.email))
      }),
    (record) => ({
      type: 'admission.invitation_granted',
      userId: record.userId,
      operationId,
      source: 'operator',
    })
  )
}

/**
 * Atomically replace the invitation and its waiting approval, then expose the committed link.
 * A later bootstrap replaces the pair; cancellation removes only the waiting approval.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function bootstrapOperatorInvitation(
  deps: AdmissionDependencies,
  input: { email: string; role: string }
): Promise<OperatorInviteResult> {
  requireApproval(deps.config)
  const email = requireEmail(input.email)
  requireRole(input.role)
  const issued = await deps.kit.operator.invite({
    email,
    role: input.role,
    deliver: 'print',
    onIssuedTransaction: async (invitation, trx) => {
      const now = sqlTimestamp(trx, DateTime.utc())
      // Sweep first: it locks rows in the same order as a concurrent sweep, so neither waits on
      // a row the other already holds. The delete then touches only this address's live row.
      await deleteStaleBootstrapApprovals(trx)
      await trx.from(admissionTable).where('bootstrap_email', email).whereNull('user_id').delete()
      await trx.table(admissionTable).insert({
        user_id: null,
        bootstrap_email: email,
        invitation_id: invitation.id,
        ...approvalDecisionValues(null, 'approve', { kind: 'operator' }, now),
        created_at: now,
        updated_at: now,
      })
    },
  })
  const pending = await readBootstrapWaiting(
    deps.db.connection(undefined, { mode: 'write' }),
    email,
    issued.invitation.id
  )
  if (!pending)
    throw new E_ADMISSION_CONFLICT(
      'bootstrap_approval_changed',
      'Bootstrap approval was replaced or cancelled. Run bootstrap again.',
      issued.fault === undefined ? undefined : { cause: issued.fault }
    )
  return issued
}

/**
 * Delete the waiting approval for `email`. The Account Kit invitation remains usable. Without
 * cancellation, a waiting approval is removed when an account accepts its invitation, or once
 * that invitation is expired or gone, by the next bootstrap, invitation acceptance or operator
 * approve or revoke.
 */
export async function cancelBootstrap(
  deps: AdmissionDependencies,
  email: unknown
): Promise<boolean> {
  requireApproval(deps.config)
  const deleted = await deps.db
    .from(admissionTable)
    .where('bootstrap_email', requireEmail(email))
    .whereNull('user_id')
    .delete()
  return Number(Array.isArray(deleted) ? deleted[0] : deleted) > 0
}
