# Extraction Specification: `@kevinjohn/adonisjs-account-admission`

**Target executor:** Codex (`gpt-6.2-sol`, high effort)  
**Verifier:** Independent verification pass after both repos are complete  
**Repositories:**

1. `oss-adonisjs-account-kit` (`@kevinjohn/adonisjs-account-kit`)
2. `oss-adonisjs-account-admission` (`@kevinjohn/adonisjs-account-admission`) — already scaffolded at commit `0df66a4`

**Design philosophy:** Keep the security, locking, and transactional rigor of the existing admission implementation, but design the new package's public API and ergonomics from first principles for AdonisJS 7 — no legacy callback-registry ceremony, no wrapper-file middleware boilerplate, and no error-class sprawl.

---

## 0. Prerequisites & Branch Discipline

1. **Wait for the rollback release on `oss-adonisjs-account-kit`:** Start Phase 1 from a fresh branch (e.g. `feat/extract-account-admission`) off `origin/main` **after** PR #1073 (`chore/conventions-follow-up`) and the pre-extraction `0.x.0` rollback release have landed.
2. **Work on a branch in `oss-adonisjs-account-admission`:** Start Phase 2 from a fresh branch (e.g. `feat/initial-admission-extraction`) off `origin/main`.
3. **Do NOT push to `main`, tag releases, or publish tarballs.** Leave both repos on their feature branches with clean working trees and passing checks for verification.
4. **Local cross-repo linking during development:**
   - After Phase 1 builds cleanly in `oss-adonisjs-account-kit`, run `pnpm pack --pack-destination tmp/pack` and point `oss-adonisjs-account-admission/package.json` `devDependencies["@kevinjohn/adonisjs-account-kit"]` at that local tarball while developing and testing Phase 2.
   - Note in your handoff summary that `devDependencies["@kevinjohn/adonisjs-account-kit"]` points to the local tarball and should be switched to the published GitHub release URL once the new Account Kit version is cut.

---

## 1. Phase 1: `oss-adonisjs-account-kit`

### 1.1 Expose the Minimal Public Extension Seam

`@kevinjohn/adonisjs-account-admission` must depend **only** on public exports of `@kevinjohn/adonisjs-account-kit` (zero private imports, zero `resolveAccountKitConfig`, zero internal `src/db.ts` imports).

Add only these public surfaces to `@kevinjohn/adonisjs-account-kit`:

1. **`@kevinjohn/adonisjs-account-kit/transaction` (`src/transaction/main.ts`):**
   - Already exports: `TransactionManager` (`run`, `lockRow`), `readTimestamp`, `sqlTimestamp`, `DialectSource`.
   - Export `readIsoTimestamp` (from `src/timestamps.ts`) alongside `readTimestamp` and `sqlTimestamp` so companion packages get identical SQLite/PostgreSQL timestamp normalization without duplicating dialect code.

2. **User lookup & locking on `AccountKit` (`src/account_kit.ts`):**
   Add a small public `kit.users` namespace:
   - `kit.users.findById(id: UserId, trx?: Trx): Promise<AccountUser | null>`
   - `kit.users.findByEmail(email: string, trx?: Trx): Promise<AccountUser | null>`
   - `kit.users.lock(trx: Trx, userId: UserId): Promise<void>` — delegates to internal `lockUser(trx, deps.config, userId)` so companion packages never hardcode `'users'` or read private config.

3. **In-transaction hook on `kit.operator.invite` (`src/account_kit.ts` + `src/operator.ts`):**
   - Add an optional `onIssuedTransaction?: (invitation: Invitation, trx: Trx) => Promise<void>` to `OperatorInviteInput` (or a second options arg on `kit.operator.invite`).
   - When supplied, run `replaceBootstrapInvitation` + `await onIssuedTransaction(invitation, trx)` inside the same transaction (preserving the exact atomic behavior previously in `issueOperatorInvitation(deps, input, bind)` in `src/operator.ts:77-99`).

