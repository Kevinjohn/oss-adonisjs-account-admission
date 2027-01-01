# Changelog

## 0.13.0 - 2027-01-01

### Added

- Add `evaluateUsers(userIds, trx?)`, which returns the record and decision of several users in a
  `Map` with one admission query per 1000 users.
- Add `withAdmitted(input, run, options?)`, which applies the `require` gate and runs your callback in
  the same transaction.

### Changed

- `list` loads a page's accounts with one `users.findByIds` call instead of one lookup per row. Custom
  users adapters without `findByIds` keep working through Account Kit's fallback.
- **Breaking:** `E_ADMISSION` exceptions answer `{ errors: [{ code, message }] }` with
  `Cache-Control: no-store`. The entry carries `decision` for `E_ADMISSION_REQUIRED` and
  `committed: true` for `E_ADMISSION_POST_COMMIT`. They no longer use the application's content
  negotiation and status pages. The message is translated under `errors.<code>` when `ctx.i18n`
  exists. Catch the exception in your HTTP exception handler to render a page.
- Export the exception classes behind the `E_ADMISSION*` names, such as `AdmissionRequiredException`,
  so that a library's generated declarations can name them.
- Require Account Kit 0.19.0 exactly. Upgrade both packages together.

## 0.12.2 - 2026-12-31

- Require Account Kit 0.18.3 exactly. Upgrade both packages together.

## 0.12.1 - 2026-12-29

- Require Account Kit 0.18.2 exactly. Upgrade both packages together.

## 0.12.0 - 2026-12-27

### Added

- Accept `onApprovedTransaction` on `approve`: an awaited callback that receives
  `{ actor, subject, record, trx, scope }` and writes application rows, such as a company
  membership, in the approval's transaction. Throwing rolls back the approval.

### Changed

- Require Account Kit 0.18.1 exactly. Upgrade both packages together.
- Move the guides and generated API reference to Astro Starlight. The documentation build checks
  local links, assets and heading anchors in the downloadable site.

### Fixed

- Accepting an invitation with `withInvitationEvidence({ approve: true })` no longer deadlocks on
  PostgreSQL with its inviter resending or revoking it, or with an approval in one of its scopes.
  Someone who first invites the address while the acceptance runs can still cause a deadlock.

## 0.11.0 - 2026-12-26

### Added

- Accept optional `scope?: string | null` on `approve`, `reject`, `revoke` and `list`, validating
  it (`E_ADMISSION_INVALID_INPUT` on decisions, `E_ADMISSION_INVALID_LIST_QUERY` on `list`) and
  forwarding it in a frozen `AuthorizationContext` (including `invitation.scope` during
  `withInvitationEvidence({ approve: true })`).
- Add optional `approval.authorize.filterList(actor, records, context)` for per-batch policy
  filtering inside `list` transactions, enforcing strict subset, uniqueness, immutability and
  batch-order invariants (note: account hydration remains sequential within each batch).

### Changed

- Require Account Kit 0.18.0 exactly. Upgrade both packages together.

## 0.10.6 - 2026-12-24

- Require Node.js 24.11.1 or later.
- Require Account Kit 0.17.6 exactly. Upgrade both packages together.
- State the exact Node.js floor in the setup and contributor guides.

## 0.10.5 - 2026-12-17

- Require Account Kit 0.17.5 exactly. Upgrade both packages together.
- Trim unused internals, narrow the declaration build and refresh development tooling.

## 0.10.4 - 2026-12-11

- Require Account Kit `0.17.4` exactly. Upgrade the packages together.
- Add a VitePress documentation site, a generated TypeDoc API reference and source Markdown checks.
  Publish the site on GitHub Pages and document bootstrapping the first administrator.
- Development tooling: `test:consumer` migrates and drives the packed package against the peer
  floors and the latest peers, on SQLite and PostgreSQL 16.

## 0.10.3 - 2026-12-09

- Require Account Kit `0.17.3` exactly. Upgrade the packages together.

## 0.10.2 - 2026-12-07

- Require Account Kit `0.17.2` exactly and upgrade the packages together.
- Align the optional Assembler peer range with the APIs used by configure (`^8.0.0`) and remove the
  unused Vine peer dependency.
