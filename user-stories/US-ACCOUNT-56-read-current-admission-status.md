# US-ACCOUNT-56 — Read my admission status

As a signed-in account holder, I want to see which admission requirements I still need to meet so that I know what to do next.

**Status:** Current
**Access:** Valid sign-in; host status route reachable before admission.
**Entry:** Call `admission.current(input)` using credential context from the request's guard.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#gate-product-routes)
**Source:** [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts), [`src/store.ts`](../src/store.ts)

## Acceptance criteria

See [guard inputs and credential checks](REFERENCE.md#current-credentials).

- Returns `{ account, decision }` under the current-account transaction. The decision includes only required rules and reports admission only when all pass. This read allows an inactive or unadmitted account to see its status when Account Kit accepts the credential.

**Coverage:** [Credential and route tests](../tests/admission_gate.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Open the host status page"] --> B["Verify the current sign-in"]
  B --> C["See which required rules are met"]
  B -->|Refused| X["Handle the refusal without assuming success"]
```

## Code flow

```mermaid
flowchart TD
  A["AccountAdmission.current"] --> B["kit.authentication.withCurrent"]
  B --> C["Load user in supplied trx"]
  C -->|User missing| V["Throw E_ADMISSION_INVALID_SESSION with Kit code"]
  C --> D["decide reads admission state and calls evaluateAdmission"]
  D --> E["Return account and decision after Kit completes the transaction"]
  B -->|Credential or transaction fails| X["Propagate refusal or transaction failure"]
```

**Code references:** [`src/service.ts`](../src/service.ts), [`src/domain.ts`](../src/domain.ts), [`src/store.ts`](../src/store.ts)