4. **Public guard assertion on `kit.authentication` (`src/authentication.ts`):**
   - Expose `kit.authentication.assertGuard(guard: { name: string; strategy: 'session' | 'access_tokens' }): void` publicly so middleware doesn't rely on `@internal` `kit.managedHttp.assertGuard`.

5. **Keep `kit.authentication.withCurrent(input, run)` as-is:**
   - Check carefully during extraction whether `admission.current(input)` / `admission.request(input)` can use `kit.authentication.withCurrent` directly. Note that `withCurrent` also calls `lockSignIn`; verify against `tests/admission_gate.spec.ts` and `tests/admission_request.spec.ts` so no read/request behavior regresses.

### 1.2 Remove Admission from `oss-adonisjs-account-kit`

Clean break (backed by the rollback release):

- Remove `src/admission/`, `src/admission_decision.ts`, `providers/account_admission_provider.ts`, `services/admission.ts`, `commands/admission_install.ts`, `commands/admission/`, `stubs/config/admission.stub`, `stubs/make/migration/create_account_admissions.stub`.
- Remove admission subpath exports and `tsdown` entries from `package.json` (`./admission`, `./admission/provider`, `./services/admission`, `./middleware/admission`).
- Remove admission commands from `commands/main.ts`, `src/define_commands.ts`, `src/types_commands.ts`.
- Remove admission-only errors from `src/errors.ts` (`E_ACCOUNT_KIT_ADMISSION_DECISION`, `E_ACCOUNT_KIT_ADMISSION_REQUIRED`, `E_ACCOUNT_KIT_BOOTSTRAP_APPROVAL_CHANGED`, and any dead references in `src/error_identity.ts` / `src/http/error_response.ts`).
- Remove admission type re-exports from `src/types.ts`.
- Remove admission tests & helpers (`tests/admission_*.spec.ts`, `tests/example_admission_migration.spec.ts`, `tests/helpers/admission*.ts`).
- Update `README.md`, `docs/`, and `user-stories/` so there are no broken links and `pnpm docs:build` / `pnpm check` pass.

### 1.3 Phase 1 Verification Gates (`oss-adonisjs-account-kit`)

- `pnpm typecheck`
- `pnpm lint`
- `pnpm format:check`
- `pnpm test`
- `pnpm build`
- `pnpm test:built-exports`
- If PostgreSQL 16 is available: `pnpm test:pg`

---

## 2. Phase 2: `oss-adonisjs-account-admission` (First-Principles Design)

### 2.1 Configuration: One Path, Zero Callback Registry

**Drop `AdmissionCallbackConfiguration` completely.** AdonisJS `configProvider.create(async (app) => ...)` already runs lazily with the booted `app` instance.

- **Config file:** `config/admission.ts`
- **`defineConfig` accepts either a static config object OR a factory `(app: ApplicationService) => AdmissionConfig | Promise<AdmissionConfig>`:**
  ```ts
  // Simple static config
  export default defineConfig({
    domains: { allowed: ['example.com'] },
    approval: {
      required: true,
      authorize: { decide: ..., list: ... },
    },
  })

  // Or container-aware config when callbacks need app services — no separate provider needed
  export default defineConfig(async (app) => {
    const rules = () => app.container.make(AdmissionRules)
    return {
      approval: {
        required: true,
        authorize: {
          decide: async (...args) => (await rules()).decide(...args),
          list: async (...args) => (await rules()).list(...args),
        },
      },
    }
  })
  ```
- Internally, `defineConfig` always returns `configProvider.create(...)` (imported from `'@adonisjs/core'`), so config is validated and resolved cleanly when the `admission` service is resolved.
- Optional `guard` factory can also be configured once in `config/admission.ts` (see §2.2), so middleware doesn't need a per-app wrapper class.

### 2.2 Middleware: Drop-in AdonisJS Middleware (No Wrapper Boilerplate)

