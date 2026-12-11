# US-ACCOUNT-73 — Remove admission state on account deletion

As an application integrator, I want to clear an account's Admission references during deletion so that the remaining records no longer point to the deleted account.

**Status:** Current
**Access:** The host enables Account Kit account deletion with a users adapter that supports deletion and registers the hook.
**Entry:** Set `onAccountDeletingTransaction: withAdmissionCleanup(next?)`.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#record-evidence-and-clean-up-on-deletion)
**Source:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts)

## Acceptance criteria

- Account Kit checks the actor's deletion proof before calling the hook. The hook deletes the subject's admission row and clears their actor ID from other rows while retaining those decisions. An optional callback receives the same `(user, trx)` and participates in the same rollback if it fails.

**Coverage:** [Account deletion cleanup](../tests/admission_cleanup.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Connect the cleanup hook"] --> B["Delete an account through Account Kit"]
  B --> C["Clear its record and approver references with the deletion"]
  C -->|Cleanup fails| D["Account Kit rolls back the deletion"]
```

## Code flow

```mermaid
flowchart TD
  A["Account Kit runs withAdmissionCleanup in onAccountDeletingTransaction"] --> B["Delete matching user_id row"]
  B --> C["Clear matching approval_actor_id values"]
  C --> D["Call next if supplied in the same trx"]
  D -->|Success| R["Return to Account Kit to continue deletion"]
  B -->|Database write fails| X["Propagate error to Account Kit for rollback"]
  C -->|Database write fails| X
  D -->|Callback fails| X
```

**Code references:** [Admission cleanup hook](../src/hooks.ts), [admission table](../src/store.ts), [Account Kit deletion](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/v0.17.3/src/account_deletion.ts)
