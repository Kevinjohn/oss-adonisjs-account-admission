# US-ACCOUNT-46 — Bootstrap an invitation with approval

As an application operator, I want to issue a link with approval waiting for the account it creates so that I can onboard the first approver.

**Status:** Operator
**Access:** Trusted shell, approval enabled and Account Kit invitations enabled for issuance.
**Entry:** With the [command registered in Ace](US-ACCOUNT-78-exclude-admission-commands.md), run `admission:bootstrap <email> [--role <role>]`. Trusted server code can call `admission.operator.bootstrap({ email, role })`.
**Documentation:** [Bootstrap the first administrator](../docs/recipes/bootstrap-first-administrator.md), [trusted shell](../docs/guide/approval-operations.md#trusted-shell)
**Source:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/hooks.ts`](../src/hooks.ts), [`src/operator_command.ts`](../src/operator_command.ts)
**Coverage:** [Waiting approvals and acceptance](../tests/admission_bootstrap.spec.ts), [Ace issuance and faults](../tests/admission_bootstrap_command.spec.ts), [exact peer input limits](../tests/admission_kit_limits.spec.ts)

## Acceptance criteria

- Supply an email and a role of 1–64 characters. In Ace, omitting `--role` defaults to `owner`. Direct calls to `admission.operator.bootstrap` must supply `role`. A later bootstrap replaces the pending pair. The trusted shell can issue it with the generated list and decision policies, which deny application requests until the host supplies its own policies.
- The Ace JSON result includes the invitation ID, email, role, expiry, `approvalState: 'waiting'` and `approval: 'approved'`. An available link is printed with a bearer-link warning. A committed Kit issuance fault appears in the result and makes Ace exit nonzero. If the exact waiting row is gone when the primary is checked after issuance, `E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED` prevents printing the result and keeps any Kit issuance fault as its `cause`.
- Configure `withInvitationEvidence()` so accepting the matching invitation can attach the waiting approval. The command prints a reminder about the hook. Other required rules still apply.
- If the account accepted without the hook, confirm the account exists and [approve it from the shell](US-ACCOUNT-49-approve-admission-as-operator.md). If invitation evidence is required, verify the original acceptance and [record the missing evidence](US-ACCOUNT-48-grant-admission-invitation-evidence.md). See the [recipe’s recovery steps](../docs/recipes/bootstrap-first-administrator.md#confirm-admission).

See [shared inputs, transitions and error boundaries](REFERENCE.md#approval-transitions-and-observers).

## User flow

```mermaid
flowchart TD
  A["Enter the recipient and role in the trusted shell"] --> B["Issue the link and waiting approval together"]
  B -->|Link returned| C["Share the printed link securely"]
  C --> C1["The recipient accepts the invitation"]
  C1 -->|Acceptance used the configured hook| C2["Confirm the saved approval and any other required rules"]
  C1 -->|Accepted without the hook| C3["Confirm the account and recover approval and any required evidence from the shell"]
  B -->|Refused| X["Resolve the refusal before sharing a link"]
  B -->|Committed follow-up fault| Y["Read the issuance result and its fault"]
  Y -->|Usable link returned| C
```

## Code flow

```mermaid
flowchart TD
  A["BootstrapAdmission.run uses --role, default owner"] --> V["bootstrapOperatorInvitation requires approval and validates email and role"]
  A2["Direct admission.operator.bootstrap supplies email and role"] --> V
  V -->|Invalid input or disabled approval| N["Refuse before issuing"]
  V --> B["Call kit.operator.invite in print mode"]
  B -->|Issuance refused| N
  B --> C["onIssuedTransaction sweeps stale rows, replaces the address’s waiting row and stores the issued invitation ID"]
  C --> D["readBootstrapWaiting confirms the exact waiting row on the primary after commit"]
  D -->|Matching row| R["Return OperatorInviteResult"]
  R -->|Ace entry| E["writeBootstrapResult prints result with approvalState waiting, warning if a URL is present, and the waiting-approval notice"]
  D -->|No matching row| X["Throw E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED before printing the URL"]
  E -->|Follow-up fault| Y["Report committed issuance and exit nonzero"]
```

When the link is used, continue at the [invitation acceptance hook](US-ACCOUNT-51-configure-admission-hooks.md#code-flow).

**Code references:** [`commands/bootstrap.ts`](../commands/bootstrap.ts), [`src/operator.ts`](../src/operator.ts), [`src/hooks.ts`](../src/hooks.ts), [`src/operator_command.ts`](../src/operator_command.ts)