- Export a ready-to-register AdonisJS route middleware at `@kevinjohn/adonisjs-account-admission/middleware/admission` that can be registered directly in `start/kernel.ts`:
  ```ts
  export const middleware = router.named({
    admission: () => import('@kevinjohn/adonisjs-account-admission/middleware/admission'),
  })
  ```
  And used on routes as:
  ```ts
  router.get('/dashboard', ...).use(middleware.admission())
  router.get('/onboarding', ...).use(middleware.admission({ active: false }))
  ```
- It resolves `admission` from the container (`@inject()` or `app.container.make('admission')`), uses the configured guard (or an optional `guard` override in route middleware options), asserts the guard via `kit.authentication.assertGuard(guard)`, and calls `admission.require(input, { active })`.
- Also allow programmatic instantiation (`createAdmissionMiddleware(options)`) for apps that pass a custom guard per route group.

### 2.3 Errors: Compact, Actionable Hierarchy

Instead of 9 bespoke error classes, use **7 domain error classes** (extending a base `E_ADMISSION` exception from `@adonisjs/core/exceptions`) and AdonisJS's built-in `InvalidArgumentsException` / `RuntimeException` for bad config/input:

| Error                                     | HTTP | Purpose                                                                                  |
| ----------------------------------------- | ---- | ---------------------------------------------------------------------------------------- |
| `E_ADMISSION_REQUIRED`                    | 403  | Account is not admitted; carries `.decision: AdmissionDecision`                          |
| `E_ADMISSION_CONFLICT`                    | 409  | Base of the three conflicts below; carries `.reason`                                     |
| `E_ADMISSION_INVALID_TRANSITION`          | 409  | The decision is not allowed from the current approval status                             |
| `E_ADMISSION_INVITATION_ALREADY_RECORDED` | 409  | The account already has invitation evidence                                              |
| `E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED`  | 409  | The bootstrap approval was replaced or cancelled after its invitation was issued         |
| `E_ADMISSION_FORBIDDEN`                   | 403  | Actor not authorized to decide or list admissions                                        |
| `E_ADMISSION_POST_COMMIT`                 | 500  | Admission change committed, but `onEvent` / post-commit hook failed (`committed = true`) |

- Bad configuration, disabled approval/domain rules, invalid email/role/cursor, or missing user throw `InvalidArgumentsException` (or `RuntimeException` for missing runtime prerequisites) with clear messages.

### 2.4 Package Layout, Exports, Binding & Commands

Keep the internal module structure lean and cohesive (avoid splitting into 19 tiny files where 8–10 clear modules are easier to navigate).

- **Container binding & alias:** `'admission'` aliased to `AccountAdmission`.
- **Service singleton export:** `services/main.ts` (`import admission from '@kevinjohn/adonisjs-account-admission/services/main'`).
- **Subpath exports (`package.json`):**
  ```json
  "exports": {
    ".": "./build/index.js",
    "./types": "./build/src/types.js",
    "./errors": "./build/src/errors.js",
    "./admission_provider": "./build/providers/admission_provider.js",
    "./services/main": "./build/services/main.js",
    "./middleware/admission": "./build/src/middleware.js",
    "./commands": {
      "types": "./build/src/types_commands.d.ts",
      "default": "./build/commands/main.js"
    }
  }
  ```
- **Ace commands** (short, clean namespace):
  - `admission:approve`
  - `admission:revoke`
  - `admission:grant-invitation`
  - `admission:bootstrap`
  - **Standard `node ace configure @kevinjohn/adonisjs-account-admission`** (`configure.ts`) replaces `account-kit:admission:install`:
    - Publishes `stubs/config/admission.stub` → `config/admission.ts`
    - Publishes `stubs/make/migration/create_account_admissions.stub` → `database/migrations/<timestamp>_create_account_admissions_table.ts` (preserving existing files on rerun)
    - Registers `@kevinjohn/adonisjs-account-admission/admission_provider` and `@kevinjohn/adonisjs-account-admission/commands` in `adonisrc.ts`
