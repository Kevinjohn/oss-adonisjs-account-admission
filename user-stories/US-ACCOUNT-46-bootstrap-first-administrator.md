# US-ACCOUNT-46 — Bootstrap an invitation with approval

As an application operator, I want to issue a link with approval waiting for the account it creates so that I can onboard the first approver.

**Status:** Operator
**Access:** Trusted shell, approval enabled and Account Kit invitations enabled for issuance.
**Entry:** With the [command registered in Ace](US-ACCOUNT-78-exclude-admission-commands.md), run `admission:bootstrap <email> [--role <role>]`. Trusted server code can call `admission.operator.bootstrap({ email, role })`.
**Documentation:** [Account Admission guide](../docs/guide/approval-operations.md)
**Source:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/hooks.ts`](../src/hooks.ts), [`src/operator_command.ts`](../src/operator_command.ts)

## Acceptance criteria

- Supply an email and a role of 1–64 characters. In Ace, omitting `--role` defaults to `owner`. Direct calls to `admission.operator.bootstrap` must supply `role`. A later bootstrap replaces the pending pair. When issuance returns a link, the command prints it with a bearer-link warning; a committed follow-up fault is reported separately. The printed result carries `approvalState: 'waiting'` alongside `approval: 'approved'`, and stderr notes that the approval attaches when the account accepts this invitation through `withInvitationEvidence()`; otherwise run `admission:approve <email>`. A replaced or cancelled waiting approval raises a conflict before the link is printed. Configure `withInvitationEvidence` so the matching invitation ID can claim the waiting approval when accepted. Other enabled requirements still apply.

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Enter the recipient and role in the trusted shell"] --> B["Issue the link and waiting approval together"]
  B -->|Link returned| C["Share the printed link securely"]
  B -->|Refused| X["Resolve the refusal before sharing a link"]
  B -->|Committed follow-up fault| Y["Read the issuance result and its fault"]
```

## Code flow

```mermaid
flowchart TD
  A["BootstrapAdmission.run uses --role, default owner"] --> V["bootstrapOperatorInvitation requires approval and validates email and role"]
  A2["Direct admission.operator.bootstrap supplies email and role"] --> V
  V -->|Invalid input or disabled approval| N["Refuse before issuing"]
  V --> B["Call kit.operator.invite in print mode"]
  B -->|Issuance refused| N
  B --> C["onIssuedTransaction replaces waiting approval for the same email with the issued invitation ID"]
  C --> D["Confirm matching waiting row after commit"]
  D -->|Matching row| R["Return OperatorInviteResult"]
  R -->|Ace entry| E["writeBootstrapResult prints result with approvalState waiting, warning if a URL is present, and the waiting-approval notice"]
  D -->|No matching row| X["Throw E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED before printing the URL"]
  E -->|Follow-up fault| Y["Report committed issuance and exit nonzero"]
```

**Code references:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/hooks.ts`](../src/hooks.ts), [`src/operator_command.ts`](../src/operator_command.ts)
