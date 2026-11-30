import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { sqlTimestamp, TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { verifyActorCredential } from './actor_credential.ts'
import { evaluateAdmission, requireApproval } from './domain.ts'
import { E_ADMISSION_CONFLICT, E_ADMISSION_FORBIDDEN } from './errors.ts'
import { withAdmissionEvent } from './events.ts'
import { readAdmissionRow, toAdmissionRecord, upsertAdmissionRow } from './store.ts'
import type {
  AdmissionActorInput,
  AdmissionApprovalStatus,
  AdmissionAuthorizeCallbacks,
  AdmissionDependencies,
  AdmissionRecord,
} from './types.ts'

export type AdmissionTransition = 'approve' | 'reject' | 'revoke'
type Decided = Exclude<AdmissionApprovalStatus, 'pending'>

export const approvalStatusByTransition: Record<AdmissionTransition, Decided> = {
  approve: 'approved',
  reject: 'rejected',
  revoke: 'revoked',
}

/** The states each transition may start from; `null` is no decision yet. */
const allowedFrom: Record<AdmissionTransition, ReadonlyArray<Decided | null>> = {
  approve: [null, 'rejected', 'revoked'],
  reject: [null],
  revoke: ['approved'],
}

/** The new status, or `E_ADMISSION_CONFLICT` when the transition is not allowed from `from`. */
export function resolveNextApprovalStatus(
  from: Decided | null,
  transition: AdmissionTransition
): Decided {
  if (!allowedFrom[transition].includes(from))
    throw new E_ADMISSION_CONFLICT(
      'invalid_transition',
      `Cannot ${transition} an account whose approval is ${from ?? 'pending'}`
    )
  return approvalStatusByTransition[transition]
}

/** Apply a transition to the locked subject and return the updated record. */
export async function applyTransition(
  trx: Trx,
  subject: AccountUser,
  transition: AdmissionTransition,
  actorId: UserId | null
): Promise<AdmissionRecord> {
  const row = await readAdmissionRow(trx, subject.id)
  const status = resolveNextApprovalStatus(row?.approval_status ?? null, transition)
  const now = sqlTimestamp(trx, DateTime.utc())
  const updated = await upsertAdmissionRow(
    trx,
    subject.id,
    { approval_status: status, approval_actor_id: actorId, approval_decided_at: now },
    now
  )
  return toAdmissionRecord(updated, subject.email)
}

/**
 * An approver's decision. Locks the actor and the subject; the actor must exist, differ from the
 * subject, be admitted themselves and be allowed by `authorize.decide`.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function decideAdmission(
  deps: AdmissionDependencies,
  input: AdmissionActorInput & { userId: UserId },
  transition: AdmissionTransition
): Promise<AdmissionRecord> {
  const { authorize } = requireApproval(deps.config)
  const { users } = deps.kit
  const operationId = randomUUID()
  return withAdmissionEvent(
    deps.config,
    (capture) =>
      new TransactionManager(deps.db).run(async (trx) => {
        // Writing approval_actor_id takes a foreign-key lock on the actor's row, so two approvers
        // deciding on each other would deadlock if each locked only its subject. Lock both in id order.
        for (const id of [input.actorId, input.userId].sort((a, b) =>
          String(a) < String(b) ? -1 : 1
        ))
          await users.lock(trx, id)
        await verifyActorCredential(input, trx)
        const actor = await requireDecidingActor(deps, input, authorize, trx)
        const subject = await users.findById(input.userId, trx)
        if (!subject) throw new InvalidArgumentsException('User not found')
        if (String(actor.id) === String(subject.id)) throw new E_ADMISSION_FORBIDDEN()
        return capture(trx, await applyTransition(trx, subject, transition, actor.id))
      }),
    (record) => ({
      type: `admission.${approvalStatusByTransition[transition]}`,
      userId: record.userId,
      actorId: input.actorId,
      operationId,
    })
  )
}

/** Check the locked actor's authority for the requested ID before loading the subject. */
async function requireDecidingActor(
  deps: AdmissionDependencies,
  { actorId, userId }: { actorId: UserId; userId: UserId },
  authorize: AdmissionAuthorizeCallbacks,
  trx: Trx
): Promise<AccountUser> {
  const actor = await deps.kit.users.findById(actorId, trx)
  if (!actor) throw new InvalidArgumentsException('Unknown actor')
  if (String(actor.id) === String(userId)) throw new E_ADMISSION_FORBIDDEN()
  const actorRow = await readAdmissionRow(trx, actor.id)
  if (!evaluateAdmission(deps.config, actor, actorRow).admitted) throw new E_ADMISSION_FORBIDDEN()
  if ((await authorize.decide(actor, userId, { trx })) !== true) throw new E_ADMISSION_FORBIDDEN()
  return actor
}
