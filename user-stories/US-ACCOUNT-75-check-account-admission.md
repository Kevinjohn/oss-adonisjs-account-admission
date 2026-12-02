# US-ACCOUNT-75 — Check whether an account is admitted

As an application integrator, I want to evaluate admission for a selected account so that an authorised host operation can use the current rules.

**Status:** Current
**Access:** Trusted server code; caller holds the account lock for `decide`.
**Entry:** Call `admission.isAdmitted(userId, trx?)` or `admission.decide(user, trx)` when you already hold the user's lock.
**Documentation:** [Application route and service integration](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [Admission methods](../src/service.ts), [requirements](../src/domain.ts), [admission store](../src/store.ts)

## Acceptance criteria

- The ID lookup returns `false` for a missing user. A user with no admission row can still satisfy domain-only rules.
- With an account read under a caller-held lock, `decide` returns each enabled requirement and the combined decision in the supplied transaction.
- Pass the transaction from the host operation to see its uncommitted writes. Neither method validates a current request credential. See [US-ACCOUNT-56](US-ACCOUNT-56-read-current-admission-status.md) for that journey.

## User flow

```mermaid
flowchart TD
  A["Select an account in authorised application code"] --> B["Evaluate the enabled rules"]
  B -->|All met| C["Treat account as admitted"]
  B -->|Unmet or account missing| D["Handle unavailable admission"]
```

## Code flow

```mermaid
flowchart TD
  A["Trusted server caller"] -->|By user ID| B["AccountAdmission.isAdmitted calls kit.users.findById"]
  B -->|Missing| N["Return false"]
  B -->|Found| C["readAdmissionRow uses supplied trx or database connection"]
  C --> D["evaluateAdmission returns admitted boolean to caller"]
  A -->|Locked user and supplied trx| E["AccountAdmission.decide calls readAdmissionRow"]
  E --> F["evaluateAdmission returns the combined decision and each enabled requirement"]
```

**Code references:** [Admission methods](../src/service.ts), [requirements](../src/domain.ts), [admission store](../src/store.ts)
