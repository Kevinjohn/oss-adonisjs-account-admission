# US-ACCOUNT-49 — Approve an account from the shell

As an application operator, I want to approve an existing account from the trusted shell so that I can recover or initialise approval.

**Status:** Operator
**Access:** Trusted shell with approval enabled.
**Entry:** With the [command registered in Ace](US-ACCOUNT-78-exclude-admission-commands.md), run `admission:approve <email>`. Trusted server code can call `admission.operator.approve({ email })`.
**Documentation:** [Account Admission guide](../docs/guide/approval-operations.md)
**Source:** [`commands/approve.ts`](../commands/approve.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/notifications.ts`](../src/notifications.ts)

## Acceptance criteria

- The account must exist. Pending, rejected and revoked accounts may become approved. The record has `actorKind: 'operator'` and `actorId: null`. The event source is `operator`. Shell access is the authorisation boundary. Output includes the result, user ID and email. The same transaction deletes waiting bootstrap approvals whose invitation expired over a minute ago or is gone, so an account that accepted a bootstrap invitation without the evidence hook leaves no waiting row behind.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Enter the target email in the trusted shell"] --> B["Check the account and approval state"]
  B --> C["See approved or a refusal"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["ApproveAdmission.run or admission.operator.approve"] --> B["applyOperatorDecision calls lockSubject"]
  B --> C["applyTransition writes approved with null actor"]
  C --> D["Commit and offer admission.approved"]
  D --> R["Return updated record"]
  R -->|Ace entry| E["Print result"]
  B -->|Refused| X["Reject before updating approval"]
  C -->|Invalid transition| Y["Throw E_ADMISSION_INVALID_TRANSITION"]
  D -->|Observer or committed cleanup fails| Z["Surface committed failure; approval change remains"]
```

**Code references:** [`commands/approve.ts`](../commands/approve.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/notifications.ts`](../src/notifications.ts)
