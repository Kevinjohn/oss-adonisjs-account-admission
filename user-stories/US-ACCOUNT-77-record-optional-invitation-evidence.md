# US-ACCOUNT-77 — Record optional invitation evidence

As an application integrator or operator, I want to enable optional invitation evidence alongside another required rule so that I can retain invitation history alongside my admission policy.

**Status:** Current
**Access:** Application configuration and at least one required rule. A trusted shell is needed for an operator grant.
**Entry:** Configure `invitation: { required: false }` with at least one required rule in `config/admission.ts`. Record evidence through the acceptance hook or the [operator evidence grant](US-ACCOUNT-48-grant-admission-invitation-evidence.md).
**Documentation:** [Optional invitation evidence](../docs/guide/rules-and-routes.md#optional-invitation-evidence)
**Source:** [`src/config.ts`](../src/config.ts), [`src/domain.ts`](../src/domain.ts), [`src/operator.ts`](../src/operator.ts), [`src/operator_command.ts`](../src/operator_command.ts), [`commands/grant_invitation.ts`](../commands/grant_invitation.ts)

## Acceptance criteria

- `defineConfig` accepts `invitation: { required: false }` when paired with at least one required rule (`domains` or `approval`), and rejects `invitation: { required: false }` on its own with `InvalidArgumentsException`.
- With `invitation: { required: false }`, `evaluateAdmission` does not gate admission on invitation evidence and omits `requirements.invitation` from `AdmissionDecision`. `admission.current(input)` reports the decision after credential validation. `admission.require(input)` enforces it. `admission.record(userId)` and `admission.list(...)` still report stored invitation evidence.
- With `invitation: { required: false }`, `admission.operator.grantInvitation` and `admission:grant-invitation` record optional operator evidence (`source: 'operator'`), offer `admission.invitation_granted` to the configured observer after commit, and still reject duplicate evidence with `E_ADMISSION_INVITATION_ALREADY_RECORDED`.
- When `invitation` is omitted from `config/admission.ts`, `admission.operator.grantInvitation` throws `E_ADMISSION_INVITATION_DISABLED` (an `InvalidArgumentsException`) and `admission:grant-invitation` exits `1` with one stderr line stating that the installation does not use invitation evidence and directing operators to enable `invitation` in `config/admission.ts`, or to run `admission:approve` when approval is enabled.
- Evidence recorded by the acceptance hook follows [US-ACCOUNT-51](US-ACCOUNT-51-configure-admission-hooks.md). That hook can still write evidence when the invitation rule is omitted. The disabled-rule refusal applies to the operator grant.

## User flow

```mermaid
flowchart TD
  A["Configure config/admission.ts"] --> B{"How is invitation set?"}
  B -->|"required: true"| C["Gate admission on invitation evidence; grant-invitation allowed"]
  B -->|"required: false + another required rule"| D["Do not gate on invitation; record optional evidence via hook or grant-invitation"]
  B -->|"omitted"| E["Acceptance hook can still write history; operator grant gives setup or approval guidance"]
  B -->|"required: false alone"| F["Set another required rule before using optional evidence"]
```

## Code flow

The operator grant joins [the shared evidence grant](US-ACCOUNT-48-grant-admission-invitation-evidence.md#code-flow) after the configuration check. The hook joins [invitation acceptance](US-ACCOUNT-51-configure-admission-hooks.md#code-flow).

```mermaid
flowchart TD
  A["resolveAdmissionConfig"] --> B["Validate invitation: { required: boolean } and at least one required rule"]
  B -->|Optional evidence is the only rule| X["Throw InvalidArgumentsException"]
  B -->|Valid rules| V["Use resolved configuration"]
  C0["Host calls current or require with trusted credential input"] --> C1["current validates through Account Kit withCurrent"]
  C1 -->|Refused| X1["Propagate credential refusal"]
  C1 -->|Accepted| C["evaluateAdmission applies required rules and omits optional invitation evidence"]
  C -->|current| C2["Return account and decision, including unmet rules"]
  C -->|require| C3["Enforce active status by default and the admission decision"]
  C3 -->|Refused| X2["Throw unverified email or admission required"]
  C3 -->|Accepted| C2
  A1["GrantInvitationEvidence.run or admission.operator.grantInvitation"] --> D["grantOperatorInvitation checks resolved invitation configuration"]
  D -->|"config.invitation present"| E["Enter the shared operator grant flow"]
  D -->|"config.invitation is null"| F["Throw E_ADMISSION_INVITATION_DISABLED"]
  F -->|Ace entry| G["completeOperatorCommand logs E_ADMISSION_INVITATION_DISABLED and its message on stderr and exits 1"]
  H["withInvitationEvidence receives the Kit acceptance callback"] --> I["Enter the invitation acceptance flow regardless of invitation configuration"]
```

**Code references:** [Status and gate](../src/service.ts), [Acceptance hook](../src/hooks.ts), [`src/config.ts`](../src/config.ts), [`src/domain.ts`](../src/domain.ts), [`src/operator.ts`](../src/operator.ts), [`src/operator_command.ts`](../src/operator_command.ts), [`src/types.ts`](../src/types.ts), [`commands/grant_invitation.ts`](../commands/grant_invitation.ts)