- Development tooling: standardize the tracked-file format check and update the TypeScript
  execution, lint and build tool ranges.

## 0.10.1 - 2026-12-07

- Development only: test scripts set their environment variables with a plain shell prefix, and the
  `cross-env` dev dependency is removed. The build copies the stub templates with the `tsdown`
  `copy` option, and the `copyfiles` dev dependency is removed. The published package is
  unchanged.

## 0.10.0 - 2026-12-06

- Require Account Kit `0.17.0` exactly. Upgrade the packages together.
- An `E_ACCOUNT_KIT_POST_COMMIT` or `E_ACCOUNT_KIT_DELIVERY` thrown before commit inside an
  Account Kit transaction, for example from `canAccess` or the `next` callback of
  `withInvitationEvidence`, now reaches the caller as a `RuntimeException` with the original error
  as `cause`. Account Kit 0.17.0 wraps it so a rolled-back operation is not reported as committed.
- Rerunning configure keeps a `defineCommands({ exclude })` entry imported from
  `@kevinjohn/adonisjs-account-admission/define_commands`, including under an alias, and no
  longer adds the full command loader beside it.
- Configure warns when it ignores `--users-table` or `--user-id-type` because an admission
  migration already exists, and says how to regenerate or migrate forward.
- The generated migration indexes approval status pages and approver cleanup on account
  deletion. Existing installs keep working without them; to add them, create an application
  migration such as:

  ```ts
  import { BaseSchema } from '@adonisjs/lucid/schema'

  export default class extends BaseSchema {
    async up() {
      this.schema.alterTable('account_admissions', (table) => {
        table.index(
          ['approval_status', 'created_at', 'id'],
          'account_admissions_status_created_at_id_index'
        )
        table.index(['approval_actor_id'], 'account_admissions_approval_actor_id_index')
      })
    }

    async down() {
      this.schema.alterTable('account_admissions', (table) => {
        table.dropIndex(
          ['approval_status', 'created_at', 'id'],
          'account_admissions_status_created_at_id_index'
        )
        table.dropIndex(['approval_actor_id'], 'account_admissions_approval_actor_id_index')
      })
    }
  }
  ```

- `AdmissionPostCommitCause` is exported from `/types`. The `/errors` export remains.
- `current`, `require` and `request` throw `E_ADMISSION_INVALID_SESSION` and
  `E_ADMISSION_UNVERIFIED_EMAIL`, subclasses of Account Kit's `E_ACCOUNT_KIT_INVALID_SESSION` and
  `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`. Code, status and Kit `instanceof` checks are unchanged; the
  error `name` and constructor are Admission's. A credential Kit refuses still throws Kit's error.
- Decision notifications carry `decidedAt`, the record's decision time, and `actorId` is the
  stored approver id rather than the caller's input. Notifications from separate operations can
  finish in any order: order decisions by `decidedAt`, or re-read the record.
- When `onEvent` throws, `E_ADMISSION_POST_COMMIT.cause.notification` holds the undelivered
  notification so the caller can redeliver it. A retried operation does not notify again.
- Type change: `decidedAt` on decision notifications and `notification` on the observer causes of
  `AdmissionPostCommitCause` are required. Code that builds these values by hand (an `onEvent`
  test double, `new E_ADMISSION_POST_COMMIT({ kind: 'observer', ... })`) must supply them.
- Breaking: each admission conflict has its own code. An invalid decision transition throws
  `E_ADMISSION_INVALID_TRANSITION`, invitation evidence that is already recorded throws
  `E_ADMISSION_INVITATION_ALREADY_RECORDED`, and a bootstrap approval replaced or cancelled while
  its invitation was issued throws `E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED`. The HTTP `code` and
  the Ace `failure` value change from `E_ADMISSION_CONFLICT`; the status stays 409, and
  `instanceof E_ADMISSION_CONFLICT` and `.reason` still match all three. Branch on the new codes.
- Approval operations on an installation without approval throw `E_ADMISSION_APPROVAL_DISABLED`,
  an `InvalidArgumentsException` that keeps the `E_INVALID_ARGUMENTS_EXCEPTION` code.
