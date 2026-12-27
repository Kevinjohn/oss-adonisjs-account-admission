import type { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import { sqlTimestamp, TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { captureActorCredential } from './actor_credential.ts'
import {
  authorizationContext,
  readAdmissionEvidence,
  requireApproval,
  validateScope,
} from './domain.ts'
import {
  E_ADMISSION_FORBIDDEN,
  E_ADMISSION_INVALID_INPUT,
  E_ADMISSION_INVALID_TRANSITION,
  E_ADMISSION_UNKNOWN_ACTOR,
  E_ADMISSION_USER_NOT_FOUND,
} from './errors.ts'
import { withAdmissionNotification } from './notifications.ts'
import {
  freezeAdmissionView,
  readAdmissionRow,
  toAdmissionRecord,
  upsertAdmissionRow,
} from './store.ts'
import type {
  AdmissionActorInput,
  AdmissionApprovalStatus,
  AdmissionDecidedContext,
  AdmissionAuthorizeCallbacks,
  AdmissionDecision,
  AdmissionDependencies,
  AdmissionRecord,
} from './types.ts'

/**
 * The private configuration and database, with `kit` and `decide` read through the service
 * receiver so an active test fake reaches every method.
 */
export interface AdmissionCallDependencies extends AdmissionDependencies {
  decide(user: AccountUser, trx: Trx): Promise<AdmissionDecision>
}

export type AdmissionTransition = 'approve' | 'reject' | 'revoke'
type Decided = Exclude<AdmissionApprovalStatus, 'pending'>

export const approvalStatusByTransition = {
  approve: 'approved',
  reject: 'rejected',
  revoke: 'revoked',
} as const satisfies Record<AdmissionTransition, Decided>

/** The states each transition may start from; `null` is no decision yet. */
const allowedFrom: Record<AdmissionTransition, ReadonlyArray<Decided | null>> = {
  approve: [null, 'rejected', 'revoked'],
  reject: [null],
  revoke: ['approved'],
}

/** The new status, or `E_ADMISSION_INVALID_TRANSITION` when the transition is not allowed from `from`. */
export function resolveNextApprovalStatus<Transition extends AdmissionTransition>(
  from: Decided | null,
  transition: Transition
): (typeof approvalStatusByTransition)[Transition] {
  if (!allowedFrom[transition].includes(from))
    throw new E_ADMISSION_INVALID_TRANSITION(
      `Cannot ${transition} an account whose approval is ${from ?? 'pending'}`
    )
  return approvalStatusByTransition[transition]
}

export const recordInviterApproval = Symbol('recordInviterApproval')

type ApprovalActor = { kind: 'operator' } | { kind: 'user'; id: UserId }

/** The persisted result of a transition, shared by user decisions and waiting operator approvals. */
export function approvalDecisionValues<Transition extends AdmissionTransition>(
  from: Decided | null,
  transition: Transition,
  actor: ApprovalActor,
  now: string
) {
  return {
    approval_status: resolveNextApprovalStatus(from, transition),
    approval_actor_kind: actor.kind,
    approval_actor_id: actor.kind === 'user' ? actor.id : null,
    approval_decided_at: now,
  }
}

/**
 * Apply a transition to the locked subject and return the updated record. The start state is the
 * approval the gate reads, so an incomplete stored decision counts as no decision.
 */
export async function applyTransition(
  trx: Trx,
  subject: AccountUser,
  transition: AdmissionTransition,
  actor: ApprovalActor
): Promise<AdmissionRecord> {
  const row = await readAdmissionRow(trx, subject.id)
  const now = sqlTimestamp(trx, DateTime.utc())
  const from = readAdmissionEvidence(row).approval?.status ?? null
  const values = approvalDecisionValues(from, transition, actor, now)
  const updated = await upsertAdmissionRow(trx, subject.id, values, now)
  return toAdmissionRecord(updated, subject.email)
}

/** Lock accounts ascending by the string form of their ids, each once. */
async function lockAccounts(users: AccountKit['users'], trx: Trx, ids: UserId[]): Promise<void> {
  const locks = new Map(ids.map((id) => [String(id), id]))
  for (const id of [...locks.keys()].sort()) await users.lock(trx, locks.get(id)!)
}

/** PostgreSQL's `lock_not_available`. */
const LOCK_NOT_AVAILABLE = '55P03'

/** Lock an account unless another transaction holds it. Returns whether the lock was taken. */
async function lockAccountIfFree(
  users: AccountKit['users'],
  trx: Trx,
  id: UserId
): Promise<boolean> {
  if (trx.dialect.name === 'better-sqlite3' || trx.dialect.name === 'sqlite3') {
    // Never waits: the transaction already holds SQLite's only writer lock.
    await users.lock(trx, id)
    return true
  }
  try {
    // The users adapter owns the locking query, so limit its wait instead of adding NOWAIT. The
    // savepoint keeps `trx` usable, and restores the setting, when the lock is refused.
    await trx.transaction(async (savepoint) => {
      const { rows } = await savepoint
        .rawQuery("select current_setting('lock_timeout') as previous")
        .exec()
      await savepoint.rawQuery("set local lock_timeout = '1ms'").exec()
      await users.lock(savepoint, id)
      await savepoint
        .rawQuery("select set_config('lock_timeout', ?, true)", [rows[0].previous])
        .exec()
    })
    return true
  } catch (error) {
    if ((error as { code?: unknown }).code === LOCK_NOT_AVAILABLE) return false
    throw error
  }
}

/**
 * Approve the subject as their inviter, in the acceptance transaction when the inviter's account is
 * free. That transaction already holds invitation rows and, from an earlier invitation, rows the
 * application locked. Others lock the inviter before those rows, so waiting here could deadlock:
 * when the inviter is busy, approve in a new transaction once the acceptance has committed.
 *
 * The subject is locked by Account Kit or was created in its acceptance transaction.
 */
export async function approveFromInvitation(
  deps: AdmissionCallDependencies,
  trx: Trx,
  subject: AccountUser,
  inviterId: UserId,
  scope?: string | null
): Promise<void> {
  if (!deps.config.approval || String(inviterId) === String(subject.id)) return
  const validatedScope = validateScope(
    scope,
    () => new E_ADMISSION_INVALID_INPUT('Invalid admission scope')
  )
  const { users } = deps.kit
  if (await lockAccountIfFree(users, trx, inviterId))
    return approveAsInviter(deps, trx, subject, inviterId, validatedScope)
  trx.after('commit', () =>
    new TransactionManager(deps.db).run(async (ownTrx) => {
      await lockAccounts(users, ownTrx, [subject.id, inviterId])
      const accepted = await users.findById(subject.id, ownTrx)
      if (!accepted) return
      // Another inviter or an approver may have decided since the acceptance.
      const row = await readAdmissionRow(ownTrx, accepted.id)
      if (row?.approval_status) return
      await approveAsInviter(deps, ownTrx, accepted, inviterId, validatedScope)
    })
  )
}

/** Both accounts are locked and the subject has no decision. */
async function approveAsInviter(
  { kit, config, decide }: AdmissionCallDependencies,
  trx: Trx,
  subject: AccountUser,
  inviterId: UserId,
  validatedScope: string | null | undefined
): Promise<void> {
  const { authorize } = requireApproval(config)
  const actor = await kit.users.findById(inviterId, trx)
  if (!actor || String(actor.id) === String(subject.id)) return
  const { admitted } = await decide(actor, trx)
  if (!admitted) return
  if (
    (await authorize.decide(actor, subject.id, authorizationContext(trx, validatedScope))) !== true
  )
    return
  await applyTransition(trx, subject, 'approve', { kind: 'user', id: actor.id })
}

/**
 * An approver's decision. Locks the actor and the subject; the actor must exist, differ from the
 * subject, be admitted themselves and be allowed by `authorize.decide`. `onDecidedTransaction`
 * runs in the same transaction, after the decision is written.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function decideAdmission(
  deps: AdmissionCallDependencies,
  input: AdmissionActorInput & { userId: UserId; scope?: string | null },
  transition: AdmissionTransition,
  onDecidedTransaction?: (context: AdmissionDecidedContext) => Promise<void>
): Promise<AdmissionRecord> {
  const { actorId, verifyActorCredential } = captureActorCredential(input)
  const { userId } = input
  const { authorize } = requireApproval(deps.config)
  const scope = validateScope(
    input.scope,
    () => new E_ADMISSION_INVALID_INPUT('Invalid admission scope')
  )
  const { users } = deps.kit
  const operationId = randomUUID()
  return withAdmissionNotification(
    deps.config,
    (capture) =>
      new TransactionManager(deps.db).run(async (trx) => {
        // Writing approval_actor_id takes a foreign-key lock on the actor's row, so two approvers
        // deciding on each other would deadlock if each locked only its subject.
        await lockAccounts(users, trx, [userId, actorId])
        await verifyActorCredential(trx)
        const actor = await requireDecidingActor(deps, { actorId, userId, scope }, authorize, trx)
        const subject = await users.findById(userId, trx)
        if (!subject) throw new E_ADMISSION_USER_NOT_FOUND()
        if (String(actor.id) === String(subject.id)) throw new E_ADMISSION_FORBIDDEN()
        const record = await applyTransition(trx, subject, transition, {
          kind: 'user',
          id: actor.id,
        })
        if (onDecidedTransaction) {
          await onDecidedTransaction.call(
            input,
            Object.freeze({
              ...authorizationContext(trx, scope),
              actor,
              subject,
              record: freezeAdmissionView(record),
            })
          )
          // PostgreSQL commits a transaction with a failed statement as a rollback, without an
          // error. Query once more so a failure the callback hid is thrown instead of reported as
          // a saved decision.
          await readAdmissionRow(trx, subject.id)
        }
        return capture(trx, record)
      }),
    (record) => ({
      type: `admission.${approvalStatusByTransition[transition]}`,
      userId: record.userId,
      // The stored id, not the caller's input, which may differ in type.
      actorId: record.approval!.actorId,
      decidedAt: record.approval!.decidedAt,
      operationId,
    })
  )
}

/** Check the locked actor's authority for the requested ID before loading the subject. */
async function requireDecidingActor(
  deps: AdmissionCallDependencies,
  { actorId, userId, scope }: { actorId: UserId; userId: UserId; scope: string | null | undefined },
  authorize: AdmissionAuthorizeCallbacks,
  trx: Trx
): Promise<AccountUser> {
  const actor = await deps.kit.users.findById(actorId, trx)
  if (!actor) throw new E_ADMISSION_UNKNOWN_ACTOR()
  if (String(actor.id) === String(userId)) throw new E_ADMISSION_FORBIDDEN()
  const { admitted } = await deps.decide(actor, trx)
  if (!admitted) throw new E_ADMISSION_FORBIDDEN()
  if ((await authorize.decide(actor, userId, authorizationContext(trx, scope))) !== true)
    throw new E_ADMISSION_FORBIDDEN()
  return actor
}
