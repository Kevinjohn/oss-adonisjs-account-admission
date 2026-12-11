# US-ACCOUNT-50 — Revoke approval from the shell

As an application operator, I want to revoke a selected account's approval from the trusted shell so that I can stop access through the admission gate.

**Status:** Operator
**Access:** Trusted shell with approval enabled.
**Entry:** With the [command registered in Ace](US-ACCOUNT-78-exclude-admission-commands.md), run `admission:revoke <email>`. Trusted server code can call `admission.operator.revoke({ email })`.
**Documentation:** [Trusted shell](../docs/guide/approval-operations.md#trusted-shell)
**Source:** [`commands/revoke.ts`](../commands/revoke.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/notifications.ts`](../src/notifications.ts)

## Acceptance criteria

- The account must exist and currently be approved. Output includes revoked, user ID and email. The record has `actorKind: 'operator'` and `actorId: null`. The event source is `operator`. The account and credentials stay in place. The same transaction sweeps [stale bootstrap approvals](REFERENCE.md#bootstrap-waiting-approvals).

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

**Coverage:** [Operator service](../tests/admission_operator.spec.ts), [Ace command results](../tests/admission_commands.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Enter the target email in the trusted shell"] --> B["Check that the account is approved"]
  B -->|Saved| C["See the revoked result"]
  B -->|Refused| X["Handle the refusal"]
  B -->|Error after saving| Y["Check the stored record before retrying"]
```

## Code flow

```mermaid
flowchart TD
  A["RevokeAdmission.run or admission.operator.revoke"] --> B["applyOperatorDecision requires approval and calls lockSubject to normalise the email, lock and reload the account"]
  B --> C["applyTransition writes revoked with operator provenance and null actor ID"]
  C --> S["deleteStaleBootstrapApprovals in the same transaction"]
  S --> D["withAdmissionNotification offers admission.revoked after commit"]
  S -->|Sweep fails| Q["Roll back the approval change"]
  D -->|Success| R["Return updated record"]
  R -->|Ace entry| E["Print result"]
  B -->|Disabled, invalid email or missing account| X["Reject before updating approval"]
  C -->|Invalid transition| Y["Throw E_ADMISSION_INVALID_TRANSITION"]
  D -->|Observer or committed cleanup fails| Z["Surface committed failure; approval change remains"]
```

**Code references:** [`commands/revoke.ts`](../commands/revoke.ts), [`src/operator.ts`](../src/operator.ts), [`src/decisions.ts`](../src/decisions.ts), [`src/notifications.ts`](../src/notifications.ts)
