import type { HttpContext } from '@adonisjs/core/http'
import type { ApplicationService } from '@adonisjs/core/types'
import type { Database } from '@adonisjs/lucid/database'
import type { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import type {
  AccountUser,
  AuthorizationContext,
  CurrentAccountInput,
  Trx,
  UserId,
} from '@kevinjohn/adonisjs-account-kit/types'
import type { AccountAdmission } from './service.ts'

export type { AdmissionCommandName } from './types_commands.ts'

/** Where a person stands on approval. `pending` means no decision has been recorded yet. */
export type AdmissionApprovalStatus = 'pending' | 'approved' | 'rejected' | 'revoked'

/** A machine-readable reason an admission change could not be made. */
export type AdmissionConflictReason =
  'invalid_transition' | 'invitation_already_recorded' | 'bootstrap_approval_changed'

/** Whether a person is admitted, and the state of each enabled requirement. */
export interface AdmissionDecision {
  /** True when at least one requirement is enabled and all enabled requirements are met. */
  admitted: boolean
  /** Only enabled requirements appear. */
  requirements: {
    domain?: { met: boolean; reason?: 'unverified' | 'not_allowed' }
    invitation?: { met: boolean }
    approval?: { met: boolean; status: AdmissionApprovalStatus; requested: boolean }
  }
}

/**
 * Your rules for admission decisions. Each callback must return exactly `true` to allow.
 *
 * @example
 * ```ts
 * const authorize: AdmissionAuthorizeCallbacks = {
 *   decide: async (actor, userId, context) => policies.mayDecide(actor.id, userId, context?.trx),
 *   list: async (actor, context) => policies.mayList(actor.id, context?.trx),
 * }
 * ```
 */
export interface AdmissionAuthorizeCallbacks {
  /**
   * Whether `actor` may decide admission for the requested ID.
   * The application supplies this ID. Validate its type at the route boundary before comparing it
   * with stored IDs in a policy. When the caller supplied `scope` (or during invitation-triggered
   * approval), `context.scope` carries it.
   */
  decide(actor: AccountUser, userId: UserId, context?: AuthorizationContext): Promise<boolean>
  /**
   * Whether `actor` may list records. Without `filterList`, allowing it lets the actor page
   * through every user-bound admission record, each with the account's current email; deny it to
   * approvers whose authority covers only some accounts unless `filterList` restricts the results.
   * When the caller supplied `scope`, `context.scope` carries it. Use `context.trx` for reads
   * while the actor is locked.
   */
  list(actor: AccountUser, context?: AuthorizationContext): Promise<boolean>
  /**
   * Optional per-batch filter for `list`. Called only for non-empty batches resolved inside the
   * listing transaction, with the same `context` (`trx` and optional `scope`) passed to `list`.
   * Return the subset of `records` that `actor` may see. Batches filtered down to zero items
   * advance automatically up to the per-call batch bound.
   */
  filterList?(
    actor: AccountUser,
    records: readonly AdmissionRecord[],
    context?: AuthorizationContext
  ): Promise<readonly AdmissionRecord[]>
}

/**
 * The host-derived actor and how the host verifies their credential.
 *
 * @example
 * ```ts
 * const currentInput = await auth.use('web').current()
 * const actor: AdmissionActorInput = {
 *   actorId: currentInput.userId,
 *   credential: 'live',
 *   current: async ({ trx }) => {
 *     const account = await kit.authentication.currentInTransaction(currentInput, trx)
 *     return account.id
 *   },
 * }
 * await admission.list(actor)
 * ```
 */
export type AdmissionActorInput = { actorId: UserId } & (
  | {
      credential: 'live'
      /**
       * Return the live credential's user ID, or null if invalid. Use the supplied transaction
       * and hold any separate credential lock until commit. The operation may retry this callback
       * and propagates any failure it throws.
       */
      current: (context: { actorId: UserId; trx: Trx }) => Promise<UserId | null>
    }
  | {
      /** The server-side caller guarantees credential validity for the operation. */
      credential: 'trusted'
      current?: never
    }
)

/** A decision written but not yet committed, as `approve` passes it to `onApprovedTransaction`. */
export interface AdmissionDecidedContext extends Readonly<AuthorizationContext> {
  /** The decision's transaction. Admission commits it or rolls it back. */
  readonly trx: Trx
  /** The admitted account that `authorize.decide` allowed to decide. */
  readonly actor: AccountUser
  /** The account the decision is about. */
  readonly subject: AccountUser
  /**
   * A frozen copy of the record as written in `trx`. An approved account can still miss another
   * requirement: `isAdmitted(subject.id, trx)` answers whether it is admitted.
   */
  readonly record: Readonly<Omit<AdmissionRecord, 'invitation' | 'approval'>> & {
    readonly invitation: Readonly<AdmissionInvitationEvidence> | null
    readonly approval: Readonly<NonNullable<AdmissionRecord['approval']>> | null
  }
}

/** Restricts admission to confirmed addresses on these domains. */
export interface AdmissionDomainConfig {
  /** Lowercase ASCII domains such as `example.com`. */
  allowed: string[]
  /** Also admit subdomains of each entry, such as `mail.example.com`. Default false. */
  includeSubdomains?: boolean
}

/**
 * An admission notification passed to `onEvent` after commit. Carries ids only. Each committed
 * operation makes at most one `onEvent` call. Calls from separate operations can finish in any
 * order: order decisions for one user by `decidedAt`, or re-read the record.
 */
export type AdmissionNotification =
  | { type: 'admission.requested'; userId: UserId; operationId: string }
  | {
      type: 'admission.approved' | 'admission.rejected' | 'admission.revoked'
      userId: UserId
      /** The stored approver id, as on the record. Null when an operator command decided. */
      actorId: UserId | null
      /** When the decision was recorded, as an ISO 8601 string; the record's `decidedAt`. */
      decidedAt: string
      operationId: string
      source?: 'operator'
    }
  | {
      type: 'admission.invitation_granted'
      userId: UserId
      operationId: string
      source: 'operator'
    }

/**
 * Failures observed after an admission transaction committed; `E_ADMISSION_POST_COMMIT.cause`.
 * When `onEvent` threw, `notification` is the payload it did not deliver: catch
 * `E_ADMISSION_POST_COMMIT` and redeliver it, since a retried operation does not notify again.
 * A process crash between commit and the callback loses the notification; the stored record is
 * authoritative.
 */
export type AdmissionPostCommitCause =
  | { kind: 'transaction'; transaction: unknown }
  | { kind: 'observer'; observer: unknown; notification: AdmissionNotification }
  | {
      kind: 'transaction_and_observer'
      transaction: unknown
      observer: unknown
      notification: AdmissionNotification
    }

/** Authenticates the request and returns the credential input checked by Account Kit. */
export interface AdmissionGuard {
  /** The Account Kit guard that produced the request credential. */
  name: string
  /** Strategy used to resolve the account credential. */
  strategy: 'session' | 'access_tokens'
  /** Return the current request's Account Kit credential input. */
  current(context: HttpContext): Promise<CurrentAccountInput>
}

/** Options for a route protected by the admission middleware. */
export interface AdmissionMiddlewareOptions {
  /**
   * Require an active (claimed) account in Account Kit before admission. Defaults to true. An
   * active account can have an unconfirmed address; the domain requirement separately requires a
   * confirmed one.
   */
  active?: boolean
  /** The guard for this route, overriding the one in the application config. */
  guard?: AdmissionGuard
}

/** Every configured requirement must be met. Configure at least one required rule. */
export interface AdmissionConfig {
  domains?: AdmissionDomainConfig
  /**
   * Invitation evidence. `required: true` gates admission on it; `required: false` keeps it
   * optional. Either value allows `admission:grant-invitation`; omit it to refuse operator grants
   * and leave evidence out of admission. This setting does not record anything: evidence from an
   * accepted invitation is recorded only when Account Kit's `onInvitationAccepted` is wired through
   * `withInvitationEvidence`. With `required: true` and no hook, only `admission:grant-invitation`
   * supplies evidence.
   *
   * Recorded evidence is permanent history while the account exists. `revoke` needs approval
   * configured and an approved account, so without approval there is no per-user withdrawal: the
   * account stays admitted while the other rules pass, and deleting it is the per-user exit.
   */
  invitation?: { required: boolean }
  approval?: { required: true; authorize: AdmissionAuthorizeCallbacks }
  /** Builds the middleware guard when the configuration resolves. */
  guard?: (app: ApplicationService) => AdmissionGuard | Promise<AdmissionGuard>
  /**
   * Receives admission notifications after commit, at most one call per committed operation.
   * Calls from separate operations can finish in any order: order decisions by `decidedAt`, or
   * re-read the record. A throw surfaces as `E_ADMISSION_POST_COMMIT` with the undelivered
   * payload in `cause.notification`; redeliver it from there.
   */
  onEvent?: (notification: AdmissionNotification) => Promise<void>
}

/** Configuration validated for use by the admission service. */
export interface ResolvedAdmissionConfig {
  domain: { allowed: readonly string[]; includeSubdomains: boolean } | null
  invitation: { required: boolean } | null
  approval: { authorize: AdmissionAuthorizeCallbacks } | null
  guard?: AdmissionGuard
  /** Receives committed admission notifications; failures surface as `E_ADMISSION_POST_COMMIT`. */
  onEvent?: (notification: AdmissionNotification) => Promise<void>
}

/** Options for `withInvitationEvidence`. */
export interface AdmissionInvitationEvidenceOptions {
  /**
   * Also approve the account when it accepts the invitation and has no decision. The inviter
   * must meet every configured admission requirement and be allowed by `authorize.decide`.
   * Approval is audited in the stored record as part of acceptance. Default `false`.
   */
  approve?: boolean
}

/** Invitation evidence recorded for an account. */
export interface AdmissionInvitationEvidence {
  /** The consumed invitation's id, or null for operator evidence. */
  invitationId: number | null
  /** The invited address at the time, kept as history. */
  email: string
  role: string | null
  /** When the evidence was recorded, as an ISO 8601 string. */
  recordedAt: string
  source: 'invitation' | 'operator'
}

/** One account's stored admission state. Timestamps are ISO 8601 strings. */
export interface AdmissionRecord {
  userId: UserId
  /** The account's current email address. */
  email: string
  /** When the person asked for approval, or null. */
  requestedAt: string | null
  invitation: AdmissionInvitationEvidence | null
  /** `actorId` is null for an operator or a deleted approver. `actorKind` distinguishes them. */
  approval:
    | ({
        status: Exclude<AdmissionApprovalStatus, 'pending'>
        decidedAt: string
      } & (
        { actorKind: 'user'; actorId: UserId | null } | { actorKind: 'operator'; actorId: null }
      ))
    | null
  createdAt: string
  updatedAt: string
}

/** One account's stored admission record and the decision evaluated from it. */
export interface AdmissionEvaluation {
  /** Null when nothing was recorded for the account. */
  record: AdmissionRecord | null
  decision: AdmissionDecision
}

/** The dependencies the admission service is built from; the provider supplies them. */
export interface AdmissionDependencies {
  kit: AccountKit
  db: Database
  /** The resolved `config/admission.ts`. */
  config: ResolvedAdmissionConfig
}

/**
 * One page of admission records and the cursor for the next, or null. A page can hold fewer items
 * than the limit, even none, while `nextCursor` is not null; only a null cursor ends the listing.
 */
export interface AdmissionPage {
  items: AdmissionRecord[]
  nextCursor: string | null
}

/** Handle for an active scoped Account Admission test fake. */
export interface AdmissionFake extends Disposable {
  /**
   * Restores the configured Account Admission service. Safe to call more than once.
   *
   * @example
   * ```ts
   * fake.restore()
   * ```
   */
  restore(): void
  /** Restore the fake automatically when leaving a `using` scope. */
  [Symbol.dispose](): void
}

/**
 * Partial Account Admission members replaced while a test fake is active. Other members read
 * `kit` and `decide` through the service, so a `decide` override also reaches `current`,
 * `require`, `withAdmitted`, `isAdmitted` with a `trx`, and the actor checks of `approve`, `reject`, `revoke`,
 * `list` and invitation approval; a `kit` override reaches every member that loads an account.
 * Configuration and the database are not members. A getter on this object is read once, when
 * the fake is installed.
 */
export type AdmissionOverrides = Partial<AccountAdmission>
