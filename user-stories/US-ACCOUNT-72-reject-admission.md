# US-ACCOUNT-72 — Reject an approval request

As an admitted approver, I want to reject another account's pending approval so that the approval requirement stays unmet.

**Status:** Current
**Access:** Approval enabled. An admitted actor distinct from the target needs `authorize.decide` to return `true`.
**Entry:** Call `admission.reject({ actorId, userId })` from authorised host code.
**Documentation:** [Account Admission guide](../README.md#operate-the-approval-queue)
**Source:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)

## Acceptance criteria

- Only a target without a recorded decision can be rejected. An existing request timestamp is not required by this method. Returns the updated record or a conflict. A later approval can change rejected to approved.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Select a target and reject approval"] --> B["Check authority and decision state"]
  B --> C["See rejected or a refusal"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.reject"] --> B["decideAdmission locks actor and subject"]
  B --> C["Check the actor and call authorize.decide with the subject ID"]
  C --> D["Load subject and apply rejected transition"]
  D --> E["Commit and deliver admission.rejected"]
  C -->|Refused| X["Reject before updating approval"]
  D -->|Invalid transition| Y["Throw E_ADMISSION_CONFLICT"]
  E -->|Observer fails| Z["Surface committed failure; approval change remains"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)
