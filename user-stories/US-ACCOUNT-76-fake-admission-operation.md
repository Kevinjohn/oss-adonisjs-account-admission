# US-ACCOUNT-76 — Fake an admission operation in a test

As an application developer, I want to replace a selected Admission service member for one test so that I can check how my application handles a chosen result.

**Status:** Current for application tests
**Access:** A host app with the Admission provider registered. One fake can be active per app.
**Entry:** Import `fakeAdmission` from `@kevinjohn/adonisjs-account-admission/testing` and call `await fakeAdmission(app, overrides)`.
**Documentation:** [Replace a service member during a test](../docs/reference/admission.md#replace-a-service-member-during-a-test)
**Source:** [Testing export](../src/testing/main.ts), [provider](../providers/admission_provider.ts)

## Acceptance criteria

- Supply the application and the partial service members to substitute. Overrides apply when the service member is read inside the scope, including through the default service import, the `AccountAdmission` binding and its `admission` alias.
- Choose the member your caller invokes. The admission middleware calls `require`. An unoverridden method is bound to the proxy, so internal calls through `this` can use overrides. To select a member and see which operations use it, check the [service fake reference](../docs/reference/admission.md#replace-a-service-member-during-a-test).
- A missing provider or a second concurrent fake for the same app raises a runtime exception. Declare an override as an own enumerable property. A replacement hidden on another prototype or as a non-enumerable property raises `InvalidArgumentsException`; members inherited from the real service fall through. `undefined` also falls through. A getter is read when installing the snapshot. Keep tests that share an app sequential during a fake's lifetime.
- A `using` binding restores the original service on scope exit, including failure. Call `restore()` to restore earlier. Subsequent disposal of that handle has no effect.

**Coverage:** [Scoped overrides and delegation](../tests/admission_fakes.spec.ts)

## User flow

```mermaid
flowchart TD
  A["Choose the service operation and the result to exercise"] --> B["Install the replacement for this test"]
  B -->|Missing setup or an active fake| C["Correct the test setup before retrying"]
  B -->|Installed| D["Run the host action and check how it handles the result"]
  D --> E["Restore early or leave the test scope"]
```

## Code flow

Scope covers the provider-backed service's proxy. The application owns the action and assertions.

```mermaid
flowchart TD
  A["fakeAdmission checks for the AdmissionFakes binding"] -->|Missing| X["Throw RuntimeException"]
  A -->|Present| B["Resolve AdmissionFakes and call install"]
  B -->|An active fake exists| X
  B -->|Hidden replacement service member| Y["Throw InvalidArgumentsException"]
  B -->|Available and valid| C["Snapshot own enumerable overrides and return AdmissionFakeScope"]
  C --> D["Caller reads a member through the proxy from AdmissionFakes.wrap"]
  D -->|Defined override for own member| E["Return replacement"]
  D -->|Other member| F["Return original value or bind method to proxy"]
  E --> G["AdmissionFakeScope.restore or Symbol.dispose clears the active overrides"]
  F --> G
```

**Code references:** [Testing entry](../src/testing/main.ts), [proxy and installation](../src/admission_fakes.ts), [restoration](../src/admission_fake_scope.ts), [provider and alias](../providers/admission_provider.ts), [default service](../services/main.ts), [middleware](../src/middleware.ts)
