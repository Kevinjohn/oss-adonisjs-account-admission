# US-ACCOUNT-28 — Install Account Admission

As an application operator, I want to configure the package in my AdonisJS app so that I can enable admission rules.

**Status:** Operator
**Access:** Shell access in an AdonisJS 7 app using Account Kit 0.15.0.
**Entry:** Run `node ace configure @kevinjohn/adonisjs-account-admission`, then `node ace migration:run`.
**Documentation:** [Get started with Account Admission](../docs/guide/getting-started.md)
**Source:** [`configure.ts`](../configure.ts), [`src/migration_setup.ts`](../src/migration_setup.ts), [`stubs/config/admission.stub`](../stubs/config/admission.stub), [`package.json`](../package.json)

## Acceptance criteria

| Configure flag          | Required/default/conditions                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--migration-directory` | Optional when the path is known or can be chosen interactively. Supply the selected Lucid connection’s migration path for unattended use with ambiguous paths. |
| `--env`                 | Optional, repeatable `NAME=value` assignments used to inspect the selected connection. Each name must be unique.                                               |
| `--users-table`         | Optional. Defaults to `users`. Supply a plain SQL identifier for a different table.                                                                            |
| `--user-id-type`        | Optional. Defaults to `integer`. Accepted values are `integer`, `string` and `uuid`.                                                                           |

- Configure plans the migration and inspects the host registry before writing. For ambiguous paths pass `--migration-directory`; interactive choice is available when the configured paths can be checked and no migration exists. Existing config and admission migration are preserved. Config, provider and commands are installed, with named middleware registration limited to conventional compatible kernels. Adjust an unsupported registry shape before retrying. After configure, review the generated rules and run the migration to apply the table.

## User flow

```mermaid
flowchart TD
  A["Install the release and run configure"] --> B["Choose a migration path if needed"]
  B --> C["Review generated rules and run migration"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["configure"] --> B["planAdmissionMigration and inspectRc"]
  B -->|Preflight refuses| C["Log error and set exit code 1 without writes"]
  B -->|Accepted| D["Generate missing stubs and register provider and commands"]
  D --> E["Register named middleware if canRegisterMiddleware permits"]
```

**Code references:** [`configure.ts`](../configure.ts), [`src/migration_setup.ts`](../src/migration_setup.ts), [`stubs/config/admission.stub`](../stubs/config/admission.stub), [`package.json`](../package.json)
