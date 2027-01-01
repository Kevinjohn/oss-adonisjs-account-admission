# Configure rules and protect routes

Account Kit authenticates a request. Account Admission decides whether the authenticated account
meets the application's entrance requirements. The application owns routes, approval policy and
how to explain a refusal.

## Choose requirements

Export `defineConfig(rules)` from `config/admission.ts`. The Admission provider validates the
rules at application boot. An async factory receives the application and can resolve registered
services for policy callbacks. Configure at least one required rule. Admission requires all required
rules to pass.

| Setting                                                     | What it checks                                                                                                                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domains: { allowed, includeSubdomains? }`                  | A confirmed address on an allowed lowercase ASCII domain. Supply a non-empty list. Subdomains are excluded by default.                                                                |
| `invitation: { required: boolean }`                         | Invitation evidence recorded by the acceptance hook or operator grant. `required: true` gates admission; `required: false` records optional evidence alongside another required rule. |
| `approval: { required: true, authorize: { decide, list } }` | A recorded approval. Both policy callbacks must be supplied.                                                                                                                          |

Omit a setting to disable its rule. The acceptance hook can still record invitation evidence when
the invitation setting is omitted. For an approval decision or list request, the actor must already
meet the required admission rules, and the corresponding callback must return exactly `true`.
An actor cannot decide their own approval.

### Optional invitation evidence

Applications that admit invited users in one step (for example with
`withInvitationEvidence({ approve: true })`) while also allowing non-invited accounts through an
approval queue or domain allowlist can configure `invitation: { required: false }` alongside at
least one required rule:

```ts
// config/admission.ts
import { defineConfig } from '@kevinjohn/adonisjs-account-admission'

export default defineConfig({
  invitation: { required: false },
  approval: {
    required: true,
    authorize: {
      decide: async (actor, userId, context) => mayDecide(actor.id, userId, context?.trx),
      list: async (actor, context) => mayList(actor.id, context?.trx),
    },
  },
})
```

```ts
// config/account_kit.ts
import { defineConfig } from '@kevinjohn/adonisjs-account-kit'
import { withAdmissionCleanup, withInvitationEvidence } from '@kevinjohn/adonisjs-account-admission'

export default defineConfig({
  // ...existing Account Kit settings
  onInvitationAccepted: withInvitationEvidence({ approve: true }),
  onAccountDeletingTransaction: withAdmissionCleanup(),
})
```

With `invitation: { required: false }`:

- `admission.current()` returns the decision for the verified credential, including any unmet
  required rule. `admission.require()` enforces the decision and checks active status by default.
  The decision omits `requirements.invitation`.
- `admission.record(userId)` and `admission.list(...)` still report recorded invitation evidence.
- `node ace admission:grant-invitation <email> [--role <role>]` records optional operator evidence.
- If `invitation` is omitted completely, `admission:grant-invitation` exits non-zero with a message
  explaining that the installation does not use invitation evidence and pointing operators to
  `admission:approve`.

## Gate product routes

Supply a guard factory in config or use a route-specific guard. Its name and strategy must match
Account Kit's configuration. For example, if Account Kit uses the native session guard `web`:

```ts
import { defineConfig } from '@kevinjohn/adonisjs-account-admission'
import { createManagedGuard } from '@kevinjohn/adonisjs-account-kit/http'

export default defineConfig({
  domains: { allowed: ['example.com'] },
  guard: () =>
    createManagedGuard({
      name: 'web',
      strategy: 'session',
      loadUser: async () => (await import('#models/user')).default,
    }),
})
```

Attach `middleware.admission()` to protected routes. It reads the credential from the guard,
requires an active account by default, then enforces the required admission rules.
`middleware.admission({ active: false })` skips the separate active-account check. A configured
domain rule still requires a confirmed address.

Mount status and approval-request routes outside the admission gate so applicants can use them
while waiting. Authenticate these routes with the host's raw Account Kit guard. Pass the resulting
credential context to `admission.current(input)` to read status or `admission.request(input)` to
record an approval request. Use credential context from the guard. The service's `request` also
requires approval to be configured and the account to be active. See the
[service reference](../reference/admission.md).

### Write in the gate's transaction

`admission.require(input)` closes its transaction before your handler runs, so admission could be
revoked before your write. When the write must depend on admission, run it in the gate's transaction:

```ts
await admission.withAdmitted(input, async ({ account, trx }) => {
  await trx.table('reports').insert({ author_id: account.id, title })
})
```

The callback runs only for an active, admitted account and keeps that account locked. Pass
`{ active: false }` as the third argument to skip the active-account check, as in `require`. Use only
its `trx` and no remote side effects, because SQLite can retry a busy transaction. Throwing rolls
back. A failing `trx.after('commit')` hook throws Account Kit's `E_ACCOUNT_KIT_POST_COMMIT` after your
write was stored, so do not retry that error.

### Show admission in a member list

`admission.evaluateUsers(userIds, trx?)` returns the record and decision of many accounts with one
admission query per 1000 users, instead of one `record` and one `isAdmitted` call per row:

```ts
const evaluations = await admission.evaluateUsers(members.map((member) => member.userId))
const rows = members.map((member) => ({
  userId: member.userId,
  role: member.role,
  admitted: evaluations.get(member.userId)?.decision.admitted ?? false,
}))
```

It does not authenticate a request. Check that the viewer may see these accounts first.

## Record evidence and clean up on deletion

In Account Kit's configuration, use `onInvitationAccepted: withInvitationEvidence()` to record
invitation evidence on the acceptance transaction. Enable and configure Account Kit invitations if
the host uses that flow. Use `onAccountDeletingTransaction: withAdmissionCleanup()` to remove the
account's admission record and clear any references to it as an approver when the host uses
Account Kit's account deletion operation.

To admit invited people without a second approval, use `withInvitationEvidence({ approve: true })`
or `withInvitationEvidence(next, { approve: true })`. Install the Admission provider so the hook
can resolve the configured service. When approval is enabled and the account has no decision, the
hook locks the inviter's account and checks every required admission rule. The account
is approved if `approval.authorize.decide` also allows it (receiving `invitation.scope` in
`context.scope`; approval remains account-wide, and when several invitations for the same address
are accepted in scope order, the first allowed inviter records the approval). Existing decisions stay in place.
An invitation from an operator or a deleted inviter leaves the account waiting unless the
invitation carries a waiting bootstrap approval.

The inviter's ID, actor kind and decision time are recorded in the acceptance transaction.
Account Kit supplies the post-commit invitation notification. Use the admission record to inspect
the approval. Account Kit locks the inviters it finds before it consumes the invitations. On
PostgreSQL, acceptance can still deadlock with someone who first invites the address while it runs.
Retry acceptance if the database aborts it.

Both helpers come from `@kevinjohn/adonisjs-account-admission` and accept an optional existing
callback. The helper does its work before that callback, using the same `trx`. Compose the
callbacks so an existing hook still runs. Keep those callbacks database-only and safe to retry.
Deletion through a separate model or service has to arrange its own cleanup.
