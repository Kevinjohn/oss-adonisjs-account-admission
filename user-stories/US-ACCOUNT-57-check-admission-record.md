# US-ACCOUNT-57 — Read an admission record

As an application integrator, I want to read saved admission state for an account so that I can use it in a trusted application operation.

**Status:** Current
**Access:** Host code authorises access to the target ID.
**Entry:** Call `admission.record(userId, trx?)`, or `admission.evaluateUsers(userIds, trx?)` for several accounts.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts), [`src/domain.ts`](../src/domain.ts)

## Acceptance criteria

- Supply the account ID and optionally an existing transaction. The lookup forwards the ID to the configured user adapter. Pass the transaction to see its uncommitted writes.
- Returns the mapped record with the account's current email. Returns `null` if the user or its admission row is missing. To evaluate eligibility instead, see [US-ACCOUNT-75](US-ACCOUNT-75-check-account-admission.md).
- `evaluateUsers` returns a `Map` keyed by the IDs as passed, with the same record (or `null`) and the evaluated decision for each known user. Unknown users are absent. It reads the admission rows in batches of 1000 and runs no query for an empty list. [Batch tests](../tests/admission_batch.spec.ts)

See [trusted lookup transactions](REFERENCE.md#trusted-lookup-transactions) for the read path without `trx`.

**Coverage:** [Read methods and transaction selection](../tests/admission_record.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Select an account in trusted application code"] --> B["Read its stored admission record"]
  B -->|Found| C["Use the record in the host operation"]
  B -->|Missing| D["Handle the absent record"]
  B -->|Nested SQLite read refused| E["Pass the enclosing transaction and retry the lookup"]
```

## Code flow

The `lookup` helper selects the transaction or primary reader as described in [trusted lookup transactions](REFERENCE.md#trusted-lookup-transactions).

```mermaid
flowchart TD
  A["AccountAdmission.record(userId, trx?)"] --> T["lookup selects the supplied transaction, global transaction or primary path"]
  T -->|SQLite package transaction already active and no trx passed| X["Throw RuntimeException"]
  T --> B["kit.users.findById using the selected adapter context"]
  B -->|Missing user| N["Return null"]
  B -->|Found| C["readAdmissionRow using the selected query client"]
  C -->|Missing row| N
  C -->|Found| D["toAdmissionRecord maps the row with the current email"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts), [`src/domain.ts`](../src/domain.ts)
