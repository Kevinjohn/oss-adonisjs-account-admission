# US-ACCOUNT-45 — List admission records

As an admitted approver, I want to page through admission records so that I can find accounts awaiting a decision.

**Status:** Current
**Access:** Approval enabled. Actor must be admitted and `authorize.list` must return `true`.
**Entry:** Call `admission.list({ actorId, status?, cursor?, limit? })`.
**Documentation:** [Account Admission guide](../README.md#operate-the-approval-queue)
**Source:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts)

## Acceptance criteria

- Omitted status includes all attached accounts with records. `pending` includes only requested, undecided accounts; other filters are approved, rejected and revoked. Limit defaults to 25 and accepts integers 1–100. Reuse the opaque `nextCursor`, or stop at `null`. Ordering is by creation time then row ID. Invalid filters or cursors refuse the request.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Choose a status and page size"] --> B["Load records"]
  B --> C["Continue using the returned cursor if present"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.list"] --> B["paginateAdmissions validates filter limit and cursor"]
  B --> C["Lock actor, verify any supplied credential and check admission and authorize.list"]
  C --> D["Query bound rows in creation and id order"]
  D --> E["Return items and nextCursor"]
  B -->|Invalid input| X["Reject before opening the transaction"]
  C -->|Actor denied| Y["Throw E_ADMISSION_FORBIDDEN; return no records"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts)
