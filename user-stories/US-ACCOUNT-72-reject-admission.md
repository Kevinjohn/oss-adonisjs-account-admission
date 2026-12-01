# US-ACCOUNT-72 — Reject an approval request

As an admitted approver, I want to reject another account's pending approval so that the approval requirement stays unmet.

**Status:** Current
**Access:** Approval enabled. Use a host-derived, admitted actor distinct from the target. `authorize.decide` must allow the requested ID.
**Entry:** Call `admission.reject({ ...actor, userId })` from authorised host code.
**Documentation:** [Approval operations](../docs/guide/approval-operations.md#application-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/events.ts`](../src/events.ts)

## Acceptance criteria

- Only a target without a recorded decision can be rejected. An existing request timestamp is not required by this method. Returns the updated record or a conflict. A later approval can change rejected to approved.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

**Coverage:** [Admission decision tests](../tests/admission_decisions.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Select an account whose approval to reject"] --> B["Verify the live credential and check permission"]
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
  B -->|Approval disabled| N["Throw InvalidArgumentsException"]
  B --> C["Resolve canonical IDs and lock the accounts in string ID order"]
  C --> D["verifyActorCredential revalidates live credentials in the transaction"]
  D -->|Invalid or mismatched| X["Throw E_ADMISSION_FORBIDDEN"]
  D --> E["Load actor and check admission and self-decision"]
  E -->|Unknown actor| U["Throw InvalidArgumentsException"]
  E -->|Not admitted or self-decision| X
  E --> F["Read target under its lock, check for self-decision and call authorize.decide with requested userId"]
  F -->|Denied or same account| X
  F -->|Allowed, missing target| M["Throw InvalidArgumentsException with User not found"]
  F -->|Allowed, target exists| H["applyTransition checks current state and writes rejected"]
  H -->|Invalid transition| Y["Throw E_ADMISSION_CONFLICT"]
  H --> I["Commit and offer admission.rejected to onEvent"]
  I --> J["Return the updated record"]
  I -->|Observer or committed cleanup fails| Z["Throw E_ADMISSION_POST_COMMIT"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/actor_credential.ts`](../src/actor_credential.ts), [`src/events.ts`](../src/events.ts)
