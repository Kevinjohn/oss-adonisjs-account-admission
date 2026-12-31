# US-ACCOUNT-72 — Reject an approval request

As an admitted approver, I want to reject another account's pending approval so that the approval requirement stays unmet.

**Status:** Current
**Access:** Approval enabled. Use a host-derived, admitted actor distinct from the target. `authorize.decide` must allow the requested ID.
**Entry:** Call `admission.reject({ ...actor, userId })` from authorised host code.
**Documentation:** [Approval operations](../docs/guide/approval-operations.md#application-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/notifications.ts`](../src/notifications.ts)

## Acceptance criteria

- The host may pass `scope` to the decision policy. Omitting it leaves the frozen context with `trx` alone. Explicit `null` or a string of 1–255 UTF-16 code units passes through as `context.scope`. Invalid scope raises `E_ADMISSION_INVALID_INPUT` before locking. The decision remains account-wide.

- Only a target without a recorded decision can be rejected. An existing request timestamp is not required by this method. Returns the updated record or a conflict. A later approval can change rejected to approved.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

**Coverage:** [Admission decision tests](../tests/admission_decisions.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Select an account whose approval to reject"] --> B["Verify the supplied credential mode and check permission"]
  B -->|Refused| X["Handle the refusal"]
  B -->|Allowed| C["Check that the target exists and the change is permitted"]
  C -->|Missing or invalid state| X
  C -->|Saved| D["See the rejected record"]
  C -->|Error after saving| E["Inspect the stored approval before retrying"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.reject"] --> B["decideAdmission captures inputs and requires approval"]
  B -->|Approval disabled| N["Throw E_ADMISSION_APPROVAL_DISABLED"]
  B --> V["validateScope checks the optional scope"]
  V -->|Invalid| W["Throw E_ADMISSION_INVALID_INPUT"]
  V -->|Valid| C["Lock the supplied IDs in string order"]
  C --> D["verifyActorCredential checks live credentials or accepts trusted mode in the transaction"]
  D -->|Invalid mode, missing verifier or mismatched ID| X["Throw E_ADMISSION_FORBIDDEN"]
  D -->|Kit refuses the captured credential| K["Propagate E_ACCOUNT_KIT_INVALID_SESSION"]
  D --> E["requireDecidingActor loads the actor, checks direct self-decision, then checks admission"]
  E -->|Unknown actor| U["Throw E_ADMISSION_UNKNOWN_ACTOR"]
  E -->|Not admitted or self-decision| X
  E --> F["Call authorize.decide with actor, requested userId, trx and any supplied scope"]
  F -->|Denied| X
  F -->|Allowed| G["Load target with users.findById"]
  G -->|Missing target| M["Throw E_ADMISSION_USER_NOT_FOUND"]
  G -->|Same account| X
  G --> H["applyTransition checks current state and writes rejected"]
  H -->|Invalid transition| Y["Throw E_ADMISSION_INVALID_TRANSITION"]
  H --> I["withAdmissionNotification offers admission.rejected to onEvent after commit"]
  I --> J["Return the updated record"]
  I -->|Observer or committed cleanup fails| Z["Throw E_ADMISSION_POST_COMMIT"]
```

**Code references:** [Scope validation and context](../src/domain.ts), [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/notifications.ts`](../src/notifications.ts)
