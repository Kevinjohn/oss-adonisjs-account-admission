# US-ACCOUNT-45 — List admission records

As an admitted approver, I want to page through admission records so that I can find accounts awaiting a decision.

**Status:** Current
**Access:** Approval enabled. Use a host-derived, admitted actor. `authorize.list` must return `true`.
**Entry:** Call `admission.list({ ...actor, status, cursor, limit })`.
**Documentation:** [Approval operations](../docs/guide/approval-operations.md#application-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts), [`src/actor_credential.ts`](../src/actor_credential.ts)

## Acceptance criteria

- Omitted status includes all attached accounts with records. `pending` includes only requested accounts without a complete decision. The other filters are `approved`, `rejected` and `revoked` and require complete decisions. Limit defaults to 25 and accepts integers 1–100. Optional `scope` (`null` or 1–255 characters) is forwarded in the frozen `AuthorizationContext` to `authorize.list` and optional `authorize.filterList`. `E_ADMISSION_INVALID_LIST_QUERY` identifies an invalid status, limit, cursor or scope. Reuse the opaque `nextCursor`, or stop at `null`. Ordering is by creation time then row ID. Deleted accounts and records omitted by `authorize.filterList` are skipped without refilling a partially populated page. The service advances past an all-missing or all-filtered batch when more rows exist, for at most ten batches per call; a page can then be empty with a non-null `nextCursor`. Only a null cursor ends pagination. Invalid filters, cursors or malformed `filterList` returns refuse the request.

- For a live Account Kit session, capture the guard input and verify it on the queue read's transaction. A stale credential raises `E_ACCOUNT_KIT_INVALID_SESSION` before Admission evaluates the authorization policy.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

**Coverage:** [Admission listing tests](../tests/admission_listing.spec.ts), [Live Account Kit credential tests](../tests/admission_current_credential.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Choose an optional status and page size"] --> B["Request a page of records"]
  B --> C["Verify the supplied credential mode and check permission"]
  B -->|Invalid options| X["Correct the options before retrying"]
  C -->|Refused| Y["Receive no records"]
  C -->|Allowed| D["Read the returned page"]
  D -->|Cursor returned| E["Request the next page using that cursor"]
  E --> B
  D -->|No cursor| F["Finish pagination"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.list"] --> B["paginateAdmissions captures inputs, requires approval and validates options"]
  B -->|Disabled or invalid options| X["Reject before opening the transaction"]
  B --> C["Lock actor and run verifyActorCredential in the transaction"]
  C -->|Missing verification or mismatched ID| Y["Throw E_ADMISSION_FORBIDDEN"]
  C -->|Kit refuses the captured credential| K["Propagate E_ACCOUNT_KIT_INVALID_SESSION"]
  C --> D["Load actor, check admission and call authorize.list with the transaction"]
  D -->|Not admitted or denied| Y
  D -->|Unknown actor| U["Throw E_ADMISSION_UNKNOWN_ACTOR"]
  D -->|Allowed| E["Query only user-bound rows in creation and ID order with captured filters"]
  E --> F["Resolve accounts for the page and skip missing accounts"]
  F -->|All missing, more rows, under ten batches| E
  F -->|No more rows, a nonempty page or ten batches read| G["Finish the transaction"]
  G -->|Completed| H["Return items and nextCursor"]
  G -->|Transaction cleanup fails after commit| Z["Propagate E_ACCOUNT_KIT_POST_COMMIT"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/store.ts`](../src/store.ts), [`src/actor_credential.ts`](../src/actor_credential.ts)
