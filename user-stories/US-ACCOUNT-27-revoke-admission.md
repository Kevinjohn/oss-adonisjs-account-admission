# US-ACCOUNT-27 — Revoke approval

As an admitted approver, I want to revoke an account's approval so that its next gated request is refused.

**Status:** Current
**Access:** Approval enabled. An admitted actor distinct from the target needs `authorize.decide` to return `true`.
**Entry:** Call `admission.revoke({ actorId, userId })` from authorised host code.
**Documentation:** [Account Admission guide](../README.md#operate-the-approval-queue)
**Source:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)

## Acceptance criteria

- Only an approved record can be revoked. Returns the updated record, or conflicts for any other state. Existing credentials remain valid. The approval requirement fails on the next gate evaluation.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Select an approved account and revoke it"] --> B["Check permission and state"]
  B --> C["See revoked approval or refusal"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.revoke"] --> B["decideAdmission locks actor and subject"]
  B --> C["Check the actor and call authorize.decide with the subject ID"]
  C --> D["Load subject and apply revoked transition"]
  D --> E["Commit and deliver admission.revoked"]
  C -->|Refused| X["Reject before updating approval"]
  D -->|Invalid transition| Y["Throw E_ADMISSION_CONFLICT"]
  E -->|Observer fails| Z["Surface committed failure; approval change remains"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)
