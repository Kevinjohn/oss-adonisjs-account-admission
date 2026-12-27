# Operate the approval queue

## Application routes

A signed-in active account can ask for review with `admission.request(input)`. The service records
the first request timestamp. An initial undecided request emits `admission.requested` after commit.
Repeated requests keep the original timestamp. Requests from decided accounts leave their records
unchanged.

Use `admission.list({ ...actor, status, cursor, limit, scope })` from an owner or approver route. Derive
`actor.actorId` from the host's authenticated context. The package checks the actor's admission and calls
`authorize.list(actor, { trx, scope })` (omitting `scope` when the caller did not pass one).
When `authorize.filterList` is configured, each non-empty batch is filtered in one call inside the
same transaction before returning; batches that filter down to zero items advance automatically up
to ten batches per call. `status: 'pending'` lists requested accounts with no decision.
Omit `status` for records of all states. `limit` defaults to 25 and accepts 1–100. Pass
`nextCursor` back unchanged for the next page. Only a null cursor ends pagination. A page may be
shorter than the limit, or empty with a cursor, when the account adapter can no longer find some
accounts or `authorize.filterList` omits them: one call reads at most ten page-sized batches.

Call `approve`, `reject` or `revoke` with `{ ...actor, userId, scope }`. The service checks the actor and
calls `authorize.decide(actor, userId, { trx, scope })` (omitting `scope` when the caller did not
pass one) before loading the target account. A denied actor
gets `E_ADMISSION_FORBIDDEN` for any target. An allowed actor gets `E_ADMISSION_USER_NOT_FOUND`
for a missing target. Self-decisions are forbidden. Note that admission records are account-wide
(one record per user, with no scope column): passing `scope` supplies policy context only, so your
`authorize.decide` and `authorize.filterList` callbacks must verify that the target account belongs
to that scope, and approving or revoking an account applies across the whole application. Also note
that `list` returns sparse pages whenever `filterList` omits part of a batch, and `nextCursor`
encodes the last scanned row's timestamp and ID (not a filtered position).

### Migrate a decision policy

The second argument is the `userId` supplied by the application. Validate it at the route
boundary according to the host's ID type before passing it to a decision method. For example,
validate a numeric route parameter as an integer so a policy comparing IDs with `===` sees `42`
when the URL contains `"42"`. Policies that need a canonical ID or other target details must
first check the actor's decision authority, then load the account with the supplied `trx`.
Keep the denial outcome independent of target existence for callers without decision authority.
Use the supplied transaction for reads in both policy callbacks.

### Revalidate a route credential

Capture the current input from the trusted request guard before calling Admission. With Account
Kit's session guard configured as `web`, use the same callback for a queue read or a decision.

```ts
import admission from '@kevinjohn/adonisjs-account-admission/services/main'
import type { AdmissionActorInput } from '@kevinjohn/adonisjs-account-admission/types'
import kit from '@kevinjohn/adonisjs-account-kit/services/main'

const currentInput = await auth.use('web').current()
const actor = {
  actorId: currentInput.userId,
  credential: 'live',
  current: async ({ trx }) => {
    const account = await kit.authentication.currentInTransaction(currentInput, trx)
    return account.id
  },
} satisfies AdmissionActorInput

await admission.list({ ...actor, status: 'pending' })
await admission.approve({ ...actor, userId })
```

Admission acquires its account locks before invoking `current`. Kit verifies the captured
credential and holds its credential row lock, when present, through Admission's transaction.
Any session activity refresh also belongs to this transaction. Keep the callback safe to repeat
because the transaction may retry.

Let `E_ACCOUNT_KIT_INVALID_SESSION` reach the application's sign-in recovery handler. Admission
propagates callback failures and uses `E_ADMISSION_FORBIDDEN` for its own policy refusals or a
callback that returns `null` or a different user ID. Trusted server-side callers can pass
`{ actorId, credential: 'trusted' }` when they guarantee the credential stays valid throughout
the operation. Admission still acquires its account locks and runs the authorization policy.

### Write application rows with an approval

Pass `onApprovedTransaction` to `approve` when the application must save something together with the
approval, such as a membership in the chosen company. Admission awaits it after `authorize.decide`
allowed the decision and the approval was written, and before the commit. The callback receives
`{ actor, subject, record, trx, scope }`: both accounts, the approved record, the decision's
transaction and the `scope` passed to `approve` (omitted when the caller passed none).

```ts
await admission.approve({
  ...actor,
  userId,
  scope: companyId,
  onApprovedTransaction: async ({ actor, subject, trx }) => {
    await memberships.grant({ scopeId: companyId, userId: subject.id, role: 'member', trx })
    await audit.record({ actorId: actor.id, companyId, userId: subject.id }, trx)
  },
})
```

- Throwing rolls back the approval and everything written through `trx`. Unless SQLite retries it as a
  busy transaction, `approve` rejects, `onEvent` is not called, and the same approval can be sent
  again.
- Admission owns `trx`: do not commit it or roll it back. Use no other connection and no remote side
  effects, because SQLite can retry a busy transaction and run the callback again. Send
  notifications from `onEvent`, which runs after the commit.
- Do not wait for another approval or any other operation with its own transaction. Its failure
  would reach the caller as this approval's.
