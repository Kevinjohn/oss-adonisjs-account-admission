# US-ACCOUNT-26 — Approve an account

As an admitted approver, I want to approve another account so that it can meet the approval requirement.

**Status:** Current
**Access:** Approval enabled. Use a host-derived, admitted actor distinct from the target. `authorize.decide` must allow the requested ID.
**Entry:** Call `admission.approve({ actorId, userId, current? })` from authorised host code.
**Documentation:** [Approval operations](../docs/guide/approval-operations.md#application-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/events.ts`](../src/events.ts)

## Acceptance criteria

- Permitted from pending, rejected or revoked. Approval leaves domain and invitation requirements in force. Returns the updated record or raises a conflict for an invalid transition. Use the shared decision and observer contracts in [Reference](REFERENCE.md).

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

**Coverage:** [Admission decision tests](../tests/admission_decisions.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Select an account to approve"] --> B["Recheck the credential when configured and verify permission"]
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
  B -->|Approval disabled| N["Throw InvalidArgumentsException"]
  B --> C["Lock actor and requested target in string ID order"]
  C --> D["verifyActorCredential checks any supplied current in the transaction"]
  D -->|Invalid or mismatched| X["Throw E_ADMISSION_FORBIDDEN"]
  D --> E["Load actor and check admission and self-decision"]
  E -->|Unknown actor| U["Throw InvalidArgumentsException"]
  E -->|Not admitted or self-decision| X
  E --> F["Call authorize.decide with actor, requested userId and trx context"]
  F -->|Denied| X
  F -->|Allowed| G["Load target with users.findById"]
  G -->|Missing target| M["Throw InvalidArgumentsException with User not found"]
  G -->|Same account| X
  G --> H["applyTransition checks current state and writes approved"]
  H -->|Invalid transition| Y["Throw E_ADMISSION_CONFLICT"]
  H --> I["Commit and offer admission.approved to onEvent"]
  I --> J["Return the updated record"]
  I -->|Observer or committed cleanup fails| Z["Throw E_ADMISSION_POST_COMMIT"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/events.ts`](../src/events.ts)
