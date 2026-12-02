# US-ACCOUNT-78 — Exclude Admission commands

As an application integrator, I want to choose which Admission commands Ace registers so that operators see only the commands my application uses.

**Status:** Current
**Access:** Edit access to the host application's `adonisrc.ts`.
**Entry:** Replace the standard Admission command loader in the `commands` array with `defineCommands({ exclude })` from `@kevinjohn/adonisjs-account-admission/define_commands`.
**Documentation:** [Commands and errors](../README.md#commands--errors)
**Source:** [Filtered loader](../src/define_commands.ts), [standard loader](../commands/main.ts), [configure hook](../configure.ts)
**Coverage:** [Command loader tests](../tests/define_commands.spec.ts)

## Acceptance criteria

- `exclude` is an optional array of exact command names. Omitting it, or passing an empty array, retains all four. Choose any combination of `admission:approve`, `admission:bootstrap`, `admission:grant-invitation` and `admission:revoke`. Excluding bootstrap also removes its `--cancel` action.
- Unknown or duplicate names raise `InvalidArgumentsException` when defining the loader. Correct the array before loading the app.
- A filtered loader omits the excluded entries from Ace metadata and returns `null` on lookup. Keep other packages' command entries. To make the exclusions effective, replace the full Admission loader entry and check that no other loader registers those commands. Trusted server code can still call the operator service.
- Recheck the registry after rerunning [package configure](US-ACCOUNT-28-install-admission.md). If the registry only has the filtered Admission loader, configure appends the full one. Remove the added entry to restore the desired Ace registration.

## User flow

```mermaid
flowchart TD
  A["Replace the Admission entry in the command registry"] --> B["Choose command names to exclude"]
  B -->|Unknown or repeated name| C["Correct the exclusion list"]
  C --> B
  B -->|Accepted| D["Use the remaining commands in Ace"]
  D -->|Package configure rerun| E["Check the registry and remove any added full Admission entry"]
  E --> D
```

## Code flow

The setup rerun joins the [installation flow](US-ACCOUNT-28-install-admission.md#code-flow) at `inspectRc`.

```mermaid
flowchart TD
  A["Host adonisrc.ts calls defineCommands"] --> B["Validate exclude against the four names and build the exclusion set"]
  B -->|Unknown or repeated name| C["Throw InvalidArgumentsException"]
  B -->|Accepted| D["Return a lazy loader that imports commands/main"]
  D -->|Ace requests metadata| E["getMetaData filters out excluded command names"]
  D -->|Ace looks up a command| F{"Excluded command name?"}
  F -->|Yes| G["getCommand returns null"]
  F -->|No| H["Delegate getCommand to the standard loader"]
```

**Code references:** [Filtered loader](../src/define_commands.ts), [command names](../src/types_commands.ts), [standard loader](../commands/main.ts), [configure hook](../configure.ts)