- Operator commands name the real cause on stderr: disabled approval names `config/admission.ts`,
  a conflict prints its own message, and any other failure prints its code and error name. The
  invitation-disabled line offers `admission:approve` only when approval is enabled.
- Bootstrap, invitation acceptance through `withInvitationEvidence` and operator approve or revoke
  delete every waiting bootstrap approval whose invitation expired over a minute ago or is gone,
  including one left by an acceptance without the hook.
- A bootstrap approval attaches to an account's existing admission row when that row has no
  decision, for example after an operator recorded invitation evidence before activation. A
  recorded decision is still kept.
- `admission:bootstrap` adds `approvalState: 'waiting'` to its JSON result and a stderr notice:
  the approval attaches only when the account accepts the invitation through
  `withInvitationEvidence()`; otherwise run `admission:approve <email>`. `approval: 'approved'`
  keeps its value.
- Approval decisions, approval requests and `list` status filters read an incomplete stored
  decision (missing decision time or a valid actor) as no decision, as the admission gate does.
  Invitation approval still skips such a row.
- `isAdmitted` and `record` without `trx` read the admission row from the primary, never a read
  replica. On SQLite, such a call inside an Account Kit or Admission transaction throws a
  `RuntimeException` at once instead of waiting for the connection. On SQLite, every such call
  now runs in a short Account Kit transaction, which takes the database write lock.
- One `list` call reads at most ten page-sized batches while skipping accounts the users adapter no
  longer finds. A page can hold no items while `nextCursor` is not null; continue until it is null.
- A `fakeAdmission` override of `decide` or `kit` now reaches `approve`, `reject`, `revoke`,
  `list`, the `operator` methods, invitation approval and `isAdmitted` with a `trx`, as the
  testing documentation promised.
- `fakeAdmission` raises `InvalidArgumentsException` for an override it would ignore: a service
  member found only on the overrides object's prototype or as a non-enumerable property. Class
  instances with own arrow-function fields keep working.

## 0.9.0 - 2026-12-02

- Use `defineCommands({ exclude })` from `@kevinjohn/adonisjs-account-admission/define_commands`
  to omit selected Admission commands in `adonisrc.ts`. Unknown or repeated command names raise
  a configuration error. The existing `@kevinjohn/adonisjs-account-admission/commands` loader
  still registers all Admission commands.

## 0.8.0 - 2026-12-02

- Require Account Kit `0.16.0` exactly. Upgrade the packages together.
- Document and test revalidating a live Account Kit credential in Admission's own queue or
  decision transaction, including on single-connection SQLite.

## 0.7.0 - 2026-12-02

- Require Account Kit `0.15.0` exactly. Upgrade the packages together.

- Approval requests leave approved, rejected and revoked records untouched. Admission checks
  require complete evidence and at least one enabled requirement.
- The generated migration checks admission row kinds and evidence tuples. Approval records expose
  `actorKind` so a deleted approver remains distinct from an operator command.
- Invitation approval checks the locked inviter's current admission and decision policy.
  Bootstrap and invitation approvals are audited in the stored record as part of acceptance.
  Decision actions check actor authority before loading the subject, then reject canonical
  self-decisions before writing a decision.
- Bootstrap cancellation requires enabled approval and leaves the Account Kit invitation usable.
  If a bootstrap loses its waiting approval after issue, the conflict preserves any safe
  Account Kit follow-up fault as its cause.
- `E_ADMISSION_POST_COMMIT.cause` distinguishes transaction cleanup failures, notification
  failures and both together using a tagged object.
- Admission validates its configuration at application boot. Test fakes apply to internal
  service calls, and an `undefined` override uses the configured member.
- Approval listing skips batches of unavailable accounts and refuses missing cursor timestamps.
- Listing and decision inputs require `credential: 'live'` with a verifier, or
  `credential: 'trusted'` when the caller guarantees the credential throughout the operation.
- The invitation grant command and operator API report `E_ADMISSION_INVITATION_DISABLED` when
  invitation evidence is disabled. Configure refuses invalid Lucid config syntax before writing.

## 0.6.0 - 2026-12-01

