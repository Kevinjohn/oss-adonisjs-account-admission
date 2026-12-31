# US-ACCOUNT-26 — Approve an account

As an admitted approver, I want to approve another account so that it can meet the approval requirement.

**Status:** Current
**Access:** Approval enabled. Use a host-derived, admitted actor distinct from the target. `authorize.decide` must allow the requested ID.
**Entry:** Call `admission.approve({ ...actor, userId })` from authorised host code.
**Documentation:** [Approval operations](../docs/guide/approval-operations.md#application-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/notifications.ts`](../src/notifications.ts)

## Acceptance criteria

- The host may pass `scope` to the decision policy. Omitting it leaves the frozen context with `trx` alone. Explicit `null` or a string of 1–255 UTF-16 code units passes through as `context.scope`. Invalid scope raises `E_ADMISSION_INVALID_INPUT` before locking. The decision remains account-wide.

- Permitted from pending, rejected or revoked. Approval leaves domain and invitation requirements in force. Returns the updated record or raises a conflict for an invalid transition. Use the shared decision and observer contracts in [Reference](REFERENCE.md).

- For a live Account Kit session, capture the guard input and verify it on the decision's transaction. A stale credential raises `E_ACCOUNT_KIT_INVALID_SESSION` before Admission evaluates the authorization policy.

- An optional `onApprovedTransaction` runs in the decision's transaction, after the approval is written and before it commits. It is not called for a refused approval. Throwing rolls back the approval and skips the observer.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

**Coverage:** [Admission decision tests](../tests/admission_decisions.spec.ts), [Approval transaction tests](../tests/admission_approval_transaction.spec.ts), [Live Account Kit credential tests](../tests/admission_current_credential.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Select an account to approve"] --> B["Verify the supplied credential mode and check permission"]
  B -->|Refused| X["Handle the refusal"]
  B -->|Allowed| C["Check that the target exists and the change is permitted"]
  C -->|Missing or invalid state| X
  C -->|Saved| D["See the approved record"]
  C -->|Error after saving| E["Inspect the stored approval before retrying"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.approve"] --> B["decideAdmission captures inputs and requires approval"]
  B -->|Approval disabled| N["Throw E_ADMISSION_APPROVAL_DISABLED"]
  B --> V["validateScope checks the optional scope"]
  V -->|Invalid| W["Throw E_ADMISSION_INVALID_INPUT"]
  V -->|Valid| C["Lock the supplied IDs in string order"]
  C --> D["verifyActorCredential checks live credentials or accepts trusted mode in the transaction"]
  D -->|Missing verification or mismatched ID| X["Throw E_ADMISSION_FORBIDDEN"]
  D -->|Kit refuses the captured credential| K["Propagate E_ACCOUNT_KIT_INVALID_SESSION"]
  D --> E["requireDecidingActor loads the actor, checks direct self-decision, then checks admission"]
  E -->|Unknown actor| U["Throw E_ADMISSION_UNKNOWN_ACTOR"]
  E -->|Not admitted or self-decision| X
  E --> F["Call authorize.decide with actor, requested userId, trx and any supplied scope"]
  F -->|Denied| X
  F -->|Allowed| G["Load target with users.findById"]
  G -->|Missing target| M["Throw E_ADMISSION_USER_NOT_FOUND"]
  G -->|Same account| X
  G --> H["applyTransition checks current state and writes approved"]
  H -->|Invalid transition| Y["Throw E_ADMISSION_INVALID_TRANSITION"]
  H --> T["Await onApprovedTransaction when supplied"]
  T -->|Callback throws| R["Roll back and propagate the error"]
  T --> I["withAdmissionNotification offers admission.approved to onEvent after commit"]
  I --> J["Return the updated record"]
  I -->|Observer or committed cleanup fails| Z["Throw E_ADMISSION_POST_COMMIT"]
```

**Code references:** [Scope validation and context](../src/domain.ts), [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/notifications.ts`](../src/notifications.ts)
