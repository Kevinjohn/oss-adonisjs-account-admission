import type { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { sqlTimestamp, TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type {
  AccountUser,
  CurrentAccount,
  CurrentAccountContext,
  CurrentAccountInput,
  OperatorInviteResult,
  Trx,
  UserId,
} from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import {
  approveFromInvitation,
  decideAdmission,
  recordInviterApproval,
  type AdmissionCallDependencies,
} from './decisions.ts'
import {
  evaluateAdmission,
  extractEmailDomain,
  isDomainAllowed,
  normalizeEmail,
  readAdmissionEvidence,
  requireApproval,
} from './domain.ts'
import {
  E_ADMISSION_INVALID_SESSION,
  E_ADMISSION_REQUIRED,
  E_ADMISSION_UNVERIFIED_EMAIL,
} from './errors.ts'
import { withAdmissionNotification } from './notifications.ts'
import {
  applyOperatorDecision,
  bootstrapOperatorInvitation,
  cancelBootstrap,
  grantOperatorInvitation,
} from './operator.ts'
import {
  paginateAdmissions,
  readAdmissionRow,
  readAdmissionRows,
  toAdmissionRecord,
  upsertAdmissionRow,
} from './store.ts'
import type {
  AdmissionActorInput,
  AdmissionApprovalStatus,
  AdmissionDecidedContext,
  AdmissionDecision,
  AdmissionDependencies,
  AdmissionEvaluation,
  AdmissionGuard,
  AdmissionPage,
  AdmissionRecord,
} from './types.ts'

const serviceByProxy = new WeakMap<AccountAdmission, AccountAdmission>()

/**
 * Run a lookup in the caller's `trx`. Without one, read the admission row from the primary, never
 * a read replica; the users adapter decides where the account is read. On SQLite, read in a
 * package transaction: inside another Account Kit or Admission transaction it throws at once
 * instead of waiting for the single connection.
 *
 * @throws {AggregateError} On SQLite, if transaction work and cleanup fail before a commit is confirmed.
 */
function lookup<T>(
  db: AdmissionDependencies['db'],
  trx: Trx | undefined,
  read: (users: Trx | undefined, admissions: QueryClientContract) => Promise<T>
): Promise<T> {
  if (trx) return read(trx, trx)
  const primary = db.connection(undefined, { mode: 'write' })
  // A Lucid global transaction (test suites) owns the connection: read through it, as before.
  if (primary.isTransaction) return read(undefined, primary)
  if (primary.dialect.name === 'better-sqlite3' || primary.dialect.name === 'sqlite3')
    return new TransactionManager(db).run((own) => read(own, own))
  return read(undefined, primary)
}

/** Refuse an account that is not active (unless `active: false`) or not admitted. */
function assertAdmitted(
  { account, decision }: { account: CurrentAccount; decision: AdmissionDecision },
  options: { active?: boolean }
): void {
  if (options.active !== false && !account.active) throw new E_ADMISSION_UNVERIFIED_EMAIL()
  if (!decision.admitted) throw new E_ADMISSION_REQUIRED(decision)
}

/** Retain the original instance for private dependency access from a proxied service method. */
export function createAdmissionProxy(
  service: AccountAdmission,
  handler: ProxyHandler<AccountAdmission>
): AccountAdmission {
  const proxy = new Proxy(service, handler)
  serviceByProxy.set(proxy, service)
  return proxy
}

/**
 * Admission: whether an account may use the application. Resolve it with
 * `app.container.make(AccountAdmission)`. The decision is read from the database on every call.
 *
 * @example
 * ```ts
 * import { AccountAdmission } from '@kevinjohn/adonisjs-account-admission'
 * import app from '@adonisjs/core/services/app'
 *
 * const admission = await app.container.make(AccountAdmission)
 * const record = await admission.record(userId)
 * ```
 */
export class AccountAdmission {
  readonly #deps: AdmissionDependencies

  constructor(deps: AdmissionDependencies) {
    this.#deps = deps
  }

  static #dependencies(service: AccountAdmission): AdmissionDependencies {
    return (serviceByProxy.get(service) ?? service).#deps
  }

  /** Private configuration and database, with `kit` and `decide` read through the receiver. */
  static #callDependencies(service: AccountAdmission): AdmissionCallDependencies {
    const { db, config } = AccountAdmission.#dependencies(service)
    return { db, config, kit: service.kit, decide: (user, trx) => service.decide(user, trx) }
  }

  /** The connected Account Kit service. */
  get kit(): AccountKit {
    return AccountAdmission.#dependencies(this).kit
  }

  /** The configured guard, when middleware can use it as a default. */
  get guard(): AdmissionGuard | undefined {
    return AccountAdmission.#dependencies(this).config.guard
  }

  /** Record an inviter's approval inside Account Kit's acceptance transaction. */
  [recordInviterApproval](
    user: AccountUser,
    trx: Trx,
    inviterId: UserId,
    scope?: string | null
  ): Promise<void> {
    return approveFromInvitation(
      AccountAdmission.#callDependencies(this),
      trx,
      user,
      inviterId,
      scope
    )
  }

  /**
   * Evaluates the enabled requirements for `user`. The caller holds the user lock in `trx`.
   *
   * @example
   * ```ts
   * const decision = await admission.decide(user, trx)
   * ```
   */
  async decide(user: AccountUser, trx: Trx): Promise<AdmissionDecision> {
    return evaluateAdmission(
      AccountAdmission.#dependencies(this).config,
      user,
      await readAdmissionRow(trx, user.id)
    )
  }

  /**
   * Evaluates admission in the same transaction as `kit.authentication.withCurrent`. That
   * holds the account lock and locks the credential row when the strategy has one.
   *
   * @example
   * ```ts
   * const { account, decision } = await admission.current(current)
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  current(
    input: CurrentAccountInput
  ): Promise<{ account: CurrentAccount; decision: AdmissionDecision }> {
    return this.kit.authentication.withCurrent(input, async ({ account, trx }) => {
      const user = await this.kit.users.findById(input.userId, trx)
      if (!user) throw new E_ADMISSION_INVALID_SESSION()
      return { account, decision: await this.decide(user, trx) }
    })
  }

  /**
   * The gate for protected routes. Like `current`, then throws `E_ADMISSION_UNVERIFIED_EMAIL` (an
   * `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`) for an account that is not active (claimed) in Account Kit
   * (unless `active: false`) and `E_ADMISSION_REQUIRED` unless admitted. An active account can have
   * an unconfirmed address; the domain requirement separately requires a confirmed one.
   *
   * @example
   * ```ts
   * const { account } = await admission.require(current)
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  async require(
    input: CurrentAccountInput,
    options: { active?: boolean } = {}
  ): Promise<{ account: CurrentAccount; decision: AdmissionDecision }> {
    const result = await this.current(input)
    assertAdmitted(result, options)
    return result
  }

  /**
   * Applies the same gate as `require`, then calls `run` in the same transaction, so the account
   * stays locked and admitted while your own rows are written. `run` receives the
   * `kit.authentication.withCurrent` context and the `decision`. Use only its `trx` and no remote
   * side effects: it may run again when SQLite retries a busy transaction. Throwing rolls back.
   *
   * @example
   * ```ts
   * const note = await admission.withAdmitted(current, async ({ account, trx }) => {
   *   return Note.create({ userId: account.id, body }, { client: trx })
   * })
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  withAdmitted<T>(
    input: CurrentAccountInput,
    run: (context: CurrentAccountContext & { decision: AdmissionDecision }) => Promise<T>,
    options: { active?: boolean } = {}
  ): Promise<T> {
    return this.kit.authentication.withCurrent(input, async (current) => {
      const user = await this.kit.users.findById(current.account.id, current.trx)
      if (!user) throw new E_ADMISSION_INVALID_SESSION()
      const decision = await this.decide(user, current.trx)
      assertAdmitted({ account: current.account, decision }, options)
      return run({ ...current, decision })
    })
  }

  /**
   * Whether the user is admitted; false for an unknown user. For `authorize` and
   * `exportAccountData` callbacks: pass their `trx` when they have one. With `trx`, the answer
   * comes from `decide`. Without `trx` the admission row is read from the primary; on SQLite a call
   * inside an Account Kit or Admission transaction throws a `RuntimeException`.
   *
   * @example
   * ```ts
   * const admitted = await admission.isAdmitted(userId, trx)
   * ```
   *
   * @throws {RuntimeException} On SQLite, without `trx` inside an Account Kit or Admission transaction.
   * @throws {AggregateError} On SQLite, if transaction work and cleanup fail before a commit is confirmed.
   */
  async isAdmitted(userId: UserId, trx?: Trx): Promise<boolean> {
    const { db, config } = AccountAdmission.#dependencies(this)
    return lookup(db, trx, async (users, admissions) => {
      const user = await this.kit.users.findById(userId, users)
      if (!user) return false
      if (trx) {
        const { admitted } = await this.decide(user, trx)
        return admitted
      }
      return evaluateAdmission(config, user, await readAdmissionRow(admissions, user.id)).admitted
    })
  }

  /**
   * The user's admission record, or null for an unknown user or one with no admission row. Pass the
   * caller's `trx` to see its uncommitted writes. Ids reach the users adapter as given, and reads
   * without `trx` behave as in `isAdmitted`.
   *
   * @example
   * ```ts
   * const record = await admission.record(userId)
   * ```
   *
   * @throws {RuntimeException} On SQLite, without `trx` inside an Account Kit or Admission transaction.
   * @throws {AggregateError} On SQLite, if transaction work and cleanup fail before a commit is confirmed.
   */
  async record(userId: UserId, trx?: Trx): Promise<AdmissionRecord | null> {
    return lookup(AccountAdmission.#dependencies(this).db, trx, async (users, admissions) => {
      const user = await this.kit.users.findById(userId, users)
      if (!user) return null
      const row = await readAdmissionRow(admissions, user.id)
      return row ? toAdmissionRecord(row, user.email) : null
    })
  }

  /**
   * The record and decision of several users, for pages such as a member directory. The map is keyed
   * by the ids as passed and omits unknown users. Each `record` equals `record(id)`, and each
   * `decision` is evaluated from the same row by the configured rules; overriding `decide` in a test
   * does not change it. Reads the admission rows in one query per 1000 users, and none for an empty
   * list. The accounts come from Account Kit's `users.findByIds`, which reads them one by one when
   * your users adapter has no `findByIds`. Reads without `trx` behave as in `isAdmitted`.
   *
   * @example
   * ```ts
   * const evaluations = await admission.evaluateUsers([1, 2, 3], trx)
   * const admitted = evaluations.get(1)?.decision.admitted ?? false
   * ```
   *
   * @throws {RuntimeException} On SQLite, without `trx` inside an Account Kit or Admission transaction.
   * @throws {AggregateError} On SQLite, if transaction work and cleanup fail before a commit is confirmed.
   */
  async evaluateUsers(
    userIds: readonly UserId[],
    trx?: Trx
  ): Promise<Map<UserId, AdmissionEvaluation>> {
    if (userIds.length === 0) return new Map()
    const { db, config } = AccountAdmission.#dependencies(this)
    return lookup(db, trx, async (users, admissions) => {
      const accounts = await this.kit.users.findByIds(userIds, users)
      const rows = await readAdmissionRows(
        admissions,
        Array.from(accounts.values(), (user) => user.id)
      )
      const evaluations = new Map<UserId, AdmissionEvaluation>()
      for (const [userId, user] of accounts) {
        const row = rows.get(String(user.id)) ?? null
        evaluations.set(userId, {
          record: row ? toAdmissionRecord(row, user.email) : null,
          decision: evaluateAdmission(config, user, row),
        })
      }
      return evaluations
    })
  }

  /**
   * Whether `email` would meet the domain requirement once confirmed. True when the requirement is
   * off; false, never throwing, for a malformed address.
   *
   * @example
   * ```ts
   * const eligible = admission.eligibleDomain('sam@example.test')
   * ```
   */
  eligibleDomain(email: string): boolean {
    const rule = AccountAdmission.#dependencies(this).config.domain
    if (!rule) return true
    if (typeof email !== 'string') return false
    const domain = extractEmailDomain(normalizeEmail(email))
    return domain !== null && isDomainAllowed(domain, rule)
  }

  /**
   * Records that the signed-in person asked for approval, so `list({ status: 'pending' })` shows
   * them. Idempotent; emits `admission.requested` once. Refuses an account that is not active
   * (claimed) in Account Kit. After any decision a request changes nothing and emits nothing; an
   * approver can still approve a rejected or revoked account.
   *
   * @example
   * ```ts
   * const record = await admission.request(current)
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  async request(input: CurrentAccountInput): Promise<AdmissionRecord> {
    requireApproval(AccountAdmission.#dependencies(this).config)
    const operationId = randomUUID()
    const { record } = await withAdmissionNotification<{ record: AdmissionRecord; first: boolean }>(
      AccountAdmission.#dependencies(this).config,
      (capture) =>
        this.kit.authentication.withCurrent(input, async ({ account, trx }) => {
          if (!account.active) throw new E_ADMISSION_UNVERIFIED_EMAIL()
          const user = await this.kit.users.findById(input.userId, trx)
          if (!user) throw new E_ADMISSION_INVALID_SESSION()
          let row = await readAdmissionRow(trx, user.id)
          const firstRequest = !row || row.requested_at === null
          // After any decision a request changes nothing. Approvers can still approve a rejected
          // or revoked account without one. An incomplete stored decision is no decision, as for
          // the gate.
          const undecided = readAdmissionEvidence(row).approval === null
          if (firstRequest && undecided) {
            const now = sqlTimestamp(trx, DateTime.utc())
            row = await upsertAdmissionRow(trx, user.id, { requested_at: now }, now)
          }
          return capture(trx, {
            record: toAdmissionRecord(row!, user.email),
            first: firstRequest && undecided,
          })
        }),
      (value) =>
        value.first
          ? { type: 'admission.requested', userId: value.record.userId, operationId }
          : null
    )
    return record
  }

  /**
   * Approves `userId` after authorizing the admitted actor. A live credential is revalidated under
   * the account locks. The actor cannot decide their own admission.
   *
   * @example
   * ```ts
   * await admission.approve({ actorId, userId, credential: 'live', current: verifyCredential })
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  approve(
    input: AdmissionActorInput & {
      userId: UserId
      scope?: string | null
      /**
       * Writes application rows that commit with the approval, such as a membership in `scope`.
       * Runs after the approval is written, with both accounts locked. Use only `trx` and no
       * remote side effects: it may run again when SQLite retries a busy transaction. Throwing
       * rolls back the approval.
       */
      onApprovedTransaction?: (context: AdmissionDecidedContext) => Promise<void>
    }
  ): Promise<AdmissionRecord> {
    return decideAdmission(
      AccountAdmission.#callDependencies(this),
      input,
      'approve',
      input.onApprovedTransaction
    )
  }

  /**
   * Rejects `userId`, who has no decision yet. Same actor rules as `approve`.
   *
   * @example
   * ```ts
   * await admission.reject({ actorId, userId, credential: 'live', current: verifyCredential })
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  reject(
    input: AdmissionActorInput & { userId: UserId; scope?: string | null }
  ): Promise<AdmissionRecord> {
    return decideAdmission(AccountAdmission.#callDependencies(this), input, 'reject')
  }

  /**
   * Revokes an approved `userId` with the same actor rules as `approve`.
   * Sessions stay. The next gated request is refused.
   *
   * @example
   * ```ts
   * await admission.revoke({ actorId, userId, credential: 'live', current: verifyCredential })
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  revoke(
    input: AdmissionActorInput & { userId: UserId; scope?: string | null }
  ): Promise<AdmissionRecord> {
    return decideAdmission(AccountAdmission.#callDependencies(this), input, 'revoke')
  }

  /**
   * Admission records a page at a time, after `authorize.list` allows the locked actor.
   * A live credential is revalidated under the account lock. `status: 'pending'` lists only
   * accounts that asked for approval through `request` and have no decision yet. A page omits
   * accounts the users adapter no longer finds (and any records removed by `authorize.filterList`),
   * and one call reads a bounded number of rows, so a page can hold fewer items than `limit`, even
   * none, while `nextCursor` is not null. Continue until it is null.
   *
   * @example
   * ```ts
   * const page = await admission.list({ actorId, credential: 'live', current: verifyCredential })
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  list(
    input: AdmissionActorInput & {
      status?: AdmissionApprovalStatus
      cursor?: string
      limit?: number
      scope?: string | null
    }
  ): Promise<AdmissionPage> {
    return paginateAdmissions(AccountAdmission.#callDependencies(this), input)
  }

  /**
   * Operator context only: callers with shell access (Ace commands). No actor, no `authorize`;
   * never expose these methods to an HTTP request.
   */
  get operator() {
    return {
      /**
       * Approve a person from the operator console.
       *
       * @example
       * ```ts
       * await admission.operator.approve({ email: 'sam@example.test' })
       * ```
       * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
       */
      approve: (input: { email: string }): Promise<AdmissionRecord> =>
        applyOperatorDecision(AccountAdmission.#callDependencies(this), input, 'approve'),
      /**
       * Revoke admission from the operator console.
       *
       * @example
       * ```ts
       * await admission.operator.revoke({ email: 'sam@example.test' })
       * ```
       * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
       */
      revoke: (input: { email: string }): Promise<AdmissionRecord> =>
        applyOperatorDecision(AccountAdmission.#callDependencies(this), input, 'revoke'),
      /**
       * Record operator-provided invitation evidence.
       *
       * @example
       * ```ts
       * await admission.operator.grantInvitation({ email: 'sam@example.test' })
       * ```
       *
       * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
       */
      grantInvitation: (input: { email: string; role?: string }): Promise<AdmissionRecord> =>
        grantOperatorInvitation(AccountAdmission.#callDependencies(this), input),
      /**
       * Issues an operator invitation and an approval waiting for the account it creates; that
       * account lands admitted once its invitation evidence is recorded. The approval attaches
       * when the account accepts this invitation through `withInvitationEvidence()`; otherwise
       * run `admission:approve <email>`.
       *
       * @example
       * ```ts
       * await admission.operator.bootstrap({ email: 'sam@example.test', role: 'admin' })
       * ```
       *
       * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
       */
      bootstrap: (input: { email: string; role: string }): Promise<OperatorInviteResult> =>
        bootstrapOperatorInvitation(AccountAdmission.#callDependencies(this), input),
      /**
       * Deletes the waiting approval for `email`; returns whether there was one.
       * The Account Kit invitation remains usable.
       *
       * @example
       * ```ts
       * await admission.operator.cancelBootstrap({ email: 'sam@example.test' })
       * ```
       */
      cancelBootstrap: (input: { email: string }): Promise<boolean> =>
        cancelBootstrap(AccountAdmission.#dependencies(this), input.email),
    }
  }
}