- `defineConfig` accepts `invitation: { required: false }` alongside at least one required rule
  (`domains`, `invitation: { required: true }` or `approval`). Invitation evidence is recorded and
  reported on `AdmissionRecord` and `admission:grant-invitation` works for optional evidence
  without gating admission or adding `requirements.invitation` to `AdmissionDecision`. Configuring
  `invitation: { required: false }` with no required rule is rejected. See
  [optional invitation evidence](docs/guide/rules-and-routes.md#optional-invitation-evidence).
- When `invitation` is omitted, `admission:grant-invitation` and
  `admission.operator.grantInvitation` refuse with an operator-facing message explaining that the
  installation does not use invitation evidence and directing operators to `admission:approve` for
  waiting accounts, instead of the generic invalid-arguments diagnostic.
- **Type change:** `ResolvedAdmissionConfig['invitation']` is now `{ required: boolean } | null`
  instead of `boolean` (matching `domain` and `approval`). Existing applications using
  `invitation: { required: true }` see no runtime change.
- Still requires Account Kit `0.14.0` exactly.

## 0.5.0 - 2026-12-01

- Require Account Kit `0.14.0` exactly.

## 0.4.0 - 2026-12-01

- `withInvitationEvidence` accepts `{ approve: true }`, as its only argument or after `next`.
  Accepting an invitation then also approves an account that has no approval decision, with the
  inviter as the approver, when the inviter's own approval stands. Invitations from an operator,
  a deleted account or a revoked inviter leave the account waiting. Rejected and revoked accounts
  stay refused, and no `admission.approved` event is sent. Existing calls behave as before. See
  [record evidence](docs/guide/rules-and-routes.md#record-evidence-and-clean-up-on-deletion).
- `admission:bootstrap <email>` no longer requires `--role`; the invitation role defaults to
  `owner`.
- Still requires Account Kit `0.13.0` exactly.

## 0.3.0 - 2026-11-30

- Require Account Kit `0.13.0` exactly. See the [installation instructions](README.md#install)
  for both GitHub release archives.
- Approve, reject and revoke check the actor's decision authority before loading the target
  account. Denied actors receive the same refusal for existing and missing targets. Authorised
  actors still receive `User not found` for a missing target.
- **Configuration change:** update `approval.authorize.decide(actor, userId, { trx })` to accept
  the requested `UserId` as its second argument. Validate the ID at the route boundary. If the
  policy needs target details, check the actor's decision authority before reading them through
  the supplied transaction. See [policy migration](docs/guide/approval-operations.md#migrate-a-decision-policy).
- Approve, reject, revoke and list accept an optional host-supplied `current({ actorId, trx })`
  verifier. Return the live credential's user ID or `null` using the supplied transaction.
  Admission refuses the operation if the verifier returns `null` or a different user ID.
  Trusted server-side callers can omit the verifier.
- Decision and list operations capture their inputs at entry and use those values throughout the
  transaction.

## 0.2.0 - 2026-11-30

- Bump `@kevinjohn/adonisjs-account-kit` compatibility to `0.12.0`.
- Normalize mixed-case email addresses in `extractEmailDomain()` so `evaluateAdmission()` handles
  custom adapters that preserve email casing.
- Add a commented `guard` example to `stubs/config/admission.stub` for `middleware.admission()`.
- Add `test:built-exports` and `test:consumer` package scripts, release and compatibility workflows,
  and repository community files.
- Add scoped `fakeAdmission` test fakes via `@kevinjohn/adonisjs-account-admission/testing` with
  `using` / `restore()` support across the default service export, container bindings, and
  admission middleware.

## 0.1.0 - 2026-11-29

- Extract admission into a companion package for Account Kit. Existing admission records retain
  their schema. Replace the old provider and commands, resolve admission through the new service,
  and migrate the configuration and error handling as described in the README.
- Export `AdmissionNotification` and `AdmissionCommandName` from `./types`. The notification
  callback in the admission config is `onEvent`.
- Register opt-in admission middleware in standard kernels and prompt for a verified Lucid
  migration directory when an interactive install has several safe choices.
- Use the published Account Kit 0.11.0 extraction release.
