import { RuntimeException } from '@adonisjs/core/exceptions'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import type { ChainableContract } from '@adonisjs/lucid/types/querybuilder'
import {
  readIsoTimestamp,
  sqlTimestamp,
  TransactionManager,
} from '@kevinjohn/adonisjs-account-kit/transaction'
import type { Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { captureActorCredential } from './actor_credential.ts'
import type { AdmissionCallDependencies } from './decisions.ts'
import {
  authorizationContext,
  readAdmissionEvidence,
  requireApproval,
  validateScope,
} from './domain.ts'
import {
  E_ADMISSION_FORBIDDEN,
  E_ADMISSION_INVALID_LIST_QUERY,
  E_ADMISSION_UNKNOWN_ACTOR,
} from './errors.ts'
import type {
  AdmissionActorInput,
  AdmissionApprovalStatus,
  AdmissionPage,
  AdmissionRecord,
} from './types.ts'

export const admissionTable = 'account_admissions'

type TimestampColumn = string | Date
type DecidedStatus = Exclude<AdmissionApprovalStatus, 'pending'>

interface AdmissionRowBase {
  id: number
  created_at: TimestampColumn
  updated_at: TimestampColumn
}

type NoInvitation = {
  invitation_id: null
  invited_email: null
  invited_role: null
  invitation_source: null
  invitation_recorded_at: null
}

type InvitationColumns =
  | NoInvitation
  | ({
      invited_email: string
      invitation_recorded_at: TimestampColumn
    } & (
      | { invitation_source: 'invitation'; invitation_id: number; invited_role: string }
      | { invitation_source: 'operator'; invitation_id: null; invited_role: string | null }
    ))

type OperatorActorColumns = { approval_actor_kind: 'operator'; approval_actor_id: null }
type ApprovalActorColumns =
  OperatorActorColumns | { approval_actor_kind: 'user'; approval_actor_id: UserId | null }

type ApprovalColumns =
  | {
      approval_status: null
      approval_actor_kind: null
      approval_actor_id: null
      approval_decided_at: null
    }
  | (ApprovalActorColumns & {
      approval_status: DecidedStatus
      approval_decided_at: TimestampColumn
    })

/** A waiting operator approval bound to an invitation, before there is an admission account. */
export type BootstrapWaiting = AdmissionRowBase &
  Omit<NoInvitation, 'invitation_id'> &
  OperatorActorColumns & {
    user_id: null
    bootstrap_email: string
    invitation_id: number
    requested_at: null
    approval_status: 'approved'
    approval_decided_at: TimestampColumn
  }

/** The invitation and approval evidence recorded for an existing account. */
export type UserBound = AdmissionRowBase &
  InvitationColumns &
  ApprovalColumns & {
    user_id: UserId
    bootstrap_email: null
    requested_at: TimestampColumn | null
  }

/** The user's admission row, or null when nothing was recorded for them. */
export async function readAdmissionRow(
  client: QueryClientContract,
  userId: UserId
): Promise<UserBound | null> {
  return ((await client.from(admissionTable).where('user_id', userId).first()) ??
    null) as UserBound | null
}

/** Users per `readAdmissionRows` query, below every engine's limit on bound parameters. */
const ROW_BATCH_SIZE = 1000

/** The admission rows of several users, keyed by the user id as a string. */
export async function readAdmissionRows(
  client: QueryClientContract,
  userIds: readonly UserId[]
): Promise<Map<string, UserBound>> {
  const rows = new Map<string, UserBound>()
  for (let start = 0; start < userIds.length; start += ROW_BATCH_SIZE) {
    const batch = (await client
      .from(admissionTable)
      .whereIn('user_id', userIds.slice(start, start + ROW_BATCH_SIZE))) as UserBound[]
    for (const row of batch) rows.set(String(row.user_id), row)
  }
  return rows
}

/** The operator approval waiting for this exact invitation and address. */
export async function readBootstrapWaiting(
  client: QueryClientContract,
  email: string,
  invitationId: number
): Promise<BootstrapWaiting | null> {
  return ((await client
    .from(admissionTable)
    .where('bootstrap_email', email)
    .whereNull('user_id')
    .where('invitation_id', invitationId)
    .first()) ?? null) as BootstrapWaiting | null
}

/**
 * Delete every waiting bootstrap approval whose Account Kit invitation is no longer live: expired
 * for over a minute, revoked, pruned, replaced, or consumed by an acceptance that did not run the
 * evidence hook. The minute keeps the row for an acceptance that consumed the invitation just
 * before it expired and has not claimed the row yet, and absorbs clock skew between app servers.
 */
export async function deleteStaleBootstrapApprovals(trx: Trx): Promise<void> {
  const cutoff = sqlTimestamp(trx, DateTime.utc().minus({ minutes: 1 }))
  await trx
    .from(admissionTable)
    .whereNull('user_id')
    .whereNotExists((query) =>
      query
        .from('account_invitations')
        .whereColumn('account_invitations.id', 'account_admissions.invitation_id')
        .whereColumn('account_invitations.email', 'account_admissions.bootstrap_email')
        .where('expires_at', '>', cutoff)
    )
    .delete()
}

/** Map a stored row and the account's current email to the public record. */
export function toAdmissionRecord(row: UserBound, email: string): AdmissionRecord {
  return {
    userId: row.user_id,
    email,
    ...readAdmissionEvidence(row),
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
): Promise<UserBound> {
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

/** The most page-sized batches one `list` call reads while skipping missing accounts. */
const MAX_LIST_BATCHES = 10

const statuses: readonly AdmissionApprovalStatus[] = ['pending', 'approved', 'rejected', 'revoked']

/**
 * A complete stored decision, as `readAdmissionEvidence` reads it. Every term is true or false,
 * never unknown, so `NOT` keeps rows whose decision columns are null.
 */
function whereDecided(query: ChainableContract): void {
  query
    .whereNotNull('approval_status')
    .whereNotNull('approval_decided_at')
    .whereNotNull('approval_actor_kind')
    .where((actor) =>
      actor
        .where('approval_actor_kind', 'user')
        .orWhere((operator) =>
          operator.where('approval_actor_kind', 'operator').whereNull('approval_actor_id')
        )
    )
}

/** Freeze an isolated view of one admission record so a callback cannot mutate the original. */
export function freezeAdmissionView(record: AdmissionRecord): AdmissionRecord {
  return Object.freeze({
    ...record,
    invitation: record.invitation ? Object.freeze({ ...record.invitation }) : null,
    approval: record.approval ? Object.freeze({ ...record.approval }) : null,
  })
}

/**
 * Apply `filterList` to one batch and enforce strict subset, uniqueness and batch-order
 * preservation so the callback can neither fabricate, duplicate nor mutate returned records.
 */
async function filterAdmissionBatch(
  filterList: NonNullable<
    NonNullable<AdmissionCallDependencies['config']['approval']>['authorize']['filterList']
  >,
  actor: Parameters<typeof filterList>[0],
  items: AdmissionRecord[],
  authContext: ReturnType<typeof authorizationContext>
): Promise<AdmissionRecord[]> {
  const views = items.map(freezeAdmissionView)
  const indexByView = new Map<AdmissionRecord, number>(views.map((view, index) => [view, index]))
  const filtered = await filterList(actor, Object.freeze(views), authContext)
  if (!Array.isArray(filtered))
    throw new RuntimeException('admission: approval.authorize.filterList must return an array')

  const keptIndices = new Set<number>()
  for (let i = 0; i < filtered.length; i++) {
    if (!(i in filtered))
      throw new RuntimeException(
        'admission: approval.authorize.filterList must return a dense subset of the supplied records'
      )
    const originalIndex = indexByView.get(filtered[i])
    if (originalIndex === undefined || keptIndices.has(originalIndex))
      throw new RuntimeException(
        'admission: approval.authorize.filterList must return unique records from the supplied batch'
      )
    keptIndices.add(originalIndex)
  }
  return items.filter((_, index) => keptIndices.has(index))
}

/**
 * Admission records ordered by creation, after `authorize.list` allows the actor. `pending` lists
 * people who asked and have no decision; omit `status` for every record. A page skips accounts the
 * users adapter no longer finds, so it can hold fewer items than `limit`, or none, while
 * `nextCursor` is not null.
 *
 * @throws {E_ADMISSION_APPROVAL_DISABLED} If approval is disabled.
 * @throws {E_ADMISSION_INVALID_LIST_QUERY} If a filter, limit or cursor is invalid.
 * @throws {E_ADMISSION_UNKNOWN_ACTOR} If the actor is unknown.
 * @throws {E_ADMISSION_FORBIDDEN} If the credential fails, the actor is not admitted or `authorize.list` denies access.
 * @throws {AggregateError} If transaction work and cleanup both fail before commit.
 * @throws {E_ACCOUNT_KIT_POST_COMMIT} If transaction cleanup fails after commit.
 * @throws Propagates other errors from the transaction or application callbacks.
 */
export async function paginateAdmissions(
  deps: AdmissionCallDependencies,
  input: AdmissionActorInput & {
    status?: AdmissionApprovalStatus
    cursor?: string
    limit?: number
    scope?: string | null
  }
): Promise<AdmissionPage> {
  const { actorId, verifyActorCredential } = captureActorCredential(input)
  const { cursor, status, limit: requestedLimit } = input
  const { authorize } = requireApproval(deps.config)
  const limit = requestedLimit ?? 25
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission page limit')
  if (status !== undefined && !statuses.includes(status))
    throw new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission status')
  const scope = validateScope(
    input.scope,
    () => new E_ADMISSION_INVALID_LIST_QUERY('Invalid admission scope')
  )
  const initialPosition = cursor === undefined ? null : decodeKeysetCursor(cursor)
  const { users } = deps.kit
  return new TransactionManager(deps.db).run(async (trx) => {
    await users.lock(trx, actorId)
    await verifyActorCredential(trx)
    const actor = await users.findById(actorId, trx)
    if (!actor) throw new E_ADMISSION_UNKNOWN_ACTOR()
    const { admitted } = await deps.decide(actor, trx)
    if (!admitted) throw new E_ADMISSION_FORBIDDEN()
    const authContext = authorizationContext(trx, scope)
    if ((await authorize.list(actor, authContext)) !== true) throw new E_ADMISSION_FORBIDDEN()

    // The cursor carries ISO 8601 UTC. Compare in the form this engine stores.
    let position: { createdAt: TimestampColumn; id: number } | null = initialPosition && {
      createdAt: sqlTimestamp(trx, DateTime.fromISO(initialPosition.createdAt, { zone: 'utc' })),
      id: initialPosition.id,
    }
    for (let batch = 1; ; batch++) {
      const query = trx
        .from(admissionTable)
        .whereNotNull('user_id')
        .orderBy('created_at', 'asc')
        .orderBy('id', 'asc')
        .limit(limit + 1)
      if (status === 'pending') query.whereNotNull('requested_at').whereNot(whereDecided)
      else if (status) query.where('approval_status', status).where(whereDecided)
      if (position) {
        const { createdAt, id } = position
        query.where((builder) =>
          builder
            .where('created_at', '>', createdAt)
            .orWhere((nested) => nested.where('created_at', createdAt).where('id', '>', id))
        )
      }

      const rows = (await query) as UserBound[]
      const pageRows = rows.slice(0, limit)
      const accounts = await users.findByIds(
        pageRows.map((row) => row.user_id),
        trx
      )
      let items: AdmissionRecord[] = []
      for (const row of pageRows) {
        const user = accounts.get(row.user_id)
        // The account can be deleted between the two reads; it no longer has a record.
        if (user) items.push(toAdmissionRecord(row, user.email))
      }
      if (authorize.filterList && items.length > 0) {
        const filterList = authorize.filterList.bind(authorize)
        items = await filterAdmissionBatch(filterList, actor, items, authContext)
      }
      if (rows.length <= limit) return { items, nextCursor: null }

      const last = rows[limit - 1]
      const createdAt = readIsoTimestamp(last.created_at)
      if (createdAt === null)
        throw new RuntimeException('Cannot paginate admissions with a missing creation timestamp')
      // Bound the work of one call, which holds the actor lock: stop after a few batches of
      // missing accounts and let the caller continue from the cursor.
      if (items.length || batch === MAX_LIST_BATCHES)
        return { items, nextCursor: encodeKeysetCursor(createdAt, last.id) }
      position = { createdAt: last.created_at, id: last.id }
    }
  })
}

const MAX_KEYSET_CURSOR_LENGTH = 512

type KeysetCursor = { createdAt: string; id: number }

/** The cursor for the page after the row with this `created_at` and `id`. */
function encodeKeysetCursor(createdAt: string, id: number): string {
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