- Let database errors escape. Outside a savepoint, PostgreSQL cannot commit after a failed
  statement, so `approve` rejects even when the callback caught the error.
- An approved account can still miss a domain or invitation requirement. When a membership depends
  on admission, check `await admission.isAdmitted(subject.id, trx)` first.

Only `approve` accepts the callback. `reject`, `revoke` and the trusted shell commands do not run
it. When an account accepts an invitation, use the `next` callback of
[`withInvitationEvidence`](rules-and-routes.md#record-evidence-and-clean-up-on-deletion) instead. It
runs on every acceptance, including one that approves nobody.

#### Lock order

On PostgreSQL, transactions that lock the same rows in different orders can deadlock. Admission
holds the actor's and the subject's account rows when the callback runs. It locked them in ascending
order of the string form of the IDs it was given, so pass IDs as they are stored (a UUID in
lowercase).

- In the callback, lock no other account. Lock scope rows after that, in ascending order.
- Do not lock scope rows in `current` or `authorize.decide`, which run before the approval is
  written.
- To remove application rows when an account is deleted, pass that callback to
  `withAdmissionCleanup(next)`, so deletion also reaches admission rows before scope rows.

`memberships.grant` from `@kevinjohn/adonisjs-access-control` follows this order: it locks the
subject, which Admission already holds, and then the scope. Its
[transaction rules](https://github.com/Kevinjohn/oss-adonisjs-access-control/blob/main/docs/guide/memberships.md#transactions-and-locks)
ask for no account lock before a call that names another account. The actor's lock is safe here
because Admission took both in the package's own order and `grant` takes no further account lock.

Accepting invitations follows it too: Account Kit locks the inviters it finds before any scope.
Someone who first invites the address while the acceptance runs may not be among them, so that
acceptance and an approval can still deadlock. PostgreSQL then aborts one of them with nothing
saved: send it again.

### Transitions

Revoking approval affects later admission checks and preserves the account's existing credentials.

| Action  | Allowed starting state       | Result   |
| ------- | ---------------------------- | -------- |
| Approve | Pending, rejected or revoked | Approved |
| Reject  | Pending                      | Rejected |
| Revoke  | Approved                     | Revoked  |

Pending means no decision has been recorded. An invalid transition raises
`E_ADMISSION_INVALID_TRANSITION`. Neither approving an account nor operator bootstrap satisfies any other
configured requirement by itself.

## Trusted shell

| Ace command                                          | Effect                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `admission:approve <email>`                          | Approve an existing account.                                                                |
| `admission:revoke <email>`                           | Revoke an existing approval.                                                                |
| `admission:grant-invitation <email> [--role <role>]` | Record invitation evidence for an account without it. The optional role is historical data. |
| `admission:bootstrap <email> [--role <role>]`        | Issue an invitation link and its waiting approval together. The role defaults to `owner`.   |
| `admission:bootstrap <email> --cancel`               | Requires enabled approval. Removes the waiting approval and leaves the invitation usable.   |

Run these commands from a trusted shell. They use the operator service and do not use the
application's approval-authorisation callbacks. Approve, revoke and bootstrap require approval to
be enabled. Bootstrap also uses Account Kit's invitation capability. The grant command requires
`invitation` to be configured (`{ required: true }` or `{ required: false }` for optional evidence);
when `invitation` is omitted, it exits non-zero with `E_ADMISSION_INVITATION_DISABLED` and points
operators to `config/admission.ts`, or to `admission:approve` when approval is enabled. Without
approval, approve, revoke and bootstrap exit non-zero with a line stating that approval is
disabled in `config/admission.ts`. A conflict prints the conflict's own message. Any other
failure prints only its code and error name: the underlying message can hold a secret such as a
link.

Bootstrap prints a secret invitation link. Share it through a trusted channel. Its JSON result
reports `approvalState: 'waiting'` (`approval: 'approved'` is the decision it waits to record), and
stderr repeats that the approval attaches when the account accepts this invitation through
`withInvitationEvidence()`; otherwise run `admission:approve <email>`. A later bootstrap replaces
the pending pair. With the [invitation acceptance hook](rules-and-routes.md#record-evidence-and-clean-up-on-deletion)
installed, the matching invitation can attach its waiting approval on acceptance. The stored
decision retains the operator provenance and the time it was issued. If the account already
has an admission row without a decision, the approval moves onto it; a recorded decision is
kept. A waiting approval is stale when its matching invitation is missing or expired at least
one minute ago. Bootstrap sweeps stale waiting approvals before replacing the pending pair.
Operator approve and revoke sweep them after writing the decision, in the same transaction.
The acceptance hook sweeps after recording evidence and checking inviter approval when applicable.
When the hook converts the matching waiting approval directly into a new account admission row,
it skips the sweep of other waiting approvals. After an acceptance without the hook, run
`admission:approve` for the account.
Cancelling bootstrap leaves the invitation usable on its ordinary terms.

Explicit user and operator decision methods deliver admission notifications after commit.
Bootstrap issuance and acceptance use the waiting row and the resulting account record for
the approval audit. Account Kit supplies the invitation lifecycle notifications.

After a committed failure, inspect the stored record before retrying. See
[error and recovery semantics](../reference/admission.md#handle-failures).
