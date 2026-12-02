# US-ACCOUNT-49 — Approve an account from the shell

As an application operator, I want to approve an existing account from the trusted shell so that I can recover or initialise approval.

**Status:** Operator
**Access:** Trusted shell with approval enabled.
**Entry:** Run `admission:approve <email>`.
**Documentation:** [Account Admission guide](../docs/guide/approval-operations.md)
**Source:** [`commands/approve.ts`](../commands/approve.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)

## Acceptance criteria

- The account must exist. Pending, rejected and revoked accounts may become approved. The saved actor is null and the event source is `operator`. Shell access is the authorisation boundary. Output includes the result, user ID and email.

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
  A["ApproveAdmission.run"] --> B["applyOperatorDecision calls lockSubject"]
  B --> C["applyTransition writes approved with null actor"]
  C --> D["Commit and offer admission.approved"]
  D --> E["Print result"]
  B -->|Refused| X["Reject before updating approval"]
  C -->|Invalid transition| Y["Throw E_ADMISSION_CONFLICT"]
  D -->|Observer or committed cleanup fails| Z["Surface committed failure; approval change remains"]
```

**Code references:** [`commands/approve.ts`](../commands/approve.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/events.ts`](../src/events.ts)
