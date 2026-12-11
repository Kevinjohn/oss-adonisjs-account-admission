# US-ACCOUNT-58 — Check email-domain eligibility

As an application integrator, I want to check a proposed address against the domain rule so that I can guide the applicant before confirmation.

**Status:** Current
**Access:** Host code uses `eligibleDomain` for a domain-only indication.
**Entry:** Call `admission.eligibleDomain(email)`.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts)
**Coverage:** [Domain eligibility tests](../tests/admission_decision.spec.ts)

## Acceptance criteria

- Returns true if domain gating is disabled. Otherwise the input must be a string and valid after trimming and lowercasing. The resulting address has 3–254 characters, exactly one `@`, text on both sides, and no whitespace. Invalid addresses return false. The normalised domain must match an allowed entry exactly or match on a subdomain boundary when enabled. The route gate still requires stored confirmation when a domain requirement is enabled.

## User flow

```mermaid
flowchart TD
  A["Enter a proposed address"] --> B["Check its domain against policy"]
  B --> C["Show eligibility guidance"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.eligibleDomain"] --> B{"Domain rule enabled?"}
  B -->|No| C["Return true"]
  B -->|Yes| S{"String input?"}
  S -->|No| X
  S -->|Yes| D["Normalise input, then extractEmailDomain checks the address"]
  D -->|Invalid address| X["Return false"]
  D -->|Valid address| E["Return isDomainAllowed result"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts)
