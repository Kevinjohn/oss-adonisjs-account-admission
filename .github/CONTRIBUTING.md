# Contributing

## Before you start

- For a bug, open an issue with a reproduction first, unless the fix is a one-line change.
- For a new feature or a behaviour change, open an issue to agree on the shape before writing code.
  Account Admission keeps a small public surface on purpose.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md). Do not open a
  public issue.

## Project principles

Every change follows these.

- **Built for everyone who uses AdonisJS.** Follow the open-source AdonisJS packages and starter
  kits for names, shapes and behaviour. Match AdonisJS Plus only where that costs nothing; Plus
  compatibility is not a goal and never outweighs consistency for open-source users.
- **The application owns its language.** Do what the official AdonisJS packages do: look up
  user-facing text through `@adonisjs/i18n` when the application uses it, with English as the
  fallback. No locale detection, no package language setting, and no translations or loader
  shipped in the package.

## Local setup

You need Node.js 24 (24.11.1 or later) and pnpm. The repository pins Node 24 in `.nvmrc`; `better-sqlite3` is compiled
against it and the tests fail under other versions.

```sh
nvm use
pnpm install
pnpm quick:test
```

## Checks

Run the repository scripts, not the bare tools. They carry the flags used by CI.

| Script                    | What it does                                                  |
| ------------------------- | ------------------------------------------------------------- |
| `pnpm format:check`       | Checks formatting with Prettier                               |
| `pnpm lint`               | Runs ESLint with the AdonisJS config                          |
| `pnpm typecheck`          | Runs TypeScript without emitting                              |
| `pnpm quick:test`         | Runs the Japa suite against SQLite                            |
| `pnpm test`               | Runs `pnpm quick:test` with coverage thresholds               |
| `pnpm build`              | Compiles to `build/`                                          |
| `pnpm test:built-exports` | Checks the package's built exports                            |
| `pnpm test:consumer`      | Packs the package and migrates it in isolated consumer apps   |
| `pnpm check`              | Runs formatting, lint, typecheck and the covered SQLite suite |
| `pnpm test:pg`            | Runs the full suite against PostgreSQL 16                     |
| `pnpm check:changed`      | Checks this branch's changes; `--static` skips the suite      |

`pnpm test:consumer` installs the packed package against the peer floors and the latest peers, on
SQLite and PostgreSQL 16. Narrow it with `--profile=floor|latest|all` and
`--database=sqlite|pg|all` (both default to `all`). PostgreSQL needs a running server: set
`CONSUMER_PG_EXTERNAL=1` with `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_DATABASE`.
Each run uses its own schema and drops it afterwards. Without PostgreSQL, pass `--database=sqlite`.
`pnpm test:pg` uses the PostgreSQL connection settings in the test helper (defaults to
`127.0.0.1:55432`, user `account_kit`, database `package_test`) and runs the full suite.

## Documentation

After installing dependencies with `pnpm install --frozen-lockfile`, use these scripts from the
repository root.

| Script              | What it does                                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pnpm docs:check`   | Checks local links, heading anchors and marked source examples in authored Markdown. Runs in a fresh source checkout. |
| `pnpm docs:api`     | Generates the public API Markdown from TypeScript with TypeDoc.                                                       |
| `pnpm docs:dev`     | Generates the API Markdown and starts the Astro development server.                                                   |
| `pnpm docs:build`   | Generates the API Markdown and builds the Astro Starlight site.                                                       |
| `pnpm docs:preview` | Serves the built site locally with search enabled.                                                                    |

Generated API Markdown and site output are ignored by Git. `pnpm check:changed` selects
`pnpm docs:check` and `pnpm docs:build` for changes to Markdown, docs tooling and configuration,
or inputs to the generated API. Under `--static`, the source check still runs and the site build is
reported as skipped.

## Pull requests

- Keep changes focused on one problem.
- Add tests that fail before your change and pass after.
- Update `README.md` and `CHANGELOG.md` (under `## Unreleased`) for changes visible to users.
