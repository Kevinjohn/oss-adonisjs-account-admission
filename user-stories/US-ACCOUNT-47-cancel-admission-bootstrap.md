# US-ACCOUNT-47 — Cancel a waiting bootstrap approval

As an application operator, I want to remove a waiting bootstrap approval so that the invitation will no longer convey that approval.

**Status:** Operator
**Access:** Trusted shell, approval enabled and valid email.
**Entry:** Run `admission:bootstrap <email> --cancel`.
**Documentation:** [Account Admission guide](../docs/guide/approval-operations.md)
**Source:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/operator_command.ts`](../src/operator_command.ts)

## Acceptance criteria

- Deletes only the unattached waiting approval for the normalised email. Returns `cancelled` or `none` at the CLI. The original invitation is still usable on its ordinary terms. An approval already attached to a user is outside this action.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Select the email and cancel"] --> B["See whether a waiting approval was removed"]
```

## Code flow

```mermaid
flowchart TD
  A["BootstrapAdmission.run cancel branch"] --> B["cancelBootstrap requires approval and validates email"]
  B -->|Disabled or invalid email| X["Refuse without deleting"]
  B --> C["Delete matching bootstrap_email row with no user_id"]
  C --> D["writeResult reports cancelled or none"]
```

**Code references:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/operator_command.ts`](../src/operator_command.ts)
