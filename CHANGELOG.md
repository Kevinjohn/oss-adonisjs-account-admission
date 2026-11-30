# Changelog

## Unreleased

- Authorize approval decisions before loading the target account. For denied actors, approve, reject
  and revoke return the same refusal for any target. **Configuration change:** update
  `approval.authorize.decide(actor, userId, { trx })` callbacks to accept the requested user ID
  in place of the loaded subject account.
- Allow application code to pass a `current` credential verifier to approve, reject, revoke and list.
  The verifier runs in the operation's transaction and must return the actor's user ID.

## 0.2.0 - 2026-11-30

- Bump `@kevinjohn/adonisjs-account-kit` compatibility to `0.12.0`.
- Normalize mixed-case email addresses in `extractEmailDomain()` so `evaluateAdmission()` handles
  custom adapters that preserve email casing.
- Add a commented `guard` example to `stubs/config/admission.stub` for `middleware.admission()`.
- Add `test:built-exports` and `test:consumer` package scripts, release and compatibility workflows,
  and repository community files.
- Add scoped `fakeAdmission` test fakes via `@kevinjohn/adonisjs-account-admission/testing` with
  `using` / `restore()` support across the default service export, container bindings, and
  admission middleware.

## 0.1.0 - 2026-11-29

- Extract admission into a companion package for Account Kit. Existing admission records retain
  their schema. Replace the old provider and commands, resolve admission through the new service,
  and migrate the configuration and error handling as described in the README.
- Export `AdmissionNotification` and `AdmissionCommandName` from `./types`. The notification
  callback in the admission config is `onEvent`.
- Register opt-in admission middleware in standard kernels and prompt for a verified Lucid
  migration directory when an interactive install has several safe choices.
- Use the published Account Kit 0.11.0 extraction release.
