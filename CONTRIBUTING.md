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

You need Node.js 24 and pnpm. The repository pins Node 24 in `.nvmrc`; `better-sqlite3` is compiled
against it and the tests fail under other versions.

```sh
nvm use
pnpm install
pnpm quick:test
```

## Checks

Run the repository scripts, not the bare tools. They carry the flags used by CI.

| Script                    | What it does                                                |
| ------------------------- | ----------------------------------------------------------- |
| `pnpm format:check`       | Checks formatting with Prettier                             |
| `pnpm lint`               | Runs ESLint with the AdonisJS config                        |
| `pnpm typecheck`          | Runs TypeScript without emitting                            |
| `pnpm quick:test`         | Runs the Japa suite against SQLite                          |
| `pnpm test`               | Runs `pnpm quick:test` with coverage thresholds             |
| `pnpm build`              | Compiles to `build/`                                        |
| `pnpm test:built-exports` | Checks the package's built exports                          |
| `pnpm test:consumer`      | Packs the package and checks it in an isolated consumer app |
| `pnpm check:changed`      | Checks this branch's changes; `--static` skips the suite    |

## Pull requests

- Keep changes focused on one problem.
- Add tests that fail before your change and pass after.
- Update `README.md` and `CHANGELOG.md` (under `## Unreleased`) for changes visible to users.

## Code of conduct

Everyone taking part in this project follows the [code of conduct](CODE_OF_CONDUCT.md).
