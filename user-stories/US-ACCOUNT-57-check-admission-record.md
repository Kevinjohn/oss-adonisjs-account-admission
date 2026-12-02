# US-ACCOUNT-57 — Read an admission record

As an application integrator, I want to read saved admission state for an account so that I can use it in a trusted application operation.

**Status:** Current
**Access:** Host code authorises access to the target ID.
**Entry:** Call `admission.record(userId, trx?)`.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts), [`src/domain.ts`](../src/domain.ts)

## Acceptance criteria

- Supply the account ID and optionally an existing transaction. The lookup forwards the ID to the configured user adapter. Pass the transaction to see its uncommitted writes.
- Returns the mapped record with the account's current email. Returns `null` if the user or its admission row is missing. To evaluate eligibility instead, see [US-ACCOUNT-75](US-ACCOUNT-75-check-account-admission.md).

## User flow

```mermaid
flowchart TD
  A["Select an account in trusted application code"] --> B["Read its stored admission record"]
  B -->|Found| C["Use the record in the host operation"]
  B -->|Missing| D["Handle the absent record"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.record(userId, trx)"] --> B["kit.users.findById"]
  B -->|Missing user| N["Return null"]
  B -->|Found| C["readAdmissionRow using trx or the database connection"]
  C -->|Missing row| N
  C -->|Found| D["toAdmissionRecord maps the row with the current email"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts), [`src/domain.ts`](../src/domain.ts)
