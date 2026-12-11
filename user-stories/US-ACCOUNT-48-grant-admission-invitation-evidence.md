# US-ACCOUNT-48 — Grant invitation evidence

As an application operator, I want to record invitation evidence for an existing account so that it can satisfy the invitation requirement.

**Status:** Operator
**Access:** Trusted shell with `invitation` configured (`{ required: true }` or `{ required: false }`). When `invitation` is omitted, the command exits non-zero and points operators to `admission:approve`.
**Entry:** With the [command registered in Ace](US-ACCOUNT-78-exclude-admission-commands.md), run `admission:grant-invitation <email> [--role <role>]`. Trusted server code can call `admission.operator.grantInvitation({ email, role? })`.
**Documentation:** [Trusted shell](../docs/guide/approval-operations.md#trusted-shell)
**Source:** [`commands/grant_invitation.ts`](../commands/grant_invitation.ts), [`src/operator.ts`](../src/operator.ts), [`src/notifications.ts`](../src/notifications.ts)

## Acceptance criteria

- Supply an existing account email. Role is optional, defaults to null and accepts 1–64 characters when provided. Role is historical data. Existing evidence raises `E_ADMISSION_INVITATION_ALREADY_RECORDED`. The record uses source `operator` and no invitation ID. After a successful commit and follow-up, Ace prints `result: "granted"`, the current account email, user ID and recorded role.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

**Coverage:** [Operator service](../tests/admission_operator.spec.ts), [Ace command results](../tests/admission_commands.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Enter an account email and optional role"] --> B["Check whether evidence already exists"]
  B -->|Saved| C["See the grant result"]
  B -->|Refused| X["Handle the refusal"]
  B -->|Error after saving| Y["Check the stored record before retrying"]
```

## Code flow

```mermaid
flowchart TD
  A["GrantInvitationEvidence.run or admission.operator.grantInvitation"] --> B["grantOperatorInvitation validates options and lockSubject reloads account"]
  B --> C["Refuse existing evidence or upsert operator evidence"]
  C --> D["withAdmissionNotification offers admission.invitation_granted after commit"]
  D -->|Success| R["Return updated record"]
  R -->|Ace entry| E["Print grant result"]
  B -->|Disabled, invalid options or missing user| Y["Refuse before writing"]
  D -->|Observer or committed cleanup fails| Z["Report committed failure; inspect record before retrying"]
  C -->|Existing evidence| X["Throw E_ADMISSION_INVITATION_ALREADY_RECORDED"]
```

**Code references:** [`commands/grant_invitation.ts`](../commands/grant_invitation.ts), [`src/operator.ts`](../src/operator.ts), [`src/notifications.ts`](../src/notifications.ts)
