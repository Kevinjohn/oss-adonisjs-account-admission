# Account Admission for AdonisJS

[![checks](https://github.com/Kevinjohn/oss-adonisjs-account-admission/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/Kevinjohn/oss-adonisjs-account-admission/actions/workflows/checks.yml)
[![Node.js 24+](https://img.shields.io/badge/node-%3E%3D24-339933)](package.json)
[![AdonisJS 7](https://img.shields.io/badge/AdonisJS-7-5a45ff)](https://adonisjs.com)

> Pre-release. Installed from GitHub releases; not on npm.

Account Admission evaluates domain rules, invitation evidence and approval for AdonisJS 7 apps
that use Account Kit. The application owns its routes, approval policy and notifications.

## Install and configure

Install the [Account Kit 0.11.0 release](https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/tag/v0.11.0) first, then install the [Account Admission 0.1.0 release](https://github.com/Kevinjohn/oss-adonisjs-account-admission/releases/tag/v0.1.0) and configure it:

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.11.0/kevinjohn-adonisjs-account-kit-0.11.0.tgz
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-admission/releases/download/v0.1.0/kevinjohn-adonisjs-account-admission-0.1.0.tgz
node ace configure @kevinjohn/adonisjs-account-admission
```

After configuring, run the migration:

```sh
node ace migration:run
```

Configure adds `config/admission.ts` and an `account_admissions` migration, and registers the provider
and command loader. In a standard `start/kernel.ts`, it also registers the named `admission`
middleware. Review the generated rules before using the gate. The scaffold denies application-side
approvals until you supply authorisation callbacks.

Configure updates a default-exported `defineConfig` with literal `providers` and `commands`
arrays. If your config uses spreads, put those arrays after the last spread. Use unquoted
registry keys and direct `import()` loaders for provider entries. Configure refuses unsupported
registry shapes before writing any files.

Pass `--migration-directory` when running configure unattended with multiple Lucid paths, or when
the configured path cannot be inferred. In an interactive terminal, configure offers a choice
when it can verify all configured paths and finds no existing admission migration.

The configuration may be an object or an async factory receiving the booted application. Omit a
requirement to disable it. Admission requires every enabled requirement to pass. The `guard`
factory should return the same named guard and strategy that Account Kit uses. For example:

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

Set `invitation: { required: true }` in `config/admission.ts` to require invitation evidence.
Register the hooks in `config/account_kit.ts` to record the evidence and remove admission state
when an account is deleted.

```ts
import { defineConfig } from '@kevinjohn/adonisjs-account-kit'
import { withAdmissionCleanup, withInvitationEvidence } from '@kevinjohn/adonisjs-account-admission'

export default defineConfig({
  // Your existing Account Kit settings.
  onInvitationAccepted: withInvitationEvidence(),
  onAccountDeletingTransaction: withAdmissionCleanup(),
})
```

Both factories accept an optional application callback and run it in the same transaction.

For approval, set `approval: { required: true, authorize: { decide, list } }`. The callbacks
must return `true` to allow an action. The deciding actor must be admitted and cannot decide on
their own account. Operator commands run from the trusted shell without these application callbacks.
The list callback runs with the actor locked and receives the current transaction as
`context.trx`. Use it for database reads and avoid opening nested Account Kit operations.

## Gate application routes

Configure leaves customised kernels and existing aliases in place. If your kernel has no existing
admission entry and configure could not add one, register the middleware in its named collection:

```ts
export const middleware = router.named({
  admission: () => import('@kevinjohn/adonisjs-account-admission/middleware/admission'),
})
```

Use `middleware.admission()` to require a valid credential, a confirmed address and admission.
`middleware.admission({ active: false })` skips the confirmed-address gate. Each configured
admission requirement still applies, including confirmation for an allowlisted domain. Use the
`guard` middleware option or `createAdmissionMiddleware({ guard })` to select an explicit guard.

Import the configured service from `@kevinjohn/adonisjs-account-admission/services/main` or resolve
`admission` from the container. Use `admission.current(input)` on an application-owned status route
that can be reached before admission. `admission.request(input)` records an approval request once.
Reads such as `admission.record(userId, trx)` can use an existing Account Kit transaction.

## Operate the approval queue

- `admission:approve <email>` approves an existing account.
- `admission:revoke <email>` revokes approval without removing credentials.
- `admission:grant-invitation <email> [--role <role>]` records evidence. The role is historical data.
- `admission:bootstrap <email> --role <role>` issues a link and the associated waiting approval in
  one transaction. Keep the link secret. `admission:bootstrap <email> --cancel` removes just the
  waiting approval.

The `onEvent` observer runs after commit. Handle `E_ADMISSION_REQUIRED` (403) to explain unmet
requirements, `E_ADMISSION_FORBIDDEN` (403) for denied decisions or listing,
`E_ADMISSION_CONFLICT` (409) for invalid transitions or a replaced bootstrap, and
`E_ADMISSION_POST_COMMIT` (500) when handling a change that already committed. Inspect the saved
state before retrying a committed action.

## Testing

Replace individual `AccountAdmission` members for one test scope with `fakeAdmission` from
`@kevinjohn/adonisjs-account-admission/testing`. Overrides apply to both the default service
export and container-resolved callers such as `middleware.admission()`, while unoverridden
methods continue to call the configured service. The handle restores automatically when the
`using` block exits or when `restore()` is called:

```ts
import app from '@adonisjs/core/services/app'
import { fakeAdmission } from '@kevinjohn/adonisjs-account-admission/testing'

using fake = await fakeAdmission(app, {
  isAdmitted: async () => false,
})
```

## Move from Account Kit's bundled admission

Keep the existing `account_admissions` table and migration. Replace the old provider with
`@kevinjohn/adonisjs-account-admission/admission_provider`, add the new command loader, and update
imports to the companion package. Move callback registration into the `defineConfig` factory when
it needs application services. Rename `domain` to `domains` and `onAdmissionNotification` to
`onEvent`. Update route registration and error handling to the APIs above.

Admission requires Account Kit 0.11.0. Its development dependency uses the published archive and
its peer declaration pins the same version.

## Supported AdonisJS versions

Account Admission supports AdonisJS 7. Its `@adonisjs/core` peer range is `^7.0.0`.

## License

[MIT](LICENSE.md)
