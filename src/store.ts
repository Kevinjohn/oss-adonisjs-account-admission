import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import {
  readIsoTimestamp,
  sqlTimestamp,
  TransactionManager,
} from '@kevinjohn/adonisjs-account-kit/transaction'
import type { Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { verifyActorCredential } from './actor_credential.ts'
import { evaluateAdmission, requireApproval } from './domain.ts'
import {
  E_ADMISSION_FORBIDDEN,
  E_ADMISSION_INVALID_LIST_QUERY,
  E_ADMISSION_UNKNOWN_ACTOR,
} from './errors.ts'
import type {
  AdmissionActorInput,
  AdmissionApprovalStatus,
  AdmissionDependencies,
  AdmissionPage,
  AdmissionRecord,
} from './types.ts'

export const admissionTable = 'account_admissions'

/** A stored admission row attached to a user. */
export interface AdmissionRow {
  id: number
  user_id: UserId
  bootstrap_email: null
  requested_at: unknown
  invitation_id: number | null
  invited_email: string | null
  invited_role: string | null
  invitation_source: 'invitation' | 'operator' | null
  invitation_recorded_at: unknown
  approval_status: Exclude<AdmissionApprovalStatus, 'pending'> | null
  approval_actor_id: UserId | null
  approval_decided_at: unknown
  created_at: unknown
  updated_at: unknown
}

/** The user's admission row, or null when nothing was recorded for them. */
export async function readAdmissionRow(
  client: QueryClientContract,
  userId: UserId
): Promise<AdmissionRow | null> {
  return ((await client.from(admissionTable).where('user_id', userId).first()) ??
    null) as AdmissionRow | null
}

/** Map a stored row and the account's current email to the public record. */
export function toAdmissionRecord(row: AdmissionRow, email: string): AdmissionRecord {
  const recordedAt = readIsoTimestamp(row.invitation_recorded_at)
  const decidedAt = readIsoTimestamp(row.approval_decided_at)
  return {
    userId: row.user_id,
    email,
    requestedAt: readIsoTimestamp(row.requested_at),
    invitation:
      recordedAt && row.invitation_source && row.invited_email !== null
        ? {
            invitationId: row.invitation_id,
            email: row.invited_email,
            role: row.invited_role,
            recordedAt,
            source: row.invitation_source,
          }
        : null,
    approval:
      row.approval_status && decidedAt
        ? { status: row.approval_status, actorId: row.approval_actor_id, decidedAt }
        : null,
    createdAt: readIsoTimestamp(row.created_at)!,
    updatedAt: readIsoTimestamp(row.updated_at)!,
  }
}

/**
 * Update the user's row with `values`, or insert one. The caller holds the user lock or created
 * the user in this transaction, so the read and the write cannot race for the same user.
 */
export async function upsertAdmissionRow(
  trx: Trx,
  userId: UserId,
  values: Record<string, unknown>,
  now: string
): Promise<AdmissionRow> {
  const existing = await readAdmissionRow(trx, userId)
  if (existing)
    await trx
      .from(admissionTable)
      .where('id', existing.id)
      .update({ ...values, updated_at: now })
  else
    await trx
      .table(admissionTable)
      .insert({ ...values, user_id: userId, created_at: now, updated_at: now })
  return (await readAdmissionRow(trx, userId))!
}

const statuses: readonly AdmissionApprovalStatus[] = ['pending', 'approved', 'rejected', 'revoked']

/**
 * Admission records ordered by creation, after `authorize.list` allows the actor. `pending` lists
 * people who asked and have no decision; omit `status` for every record.
 *
 * @throws {InvalidArgumentsException} If approval is disabled.
 * @throws {E_ADMISSION_INVALID_LIST_QUERY} If a filter, limit or cursor is invalid.
 * @throws {E_ADMISSION_UNKNOWN_ACTOR} If the actor is unknown.
 * @throws {E_ADMISSION_FORBIDDEN} If the credential fails, the actor is not admitted or `authorize.list` denies access.
 * @throws {AggregateError} If transaction work and cleanup both fail before commit.
 * @throws {E_ACCOUNT_KIT_POST_COMMIT} If transaction cleanup fails after commit.
 * @throws Propagates other errors from the transaction or application callbacks.
 */
export async function paginateAdmissions(
  deps: AdmissionDependencies,
  {
    actorId,
    current,
    cursor,
    status,
    limit: requestedLimit,
  }: AdmissionActorInput & {
    status?: AdmissionApprovalStatus
    cursor?: string
    limit?: number
  }
): Promise<AdmissionPage> {
  const { authorize } = requireApproval(deps.config)
  const limit = requestedLimit ?? 25
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission page limit')
  if (status !== undefined && !statuses.includes(status))
    throw new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission status')
  const position = cursor === undefined ? null : decodeKeysetCursor(cursor)
  const { users } = deps.kit
  return new TransactionManager(deps.db).run(async (trx) => {
    await users.lock(trx, actorId)
    await verifyActorCredential(actorId, current, trx)
    const actor = await users.findById(actorId, trx)
    if (!actor) throw new E_ADMISSION_UNKNOWN_ACTOR()
    const actorRow = await readAdmissionRow(trx, actor.id)
    if (!evaluateAdmission(deps.config, actor, actorRow).admitted) throw new E_ADMISSION_FORBIDDEN()
    if ((await authorize.list(actor, { trx })) !== true) throw new E_ADMISSION_FORBIDDEN()

    const query = trx
      .from(admissionTable)
      .whereNotNull('user_id')
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .limit(limit + 1)
    if (status === 'pending') query.whereNotNull('requested_at').whereNull('approval_status')
    else if (status) query.where('approval_status', status)
    if (position) {
      // The cursor carries ISO 8601 UTC; compare in the form this engine stores.
      const createdAt = sqlTimestamp(trx, DateTime.fromISO(position.createdAt, { zone: 'utc' }))
      query.where((builder) =>
        builder
          .where('created_at', '>', createdAt)
          .orWhere((nested) => nested.where('created_at', createdAt).where('id', '>', position.id))
      )
    }
    const rows = (await query) as AdmissionRow[]
    const page = rows.slice(0, limit)
    const items: AdmissionRecord[] = []
    for (const row of page) {
      const user = await users.findById(row.user_id, trx)
      // The account can be deleted between the two reads; it no longer has a record.
      if (user) items.push(toAdmissionRecord(row, user.email))
    }
    const last = rows.length > limit ? page.at(-1)! : null
    return {
      items,
      // The driver may return a Date or an SQL string; the cursor always carries ISO 8601 UTC.
      nextCursor: last ? encodeKeysetCursor(readIsoTimestamp(last.created_at), last.id) : null,
    }
  })
}

const MAX_KEYSET_CURSOR_LENGTH = 512

type KeysetCursor = { createdAt: string; id: number }

/** The cursor for the page after the row with this `created_at` and `id`. */
function encodeKeysetCursor(createdAt: string | null, id: number): string {
  return Buffer.from(JSON.stringify([createdAt, id])).toString('base64url')
}

/** The cursor must round-trip to its canonical encoding. */
function decodeKeysetCursor(cursor: string): KeysetCursor {
  if (typeof cursor !== 'string' || cursor.length > MAX_KEYSET_CURSOR_LENGTH)
    throw new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission cursor')

  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission cursor')
  }

  if (
    !Array.isArray(decoded) ||
    decoded.length !== 2 ||
    typeof decoded[0] !== 'string' ||
    !DateTime.fromISO(decoded[0], { setZone: true }).isValid ||
    !Number.isSafeInteger(decoded[1]) ||
    decoded[1] < 1 ||
    encodeKeysetCursor(decoded[0], decoded[1]) !== cursor
  )
    throw new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission cursor')
  return { createdAt: decoded[0], id: decoded[1] }
}
