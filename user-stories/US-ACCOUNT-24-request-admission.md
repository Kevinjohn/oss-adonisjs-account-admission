# US-ACCOUNT-24 — Request admission

As a signed-in account holder, I want to request an approval review so that an approver can find my request.

**Status:** Current
**Access:** Approval enabled, with a valid credential and an active account.
**Entry:** Call `admission.request(input)` with credential context derived by the host.
**Documentation:** [Account Admission guide](../docs/guide/approval-operations.md)
**Source:** [`src/service.ts`](../src/service.ts), [`src/events.ts`](../src/events.ts), [`src/store.ts`](../src/store.ts)

## Acceptance criteria

- For an undecided account, records the first request timestamp and returns the record. Repeats preserve that timestamp. An already decided account with no request timestamp is returned unchanged. Only the first undecided request emits `admission.requested`. A failed observer can surface `E_ADMISSION_POST_COMMIT` after the request is saved.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Submit a request"] --> B["Check that the account can request review"]
  B --> C["See the saved request or a refusal"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.request"] --> B["requireApproval and kit.authentication.withCurrent"]
  B --> C["Check active account and load user"]
  C --> D["Stamp requested_at only on first undecided request; otherwise leave row unchanged"]
  D --> E["Commit; withAdmissionEvent calls the observer only on the first undecided request when configured"]
  B -->|Approval disabled or credential refused| X["Propagate the refusal before writing"]
  C -->|Inactive| Y["Throw E_ACCOUNT_KIT_UNVERIFIED_EMAIL"]
  E -->|Success| R["Return the admission record"]
  E -->|Observer or committed cleanup fails| Z["Surface E_ADMISSION_POST_COMMIT; saved request remains"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/events.ts`](../src/events.ts), [`src/store.ts`](../src/store.ts)
