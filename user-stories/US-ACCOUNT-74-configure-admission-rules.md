# US-ACCOUNT-74 — Configure admission rules

As an application integrator, I want to select the conditions accounts must meet so that the host can enforce its own admission policy.

**Status:** Current
**Access:** Application configuration and the Admission provider.
**Entry:** Export `defineConfig(rules)` or `defineConfig(async (app) => rules)` in `config/admission.ts`.
**Documentation:** [Choose requirements](../docs/guide/rules-and-routes.md#choose-requirements)
**Source:** [`src/config.ts`](../src/config.ts), [`providers/admission_provider.ts`](../providers/admission_provider.ts), [`stubs/config/admission.stub`](../stubs/config/admission.stub), [`src/domain.ts`](../src/domain.ts)

## Acceptance criteria

- At least one required rule is necessary. `domains.allowed` is a non-empty list of lowercase ASCII domains with at least two labels of up to 63 characters and total length up to 253. `includeSubdomains` defaults to false. Enable invitation with `{ required: true }` (or `{ required: false }` for optional evidence alongside another required rule) and approval with `{ required: true, authorize: { decide, list } }`; omit a rule to disable it. Both callbacks must return true and receive `context.trx`. The generated approval callbacks both deny. For their arguments and decision ordering, see [decision policy migration](../docs/guide/approval-operations.md#migrate-a-decision-policy). An optional guard factory receives the application and returns a named `session` or `access_tokens` guard with `current(context)`. Its name and strategy must match Kit when it is used. See [observe committed admission changes](US-ACCOUNT-79-observe-admission-changes.md) for the optional `onEvent` callback.

## User flow

```mermaid
flowchart TD
  A["Choose requirements and supply the host approval policies when enabled"] --> B["Resolve Admission"]
  B -->|Valid configuration| C["Use the selected rules"]
  B -->|Invalid configuration| X["Correct the configuration before resolving Admission"]
```

## Code flow

```mermaid
flowchart TD
  A["defineConfig creates config provider"] --> B["AdmissionProvider registers lazy singleton and admission alias"]
  B --> C["Provider boot or service resolution invokes the config provider with the app"]
  C --> D["resolveAdmissionConfig validates requirements and resolves the optional guard, then the provider caches the result"]
  D -->|Provider boot| V["Complete boot without constructing the service"]
  D -->|Singleton resolution| E["Resolve Account Kit and Lucid, then construct and wrap AccountAdmission"]
  D -->|Invalid rules or guard| X["Fail boot or singleton resolution"]
```

**Code references:** [`src/config.ts`](../src/config.ts), [`providers/admission_provider.ts`](../providers/admission_provider.ts), [`stubs/config/admission.stub`](../stubs/config/admission.stub), [`src/domain.ts`](../src/domain.ts)
