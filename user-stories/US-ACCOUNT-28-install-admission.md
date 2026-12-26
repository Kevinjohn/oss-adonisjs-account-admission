# US-ACCOUNT-28 — Install Account Admission

As an application operator, I want to configure the package in my AdonisJS app so that I can enable admission rules.

**Status:** Operator
**Access:** Shell access in a Node.js 24.11.1+, AdonisJS 7 app with Lucid, Account Kit 0.18.0 and Assembler.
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

- Configure plans the migration and inspects the host registry before writing. For ambiguous paths pass `--migration-directory`. Interactive choice is available when the configured paths can be checked and no migration exists. Existing config and admission migration are preserved; with an existing migration, a passed `--users-table` or `--user-id-type` is ignored with a warning that names the file. Config, provider and commands are installed, with named middleware registration limited to conventional compatible kernels. Adjust an unsupported registry shape before retrying. After configure, review the generated rules and run the migration to apply the table.
- On a rerun, configure preserves a literal full-loader registration and a `defineCommands` call using a named, aliased or namespace import from `@kevinjohn/adonisjs-account-admission/define_commands`, so your [command exclusions](US-ACCOUNT-78-exclude-admission-commands.md) stay in effect. It appends the full loader only when it finds neither.

**Coverage:** [Configure migration, registry and reruns](../tests/configure.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Install the release and run configure"] --> B["Choose a migration path if needed"]
  B --> C["Review the configuration and run the migration"]
  B -->|Preflight refused| X["Correct the migration path or registry input before rerunning"]
```

## Code flow

```mermaid
flowchart TD
  A["configure"] --> B["planAdmissionMigration and inspectRc"]
  B -->|Preflight refuses| C["Log error and set exit code 1 without writes"]
  B -->|Accepted| D["Write missing stubs and register the provider"]
  D --> E{"Full command import or imported defineCommands call found by inspectRc?"}
  E -->|No| F["Append the full command loader"]
  E -->|Yes| G["Keep the existing command loader"]
  F --> H["Register named middleware if canRegisterMiddleware permits"]
  G --> H
  H --> I["Log next steps for reviewing rules and running migration:run"]
```

**Code references:** [`configure.ts`](../configure.ts), [`src/migration_setup.ts`](../src/migration_setup.ts), [`stubs/config/admission.stub`](../stubs/config/admission.stub), [`package.json`](../package.json)
