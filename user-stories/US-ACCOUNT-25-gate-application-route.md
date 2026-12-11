# US-ACCOUNT-25 — Gate an application route

As an application integrator, I want to require admission before a protected route runs so that only accounts meeting my requirements reach the action.

**Status:** Current
**Access:** Valid credential, active account by default, and every required rule.
**Entry:** Attach `middleware.admission()` to the host route, or use `createAdmissionMiddleware(options)`.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [`src/middleware.ts`](../src/middleware.ts), [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts)

## Acceptance criteria

See [guard inputs and credential checks](REFERENCE.md#current-credentials).

- The route’s `guard` and `active` options override instance defaults. The configured guard is the final guard fallback. It must match Account Kit's name and strategy. `active: false` skips only the active-account check. A matched domain still needs a confirmed address. Missing guard and invalid credentials fail before the route. Unmet admission yields `E_ADMISSION_REQUIRED` with the decision. The direct `admission.require(input, { active? })` service entry returns the current account and decision on success.

**Coverage:** [Credential and route tests](../tests/admission_gate.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Open a protected route"] --> B["Validate the sign-in and required rules"]
  B --> C["Continue only if admitted"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  Q["Host calls AccountAdmission.require with guard input and optional active flag"] --> D
  A["AdmissionMiddleware.handle"] --> B["Resolve admission and select guard"]
  B --> C["authentication.assertGuard then guard.current"]
  C --> D["AccountAdmission.require calls current"]
  D --> E["After current commits, check active option then the evaluated admission decision"]
  E --> F["Return the account and decision"]
  F -->|Middleware entry| L["Call next"]
  D -->|Credential or account lookup refused| Y
  B -->|No guard| X["Throw RuntimeException"]
  C -->|Invalid credential or mismatched guard| Y["Propagate refusal"]
  E -->|Inactive by default| U["Throw E_ADMISSION_UNVERIFIED_EMAIL with Kit code"]
  E -->|Admission unmet| Z["Throw E_ADMISSION_REQUIRED"]
```

**Code references:** [`src/middleware.ts`](../src/middleware.ts), [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts)
