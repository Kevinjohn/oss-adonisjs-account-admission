# US-ACCOUNT-26 — Approve an account

As an admitted approver, I want to approve another account so that it can meet the approval requirement.

**Status:** Current
**Access:** Approval enabled. An admitted actor distinct from the target needs `authorize.decide` to return `true`.
**Entry:** Call `admission.approve({ actorId, userId })` from authorised host code.
**Documentation:** [Account Admission guide](../README.md#operate-the-approval-queue)
**Source:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)

## Acceptance criteria

- Permitted from pending, rejected or revoked. Approval leaves domain and invitation requirements in force. Returns the updated record or raises a conflict for an invalid transition. Use the shared decision and observer contracts in [Reference](REFERENCE.md).

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Select and approve an account"] --> B["Check permission and current state"]
  B --> C["See the new approval or refusal"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.approve"] --> B["decideAdmission locks actor and subject"]
  B --> C["Check the actor and call authorize.decide with the subject ID"]
  C --> D["Load subject and apply approved transition"]
  D --> E["Commit and deliver admission.approved"]
  C -->|Refused| X["Reject before updating approval"]
  D -->|Invalid transition| Y["Throw E_ADMISSION_CONFLICT"]
  E -->|Observer fails| Z["Surface committed failure; approval change remains"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)
