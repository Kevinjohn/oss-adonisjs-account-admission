# Public API overview

The package root is `@kevinjohn/adonisjs-account-admission`. The subpaths below are relative to
that name.

| Import                  | Public API                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Package root            | [Main entry point](../../index.ts) for configuration, the service class, middleware creation, hooks, errors and types. |
| `/types`                | [Types](../../src/types.ts) for configuration, admission decisions, approval operations and test fakes.                |
| `/errors`               | [Errors](../../src/errors.ts) raised by admission operations.                                                          |
| `/admission_provider`   | [Provider](../../providers/admission_provider.ts) that registers the admission service.                                |
| `/services/main`        | [Configured admission service](../../services/main.ts).                                                                |
| `/middleware/admission` | [Admission middleware](../../src/middleware.ts) for named middleware registration.                                     |
| `/testing`              | [Scoped test fakes](../../src/testing/main.ts).                                                                        |
| `/define_commands`      | [Command registration](../../src/define_commands.ts).                                                                  |
| `/commands`             | [Ace loader types](../../src/types_commands.ts) and [command list](../../commands/main.ts).                            |

The [configure hook](../../configure.ts) is also exported from the package root. See the
[API, errors and testing guide](admission.md) for examples of application calls and error handling.

## Generate the full API reference

From the repository root with Node.js 24 (24.11.1 or later), run:

```sh
pnpm install --frozen-lockfile
pnpm docs:dev
```

Open **Generated public API** in the sidebar to browse the TypeDoc reference at `/reference/api/`
under the site's base path. To generate the API reference and build the static site together, run
`pnpm docs:build`.
