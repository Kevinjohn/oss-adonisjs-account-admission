# US-ACCOUNT-50 — Revoke approval from the shell

As an application operator, I want to revoke a selected account's approval from the trusted shell so that I can stop access through the admission gate.

**Status:** Operator
**Access:** Trusted shell with approval enabled.
**Entry:** With the [command registered in Ace](US-ACCOUNT-78-exclude-admission-commands.md), run `admission:revoke <email>`. Trusted server code can call `admission.operator.revoke({ email })`.
**Documentation:** [Account Admission guide](../docs/guide/approval-operations.md)
**Source:** [`commands/revoke.ts`](../commands/revoke.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/notifications.ts`](../src/notifications.ts)

## Acceptance criteria

- The account must exist and currently be approved. Output includes revoked, user ID and email. The record has `actorKind: 'operator'` and `actorId: null`. The event source is `operator`. The account and credentials stay in place.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Enter the target email in the trusted shell"] --> B["Check that the account is approved"]
  B --> C["See revoked or a refusal"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["RevokeAdmission.run or admission.operator.revoke"] --> B["applyOperatorDecision calls lockSubject"]
  B --> C["applyTransition writes revoked with null actor"]
  C --> D["Commit and offer admission.revoked"]
  D --> R["Return updated record"]
  R -->|Ace entry| E["Print result"]
  B -->|Refused| X["Reject before updating approval"]
  C -->|Invalid transition| Y["Throw E_ADMISSION_INVALID_TRANSITION"]
  D -->|Observer or committed cleanup fails| Z["Surface committed failure; approval change remains"]
```

**Code references:** [`commands/revoke.ts`](../commands/revoke.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/notifications.ts`](../src/notifications.ts)
