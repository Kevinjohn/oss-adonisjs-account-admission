# Account Admission for AdonisJS

[![checks](https://github.com/Kevinjohn/oss-adonisjs-account-admission/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/Kevinjohn/oss-adonisjs-account-admission/actions/workflows/checks.yml)
[![coverage](https://codecov.io/gh/Kevinjohn/oss-adonisjs-account-admission/branch/main/graph/badge.svg)](https://app.codecov.io/gh/Kevinjohn/oss-adonisjs-account-admission)
[![Node.js 24.11.1+](https://img.shields.io/badge/node-%3E%3D24.11.1-339933)](package.json)
[![AdonisJS 7](https://img.shields.io/badge/AdonisJS-7-5a45ff)](https://adonisjs.com)

> Pre-release (`0.13.0`). Installed from GitHub releases; not published to npm.

Access gating for AdonisJS 7 applications built on
[Account Kit](https://github.com/Kevinjohn/oss-adonisjs-account-kit). Gate signed-in accounts before
they reach application routes using any combination of:

- Allowlisted email domains
- Recorded invitation evidence
- An approval queue

Authentication answers "who is this?"; admission answers "should this account be let into the
app?". Keeping admission separate from login lets users sign up, verify their email and view a
waiting/status page while your product routes remain closed until every required rule passes. Optional invitation evidence can be recorded alongside those rules.

[Searchable documentation](https://kevinjohn.github.io/oss-adonisjs-account-admission/) ·
[Documentation on GitHub](https://github.com/Kevinjohn/oss-adonisjs-account-admission/blob/main/docs/README.md)

## Why use it

- **Composable gates.** Enable domain allowlists, invitation evidence and approval queues
  independently; every enabled rule must pass.
- **Transactional evidence hooks.** `withInvitationEvidence()` and `withAdmissionCleanup()` plug
  into Account Kit's lifecycle transactions so invitation acceptance and account deletion stay in
  sync with `account_admissions`.
- **Route middleware + operator CLI.** Gate routes with `middleware.admission()`, expose a status
  endpoint via `admission.current()`, and manage approvals from Ace commands (`admission:approve`,
  `admission:revoke`, `admission:grant-invitation`, `admission:bootstrap`).
- **Safe defaults.** Generated config denies application-side approval decisions until you wire
  `approval.authorize`. Actors must be admitted and cannot approve themselves.
- **First-class test fakes.** Override individual methods per test with `fakeAdmission(app, ...)`.

Approval routes can [revalidate the request credential in the queue or decision transaction](docs/guide/approval-operations.md#revalidate-a-route-credential)
using Account Kit.

## Install

Requires Node.js 24.11.1+, AdonisJS 7 (`@adonisjs/core ^7.0.0`), Lucid 22 and Account Kit `0.19.0`
([0.13.0 release notes](https://github.com/Kevinjohn/oss-adonisjs-account-admission/releases/tag/v0.13.0)):

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.19.0/kevinjohn-adonisjs-account-kit-0.19.0.tgz
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-admission/releases/download/v0.13.0/kevinjohn-adonisjs-account-admission-0.13.0.tgz
node ace configure @kevinjohn/adonisjs-account-admission
node ace migration:run
```

Configure writes the config and migration and registers the provider and Ace commands. It adds the
named middleware when the application has a compatible standard kernel. See
[Getting started](docs/guide/getting-started.md) for configure flags and manual middleware registration.

## Quick example

Configure the rules in `config/admission.ts`:

```ts
import { defineConfig } from '@kevinjohn/adonisjs-account-admission'
import { createManagedGuard } from '@kevinjohn/adonisjs-account-kit/http'

export default defineConfig({
  domains: { allowed: ['example.com'] },
  invitation: { required: true },
  guard: () =>
    createManagedGuard({
      name: 'web',
      strategy: 'session',
      loadUser: async () => (await import('#models/user')).default,
    }),
})
```

Wire the Account Kit hooks in `config/account_kit.ts` when using invitation evidence:

```ts
import { defineConfig } from '@kevinjohn/adonisjs-account-kit'
import { withAdmissionCleanup, withInvitationEvidence } from '@kevinjohn/adonisjs-account-admission'

export default defineConfig({
  // ...existing Account Kit settings
  onInvitationAccepted: withInvitationEvidence(),
  onAccountDeletingTransaction: withAdmissionCleanup(),
})
```

Gate routes with `middleware.admission()` (or `middleware.admission({ active: false })` to skip the
active-account check while keeping required admission rules). On an authenticated route outside
the gate, `admission.current(input)` from
`@kevinjohn/adonisjs-account-admission/services/main` returns the decision even when a rule is unmet.
`admission.withAdmitted(input, run)` [writes in the gate's transaction](docs/guide/rules-and-routes.md#write-in-the-gates-transaction),
and `admission.evaluateUsers(userIds)` [reads many accounts at once](docs/guide/rules-and-routes.md#show-admission-in-a-member-list).

Approval routes pass `credential: 'live'` and a verifier as `current` when listing or deciding.
Trusted server callers who guarantee the credential throughout the operation pass
`credential: 'trusted'`.
Decision policies receive the requested user ID after actor eligibility and direct self-decision
checks. Admission then loads the subject and rejects canonical self-decisions before writing.
See the [approval route examples and policy migration](docs/guide/approval-operations.md#application-routes).

## Commands & errors

To omit an Admission command, replace the `@kevinjohn/adonisjs-account-admission/commands`
entry in the `commands` array of `adonisrc.ts` with `defineCommands({ exclude })`. Keep your other
command entries in the array. Unknown and repeated names in `exclude` raise a configuration error.

```ts
import { defineCommands } from '@kevinjohn/adonisjs-account-admission/define_commands'
import { defineConfig } from '@adonisjs/core/app'

export default defineConfig({
  commands: [defineCommands({ exclude: ['admission:revoke'] })],
})
```

- **Ace commands**: `admission:approve <email>`, `admission:revoke <email>`,
  `admission:grant-invitation <email> [--role <role>]`, `admission:bootstrap <email> [--role <role>]`
  (role defaults to `owner`). Bootstrap and `--cancel` require approval to be enabled.
  `--cancel` removes the waiting approval and leaves the invitation usable.
  `admission:grant-invitation` requires `invitation` in `config/admission.ts` (`{ required: true }`
  to gate admission on evidence, or `{ required: false }` to record optional evidence alongside
  another required rule). When `invitation` is omitted, the command exits non-zero with
  `E_ADMISSION_INVITATION_DISABLED` and directs operators to `config/admission.ts`, or to
  `admission:approve` when approval is enabled.
- **Exceptions**: `E_ADMISSION_REQUIRED` (403, unmet rules), `E_ADMISSION_FORBIDDEN` (403, denied
  decision/list), `E_ADMISSION_USER_NOT_FOUND` (404, missing subject), `E_ADMISSION_UNKNOWN_ACTOR`
  (422, missing actor), `E_ADMISSION_INVALID_INPUT` (422, invalid decision input such as `scope`),
  `E_ADMISSION_INVALID_LIST_QUERY` (422, invalid status, limit, cursor or scope),
  `E_ADMISSION_INVALID_TRANSITION` (409, invalid state transition),
  `E_ADMISSION_INVITATION_ALREADY_RECORDED` (409, evidence already recorded),
  `E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED` (409, bootstrap approval replaced or cancelled), all
  three `instanceof E_ADMISSION_CONFLICT`, `E_ADMISSION_POST_COMMIT` (500, change already
  committed), `E_ADMISSION_INVALID_SESSION` and `E_ADMISSION_UNVERIFIED_EMAIL` (Account Kit's
  session and email errors, same code and status). Uncaught, each
  `E_ADMISSION` exception answers `{ errors: [{ code, message }] }` with `Cache-Control: no-store`, and
  the two Account Kit errors answer through Account Kit. Inspect state before retrying and see the
  [tagged follow-up cause](docs/reference/admission.md#handle-failures).
- **Testing**: `using fake = await fakeAdmission(app, { isAdmitted: async () => false })` from
  `@kevinjohn/adonisjs-account-admission/testing`. Scoped overrides also apply to calls from
  other service methods.

## Companion ecosystem

| Package                                                                                                | Role                                                                              |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| [Account Kit](https://github.com/Kevinjohn/oss-adonisjs-account-kit)                                   | Core account lifecycle (required peer `0.19.0`)                                   |
| **Account Admission**                                                                                  | Domain allowlists, invitation evidence and approval queues (this package)         |
| [Access Control](https://github.com/Kevinjohn/oss-adonisjs-access-control)                             | Team memberships, ranked roles and Bouncer abilities                              |
| [Confirm Action with Password](https://github.com/Kevinjohn/oss-adonisjs-confirm-action-with-password) | Step-up password confirmation for sensitive operations                            |
| [Masquerade](https://github.com/Kevinjohn/oss-adonisjs-masquerade)                                     | Time-bounded support impersonation                                                |
| [Audit Log](https://github.com/Kevinjohn/oss-adonisjs-audit-log)                                       | Transactional security and domain audit logging with zero-coupling suite adapters |
| [Starter Examples](https://github.com/Kevinjohn/oss-adonisjs-starter-examples)                         | Runnable AdonisJS 7 apps combining these packages                                 |

## Where to go next

- [Getting started](docs/guide/getting-started.md)
- [Rules and protected routes](docs/guide/rules-and-routes.md)
- [Approval operations](docs/guide/approval-operations.md)
- [Migrate from Account Kit's bundled admission](docs/guide/migrate-from-account-kit.md)
- [API, errors and testing](docs/reference/admission.md)
- [Decisions](DECISIONS.md) and [user stories](user-stories/README.md)
- **Project files**: [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](.github/CONTRIBUTING.md),
  [SECURITY.md](.github/SECURITY.md).

## Supported AdonisJS versions

Use AdonisJS 7 (`@adonisjs/core ^7.0.0`), Node.js 24.11.1 or later, Lucid 22 and Account Kit `0.19.0`
exactly.

Supported databases (tested in CI):

- SQLite (`better-sqlite3`)
- PostgreSQL 16 (`pg`)

## License

[MIT](LICENSE.md)
