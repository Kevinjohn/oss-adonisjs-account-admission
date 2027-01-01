# Account Admission API, errors and testing

All import paths below are relative to `@kevinjohn/adonisjs-account-admission`.

| Import                             | Public surface                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- |
| Package root                       | `defineConfig`, `AccountAdmission`, `createAdmissionMiddleware`, lifecycle hooks and `errors`.     |
| `/services/main`                   | Default import of the configured service. The provider also binds the class and `admission` alias. |
| `/middleware/admission`            | Default middleware class for named or application-owned route registration.                        |
| `/admission_provider`, `/commands` | Provider and Ace loader registrations.                                                             |
| `/errors`, `/types`                | Named exceptions and public types.                                                                 |
| `/testing`                         | `fakeAdmission` and the disposable handle and override types.                                      |

## Use the configured service

| Methods                                                                               | Contract                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current(input)`, `require(input, options?)`                                          | Check the current credential through Account Kit. On success both return the account and admission decision. `require` also enforces active status by default and the required admission rules. |
| `eligibleDomain(email)`                                                               | Check domain membership for a proposed address. If the domain rule is omitted, return true. This helper does not establish confirmation or admission.                                           |
| `withAdmitted(input, run, options?)`                                                  | Apply the `require` gate, then call `run({ account, decision, signInId, trx, ... })` in the same transaction. Use it when your own write must commit only for an admitted account.              |
| `evaluateUsers(userIds, trx?)`                                                        | Trusted server-side batch read. A `Map`, keyed by the IDs as passed, of each known user's `record` (or null) and `decision`.                                                                    |
| `record(userId, trx?)`, `isAdmitted(userId, trx?)`                                    | Trusted server-side reads. A missing user gives null or false, respectively. `record` also returns null when no admission row exists.                                                           |
| `decide(user, trx)`                                                                   | Evaluate the rules for an account the caller has already locked in the supplied transaction.                                                                                                    |
| `request(input)`, `list(options)`, `approve(input)`, `reject(input)`, `revoke(input)` | [Approval operations](../guide/approval-operations.md).                                                                                                                                         |
| `operator.*`                                                                          | [Trusted shell operations](../guide/approval-operations.md#trusted-shell).                                                                                                                      |

Use the caller's transaction for reads when they must see uncommitted changes. Without `trx`,
`record`, `isAdmitted` and `evaluateUsers` read the admission rows from the primary (the users adapter decides
where the account is read); on SQLite, inside an Account Kit or Admission
transaction, they throw instead of waiting: pass that transaction's `trx`. The lookup helpers
do not authenticate a request. Application decision and list callbacks receive `context.trx` and
must return exactly `true` to permit the action. Admission locks the supplied account IDs and checks actor eligibility and direct self-decisions
before calling the decision policy with the original requested ID. It then loads the subject and
rejects canonical self-decisions before writing.
It reports a missing subject only to an authorized actor. Pass `credential: 'live'` and `current`
to revalidate the actor's credential in the operation's transaction. Use that transaction for
reads from each callback.

```ts
const currentInput = await auth.use('web').current()
await admission.approve({
  actorId: currentInput.userId,
  userId,
  credential: 'live',
  current: async ({ trx }) => {
    const account = await kit.authentication.currentInTransaction(currentInput, trx)
    return account.id
  },
})
```

See the [route credential guide](../guide/approval-operations.md#revalidate-a-route-credential)
for a queue listing example and configured service imports.

## Handle failures

Match package exceptions using `errors` from the root or named imports from `/errors`.

Each `E_ADMISSION` exception answers with its status, `Cache-Control: no-store` and
`{ errors: [{ code, message }] }`. The entry also carries `decision` for `E_ADMISSION_REQUIRED` and
`committed: true` for `E_ADMISSION_POST_COMMIT`; its `cause` is never sent. When `ctx.i18n` exists, the
message is translated under `errors.<code>`. `E_ADMISSION_INVALID_SESSION` and
`E_ADMISSION_UNVERIFIED_EMAIL` answer through Account Kit. The two `_DISABLED` exceptions are setup
faults and go to your HTTP exception handler. Catch any of these there to render a page or to
withhold the decision.

| Exception                                 | Status | Meaning and recovery                                                                                                                                     |
| ----------------------------------------- | -----: | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_ADMISSION_REQUIRED`                    |    403 | An admission rule failed. The exception carries the decision for the current account.                                                                    |
| `E_ADMISSION_FORBIDDEN`                   |    403 | The application actor could not list or decide.                                                                                                          |
| `E_ADMISSION_USER_NOT_FOUND`              |    404 | The requested subject account does not exist.                                                                                                            |
| `E_ADMISSION_UNKNOWN_ACTOR`               |    422 | The deciding or listing actor does not exist.                                                                                                            |
| `E_ADMISSION_INVALID_INPUT`               |    422 | A decision input (such as `scope`) is invalid.                                                                                                           |
| `E_ADMISSION_INVALID_LIST_QUERY`          |    422 | A listing status filter, page limit, cursor or scope is invalid.                                                                                         |
| `E_ADMISSION_INVITATION_DISABLED`         |    500 | The operator attempted to record invitation evidence when it is disabled. See [trusted shell operations](../guide/approval-operations.md#trusted-shell). |
| `E_ADMISSION_APPROVAL_DISABLED`           |    500 | An approval operation ran when approval is disabled. Its `code` is `E_INVALID_ARGUMENTS_EXCEPTION`.                                                      |
| `E_ADMISSION_INVALID_TRANSITION`          |    409 | The decision is not allowed from the current approval status. Read the record before deciding again.                                                     |
| `E_ADMISSION_INVITATION_ALREADY_RECORDED` |    409 | The account already has invitation evidence.                                                                                                             |
| `E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED`  |    409 | The bootstrap approval was replaced or cancelled after its invitation was issued. Run bootstrap again. A committed follow-up fault is its `cause`.       |
| `E_ADMISSION_POST_COMMIT`                 |    500 | The record changed before an observer or other follow-up failed. Inspect stored state before retrying.                                                   |
| `E_ADMISSION_INVALID_SESSION`             |    401 | The signed-in account no longer exists. Subclass of Kit's `E_ACCOUNT_KIT_INVALID_SESSION`; its `code` stays `E_ACCOUNT_KIT_INVALID_SESSION`.             |
| `E_ADMISSION_UNVERIFIED_EMAIL`            |    403 | The account is not active (claimed). Subclass of Kit's `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`; its `code` stays `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`.              |

Admission propagates callback failures, including Kit's `E_ACCOUNT_KIT_INVALID_SESSION` when a
credential needs fresh sign-in. Account Kit can also refuse an inactive account on routes that
require one. An error thrown by `approve`'s
[`onApprovedTransaction`](../guide/approval-operations.md#write-application-rows-with-an-approval)
rolls back the approval. `onEvent` receives an operation ID and record identifiers after commit. Use it for follow-up work such as
notifications. An observer failure leaves the committed write in place. Each committed operation
makes at most one `onEvent` call, and calls from separate operations can finish in any order.
Decision notifications carry the stored `actorId` and the record's `decidedAt`: order decisions
for one user by `decidedAt`, or re-read the record.

`E_ADMISSION_POST_COMMIT.cause` is a tagged object. Its `kind` is `transaction`, `observer`,
or `transaction_and_observer`. The corresponding `transaction` and `observer` fields retain
the underlying failure values. When `onEvent` threw, `notification` holds the payload it did not
deliver. Retrying the operation does not notify again, so redeliver `cause.notification` from the
handler that catches `E_ADMISSION_POST_COMMIT`. A process crash between commit and the callback
still loses the notification; the stored record is authoritative. A `bootstrap_approval_changed` conflict carries the safe
Account Kit operator fault in `cause` if a follow-up also failed after issuing the invitation.

## Replace a service member during a test

```ts
import app from '@adonisjs/core/services/app'
import { fakeAdmission } from '@kevinjohn/adonisjs-account-admission/testing'

using fake = await fakeAdmission(app, {
  isAdmitted: async () => false,
})
```

Register the Admission provider first. The default service import, class binding and alias
share the active overrides. Calls between service methods also use overrides, so overriding
`current` affects `require`. Other members read `kit` and `decide` through the service:
overriding `decide` affects `current`, `require`, `withAdmitted`, `isAdmitted` with a `trx`, and the actor
checks of `approve`, `reject`, `revoke`, `list` and invitation approval; `evaluateUsers` always evaluates the configured rules. Overriding `kit`
affects every member that loads an account. Configuration and the database cannot be
overridden. A getter on the overrides object is read once, at install. An `undefined`
override uses the configured service member.
Read members within the scope. Only one fake can be active in an application. A `using` binding
restores the real members at scope exit, or call `fake.restore()` to restore them earlier.
