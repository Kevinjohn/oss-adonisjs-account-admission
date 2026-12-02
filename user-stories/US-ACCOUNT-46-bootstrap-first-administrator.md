# US-ACCOUNT-46 — Bootstrap an invitation with approval

As an application operator, I want to issue a link with approval waiting for the account it creates so that I can onboard the first approver.

**Status:** Operator
**Access:** Trusted shell, approval enabled and Account Kit invitations enabled for issuance.
**Entry:** Run `admission:bootstrap <email> [--role <role>]`.
**Documentation:** [Account Admission guide](../docs/guide/approval-operations.md)
**Source:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/hooks.ts`](../src/hooks.ts), [`src/operator_command.ts`](../src/operator_command.ts)

## Acceptance criteria

- Supply an email and optionally a role of 1–64 characters; the role defaults to `owner`. A later bootstrap replaces the pending pair. When issuance returns a link, the command prints it with a bearer-link warning; a committed follow-up fault is reported separately. A replaced or cancelled waiting approval raises a conflict before the link is printed. Configure `withInvitationEvidence` so the matching invitation ID can claim the waiting approval when accepted. Other enabled requirements still apply.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Enter the recipient and role in the trusted shell"] --> B["Issue the link and waiting approval together"]
  B --> C["Share the printed link securely or resolve the refusal"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["BootstrapAdmission.run"] --> B["bootstrapOperatorInvitation calls kit.operator.invite in print mode"]
  B --> C["onIssuedTransaction replaces waiting approval for the same email with the issued invitation ID"]
  C --> D["Confirm matching waiting row after commit"]
  D --> E["writeBootstrapResult prints link and reports any committed fault"]
  D -->|No matching row| X["Throw E_ADMISSION_CONFLICT before printing the URL"]
  E -->|Follow-up fault| Y["Report committed issuance and exit nonzero"]
```

**Code references:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/hooks.ts`](../src/hooks.ts), [`src/operator_command.ts`](../src/operator_command.ts)
