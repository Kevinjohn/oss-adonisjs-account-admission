# US-ACCOUNT-77 — Record optional invitation evidence

As an application integrator or operator, I want to enable optional invitation evidence alongside another required rule so that invitation history can be recorded without gating admission on it, while installations that omit `invitation` refuse `admission:grant-invitation` with clear guidance.

**Status:** Current
**Access:** Application configuration (`config/admission.ts`) and trusted shell (`admission:grant-invitation`).
**Entry:** Configure `invitation: { required: false }` with at least one required rule in `config/admission.ts`, or run `node ace admission:grant-invitation <email> [--role <role>]`.
**Documentation:** [Optional invitation evidence](../docs/guide/rules-and-routes.md#optional-invitation-evidence)
**Source:** [`src/config.ts`](../src/config.ts), [`src/domain.ts`](../src/domain.ts), [`src/operator.ts`](../src/operator.ts), [`src/operator_command.ts`](../src/operator_command.ts), [`commands/grant_invitation.ts`](../commands/grant_invitation.ts)

## Acceptance criteria

- `defineConfig` accepts `invitation: { required: false }` when paired with at least one required rule (`domains` or `approval`), and rejects `invitation: { required: false }` on its own with `InvalidArgumentsException`.
- With `invitation: { required: false }`, `evaluateAdmission` does not gate admission on invitation evidence and omits `requirements.invitation` from `AdmissionDecision`, while `admission.record(userId)` and `admission.list(...)` still report stored invitation evidence.
- With `invitation: { required: false }`, `admission.operator.grantInvitation` and `admission:grant-invitation` record optional operator evidence (`source: 'operator'`), emit `admission.invitation_granted`, and still reject duplicate evidence with `E_ADMISSION_CONFLICT`.
- When `invitation` is omitted from `config/admission.ts`, `admission.operator.grantInvitation` throws `E_ADMISSION_INVITATION_DISABLED` (an `InvalidArgumentsException`) and `admission:grant-invitation` exits `1` with one stderr line stating that the installation does not use invitation evidence and directing operators to `admission:approve`.
- Applications using `invitation: { required: true }` behave unchanged.

## User flow

```mermaid
flowchart TD
  A["Configure config/admission.ts"] --> B{"How is invitation set?"}
  B -->|"required: true"| C["Gate admission on invitation evidence; grant-invitation allowed"]
  B -->|"required: false + another required rule"| D["Do not gate on invitation; record optional evidence via hook or grant-invitation"]
  B -->|"omitted"| E["Invitation evidence disabled; grant-invitation refuses and points to admission:approve"]
```

## Code flow

```mermaid
flowchart TD
  A["resolveAdmissionConfig"] --> B["Validate invitation: { required: boolean } and at least one required rule"]
  B --> C["evaluateAdmission checks config.invitation?.required"]
  B --> D["GrantInvitationEvidence.run -> grantOperatorInvitation"]
  D -->|"config.invitation present"| E["Record operator evidence and emit admission.invitation_granted"]
  D -->|"config.invitation is null"| F["Throw E_ADMISSION_INVITATION_DISABLED"]
  F --> G["completeOperatorCommand logs E_ADMISSION_INVITATION_DISABLED and its message on stderr and exits 1"]
```

**Code references:** [`src/config.ts`](../src/config.ts), [`src/domain.ts`](../src/domain.ts), [`src/operator.ts`](../src/operator.ts), [`src/operator_command.ts`](../src/operator_command.ts), [`src/types.ts`](../src/types.ts), [`commands/grant_invitation.ts`](../commands/grant_invitation.ts)
