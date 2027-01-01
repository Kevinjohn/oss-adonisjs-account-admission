# US-ACCOUNT-75 — Check whether an account is admitted

As an application integrator, I want to evaluate admission for a selected account so that an authorised host operation can use the current rules.

**Status:** Current
**Access:** Trusted server code; caller holds the account lock for `decide`.
**Entry:** Call `admission.isAdmitted(userId, trx?)` `admission.decide(user, trx)` when you already hold the user's lock, or `admission.withAdmitted(input, run)` to write in the gate's transaction.
**Documentation:** [Application route and service integration](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [Admission methods](../src/service.ts), [requirements](../src/domain.ts), [admission store](../src/store.ts)

## Acceptance criteria

- The ID lookup returns `false` for a missing user. A user with no admission row can still satisfy domain-only rules.
- With an account read under a caller-held lock, `decide` returns each required rule and the combined decision in the supplied transaction.
- Pass the transaction from the host operation to see its uncommitted writes. Neither method validates a current request credential. See [US-ACCOUNT-56](US-ACCOUNT-56-read-current-admission-status.md) for that journey.

- `withAdmitted` validates the current credential as `require` does and throws the same refusals. It then runs the callback in that transaction with the account locked; a callback that throws rolls back its writes. [Gate tests](../tests/admission_batch.spec.ts)

See [trusted lookup transactions](REFERENCE.md#trusted-lookup-transactions) for the read path without `trx`.

**Coverage:** [Read methods and transaction selection](../tests/admission_record.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Select an account in authorised application code"] --> B["Evaluate the required rules"]
  B -->|All met| C["Treat account as admitted"]
  B -->|Unmet or account missing| D["Handle unavailable admission"]
  B -->|Nested SQLite read refused| X["Pass the enclosing transaction and retry the lookup"]
```

## Code flow

The `lookup` helper selects the transaction or primary reader as described in [trusted lookup transactions](REFERENCE.md#trusted-lookup-transactions).

```mermaid
flowchart TD
  A["Trusted server caller"] -->|By user ID| L["AccountAdmission.isAdmitted uses lookup"]
  L -->|SQLite package transaction already active and no trx passed| X["Throw RuntimeException"]
  L --> B["kit.users.findById using the selected adapter context"]
  B -->|Missing| N["Return false"]
  B -->|Found and explicit trx| E["AccountAdmission.decide calls readAdmissionRow and evaluateAdmission"]
  B -->|Found and no explicit trx| C["readAdmissionRow uses the selected query client"]
  C --> D["Return the admitted flag from evaluateAdmission"]
  E -->|isAdmitted caller| R["Return admitted boolean"]
  A -->|Locked user and supplied trx| E
  E -->|Direct decide caller| F["Return the combined decision and each required rule"]
```

**Code references:** [Admission methods](../src/service.ts), [requirements](../src/domain.ts), [admission store](../src/store.ts)
