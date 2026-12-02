# US-ACCOUNT-73 — Remove admission state on account deletion

As an application integrator, I want to clear an account's Admission references during deletion so that the remaining records no longer point to the deleted account.

**Status:** Current
**Access:** Host registers the Account Kit deletion hook.
**Entry:** Set `onAccountDeletingTransaction: withAdmissionCleanup(next?)`.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#record-evidence-and-clean-up-on-deletion)
**Source:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts)

## Acceptance criteria

- Deletes the subject admission row and clears the subject as approver of other rows. An optional callback receives the same `(user, trx)` and participates in the same rollback if it fails.

## User flow

```mermaid
flowchart TD
  A["Connect the cleanup hook"] --> B["Delete an account"]
  B --> C["Clear its record and approver references with the deletion"]
```

## Code flow

```mermaid
flowchart TD
  A["withAdmissionCleanup returns callback"] --> B["Delete matching user_id row"]
  B --> C["Clear matching approval_actor_id values"]
  C --> D["Call next in the supplied trx"]
  D -->|Callback fails| X["Propagate error to Account Kit for rollback"]
```

**Code references:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts)
