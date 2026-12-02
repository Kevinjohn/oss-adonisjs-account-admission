# US-ACCOUNT-25 — Gate an application route

As an application integrator, I want to require admission before a protected route runs so that only accounts meeting my requirements reach the action.

**Status:** Current
**Access:** Valid credential, active account by default, and every enabled requirement.
**Entry:** Attach `middleware.admission()` to the host route, or use `createAdmissionMiddleware(options)`.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [`src/middleware.ts`](../src/middleware.ts), [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts)

## Acceptance criteria

- Route guard overrides instance defaults and configured guard. It must match Account Kit's name and strategy. `active: false` skips only the active-account check. A matched domain still needs a confirmed address. Missing guard and invalid credentials fail before the route. Unmet admission yields `E_ADMISSION_REQUIRED` with the decision.

## User flow

```mermaid
flowchart TD
  A["Open a protected route"] --> B["Validate the sign-in and enabled requirements"]
  B --> C["Continue only if admitted"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["AdmissionMiddleware.handle"] --> B["Resolve admission and select guard"]
  B --> C["authentication.assertGuard then guard.current"]
  C --> D["AccountAdmission.require calls current"]
  D --> E["Check active option then admission decision"]
  E --> F["Call next on success"]
  B -->|No guard| X["Throw configuration error"]
  C -->|Invalid credential or mismatched guard| Y["Propagate refusal"]
  E -->|Inactive by default| U["Throw E_ACCOUNT_KIT_UNVERIFIED_EMAIL"]
  E -->|Admission unmet| Z["Throw E_ADMISSION_REQUIRED"]
```

**Code references:** [`src/middleware.ts`](../src/middleware.ts), [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts)
