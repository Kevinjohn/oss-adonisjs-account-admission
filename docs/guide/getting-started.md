# Get started with Account Admission

Account Admission 0.11.0 requires Account Kit 0.18.0 exactly. Use Node.js 24.11.1 or later and an AdonisJS 7
application with Lucid. Configure Account Kit first. Install `@adonisjs/assembler` at a compatible
`^8.0.0` version if it is absent. Admission's configure hook uses Assembler to edit the application.

```sh
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.18.0/kevinjohn-adonisjs-account-kit-0.18.0.tgz
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-admission/releases/download/v0.11.0/kevinjohn-adonisjs-account-admission-0.11.0.tgz
node ace configure @kevinjohn/adonisjs-account-admission
```

If the application already uses Account Kit's bundled admission, follow the
[migration guide](migrate-from-account-kit.md) before changing registrations or migrations.

## Select the migration destination

| Configure flag          | Default and accepted values                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| `--migration-directory` | Use the selected Lucid connection's migration path. Supply it explicitly when ambiguous or unverifiable. |
| `--users-table`         | `users`. A custom name must be a plain SQL identifier.                                                   |
| `--user-id-type`        | `integer`. Other supported choices are `uuid` and `string`.                                              |

An interactive terminal can choose among multiple paths when configure can verify them and finds
no existing admission migration to reuse. Pass `--migration-directory` in an unattended run with
multiple candidate paths. Keep a single admission migration and use the same table and ID type
as the users adapter.

When an admission migration already exists, configure keeps it and warns that `--users-table` and
`--user-id-type` were ignored. Delete a generated migration that was never applied and run
configure again to regenerate it. Change an applied table with a new forward migration.

## Review the generated files

Configure preserves existing configuration and the existing admission migration. It writes missing
stubs and registers the provider and Ace loader in `adonisrc.ts`. The registry must be based on a
default-exported `defineConfig` object with literal `providers` and `commands` arrays. If it uses
spreads, put these arrays after the last spread. Use unquoted keys and literal imports in provider
loaders. A failed registry or migration preflight exits before writing.

A conventional `start/kernel.ts` can receive the named `admission` middleware automatically.
For a customised kernel, check the registry. Add the entry to the host's named middleware
collection if it is absent:

```ts
export const middleware = router.named({
  // Existing entries.
  admission: () => import('@kevinjohn/adonisjs-account-admission/middleware/admission'),
})
```

Review `config/admission.ts` and apply the migration:

```sh
node ace migration:run
```

The generated approval callbacks deny application decisions and listing until you supply policy.
The guard example in the scaffold is commented out. Before mounting admission middleware,
[configure rules and the guard](rules-and-routes.md). Use the [operator guide](approval-operations.md)
for initial approval or recovery.
