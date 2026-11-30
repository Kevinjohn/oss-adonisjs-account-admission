# US-ACCOUNT-74 — Configure admission rules

As an application integrator, I want to select the conditions accounts must meet so that the host can enforce its own admission policy.

**Status:** Current
**Access:** Application configuration and the Admission provider.
**Entry:** Export `defineConfig(rules)` or `defineConfig(async (app) => rules)` in `config/admission.ts`.
**Documentation:** [Account Admission guide](../README.md#install-and-configure)
**Source:** [`src/config.ts`](../src/config.ts), [`providers/admission_provider.ts`](../providers/admission_provider.ts), [`stubs/config/admission.stub`](../stubs/config/admission.stub), [`src/domain.ts`](../src/domain.ts)

## Acceptance criteria

- At least one requirement is necessary. `domains.allowed` is a non-empty list of lowercase ASCII domains with labels up to 63 characters and total length up to 253. `includeSubdomains` defaults to false. Enable invitation with `{ required: true }` and approval with `{ required: true, authorize: { decide, list } }`; omit a rule to disable it. Both callbacks must return true and receive `context.trx`. The generated approval callbacks both deny. An optional guard factory and `onEvent` observer can be supplied.

## User flow

```mermaid
flowchart TD
  A["Choose requirements and host callbacks"] --> B["Boot and resolve Admission"]
  B --> C["Correct invalid configuration or use the selected rules"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["defineConfig creates config provider"] --> B["AdmissionProvider resolves config once with host app"]
  B --> C["resolveAdmissionConfig validates requirements and resolves guard factory"]
  C --> D["Construct AccountAdmission singleton and alias admission"]
  C -->|Invalid rules or guard| X["Reject service resolution"]
```

**Code references:** [`src/config.ts`](../src/config.ts), [`providers/admission_provider.ts`](../providers/admission_provider.ts), [`stubs/config/admission.stub`](../stubs/config/admission.stub), [`src/domain.ts`](../src/domain.ts)