- **Database table:** Keep **`account_admissions`**, distinguish bootstrap and user-bound rows with checks, and retain the original actor kind after account deletion.
- **Lifecycle hooks for Account Kit:** Keep `withInvitationEvidence` and `withAdmissionCleanup` exported from `.` so host apps wire them into Account Kit's `onInvitationAccepted` and `onAccountDeletingTransaction`.

### 2.5 Preserved Security & Correctness Invariants (Non-Negotiable)

1. **Atomic subject locking:** Decisions, operator actions, and requests lock the user row via `kit.users.lock(trx, userId)` inside `TransactionManager.run(...)`.
2. **State transition table:** Preserve the exact allowed/disallowed transitions (`pending`, `approved`, `rejected`, `revoked`, etc.).
3. **Bootstrap atomicity & cancellation:** `bootstrap` atomically replaces the operator invitation and waiting approval row via `kit.operator.invite(..., { onIssuedTransaction })`, verifies the pending row after commit (`E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED`), and `cancelBootstrap` removes only the waiting approval row.
4. **Post-commit notification isolation:** `onEvent` runs **after** commit; a throwing observer never rolls back the committed row and raises `E_ADMISSION_POST_COMMIT`.
5. **Keyset cursor pagination:** Preserve opaque `[createdAt, id]` cursor pagination and actor authorization on `list`.
6. **Domain allowlist & confirmation rules:** Preserve exact domain normalization, email-shape validation, and confirmed-address checks.
7. **Middleware fail-closed behavior:** Validates the guard via `kit.authentication.assertGuard(guard)`, rejects accounts that are not active (claimed) in Account Kit by default (`E_ACCOUNT_KIT_UNVERIFIED_EMAIL`), then requires admission (`E_ADMISSION_REQUIRED`).
8. **SQLite & PostgreSQL parity:** All timestamps written/read through `@kevinjohn/adonisjs-account-kit/transaction` (`sqlTimestamp`, `readTimestamp`, `readIsoTimestamp`).

### 2.6 Tests to Port & Add

Port the full behavioral coverage from Account Kit's admission suite into `oss-adonisjs-account-admission/tests/` (removing `tests/scaffold.spec.ts`), plus:

- `configure.spec.ts` (testing `node ace configure` idempotency, stub publishing, `adonisrc.ts` updates)
- `package_exports.spec.ts` (verifying built ESM exports & types with `TEST_BUILT_EXPORTS=1`)
- Keep all test helpers in `tests/helpers/`.

### 2.7 Phase 2 Verification Gates (`oss-adonisjs-account-admission`)

- `pnpm typecheck`
- `pnpm lint`
- `pnpm format:check`
- `pnpm test` (c8 coverage >= 95% statements/lines/functions, >= 90% branches)
- `pnpm build`
- `TEST_BUILT_EXPORTS=1 pnpm quick:test --files=package_exports.spec.ts`
- If PostgreSQL 16 is available: PostgreSQL test run

---

## 3. Explicit Non-Goals

- Do **not** alter admission's domain rules, approval state machine, or `account_admissions` table schema.
- Do **not** refactor unrelated parts of `oss-adonisjs-account-kit` (e.g. `src/setup`, `src/http`, `src/transaction.ts` Knex wrapper).
- Do **not** add managed HTTP routes or UI screens to `oss-adonisjs-account-admission`.
- Do **not** modify `oss-adonisjs-starter-examples` in this pass.
- Do **not** push to `main` or publish releases.

---

## 4. Required Handoff Summary for Verification

When finished, output a concise summary containing:

1. Branch names and HEAD SHAs for both `oss-adonisjs-account-kit` and `oss-adonisjs-account-admission`.
2. Exact public APIs added to `oss-adonisjs-account-kit` (signatures + file paths).
3. Exact `exports` map, commands, and error classes in `oss-adonisjs-account-admission`.
4. Exact commands run and pass/fail + coverage numbers for both repos.
5. Any deviations from this spec (with rationale) — especially around `withCurrent` / `lockSignIn` or local tarball linking.
