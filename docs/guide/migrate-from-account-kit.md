# Move from Account Kit's bundled admission

The standalone package uses the same `account_admissions` table. Its generated schema adds
`approval_actor_kind` and row integrity checks. For a fresh database, apply the current generated
migration. For a database that has already applied an earlier standalone or bundled migration, keep its
migration history and add an application migration that reconciles the table with the current
schema.
Use the application's audit history to classify decisions with a null approver ID as either an
operator decision or a user decision whose approver was deleted. The old row alone is ambiguous.
Until a row is reconciled, Admission reads a decision without a decision time or a valid actor
(`approval_actor_kind` `user`, or `operator` with a null approver ID) as no decision: the gate
refuses it, `list` shows it as `pending` once requested, and an approver or operator can decide it
again. Invitation approval leaves it alone.
Upgrade Account Kit and Account Admission together using the pair in
[Getting started](getting-started.md).

1. Replace Account Kit's admission provider with
   `@kevinjohn/adonisjs-account-admission/admission_provider`. Add the new
   `@kevinjohn/adonisjs-account-admission/commands` loader. Keep the normal Account Kit provider
   and command loader for account lifecycle operations.
2. Use `defineConfig` from `@kevinjohn/adonisjs-account-admission` in `config/admission.ts`. Rename
   `domain` to `domains` and `onAdmissionNotification` to `onEvent`. Supply approval policy under
   `approval.authorize`. If policy used the previous callback registry, move it into the config
   or an application-aware config factory.
3. Import the configured service from `@kevinjohn/adonisjs-account-admission/services/main` or
   resolve `admission` from the container. Import the middleware from
   `@kevinjohn/adonisjs-account-admission/middleware/admission` and use a matching Account Kit
   guard. Keep status and request routes reachable before admission.
4. Import and compose `withInvitationEvidence` and `withAdmissionCleanup` from Account Admission
   in Account Kit's configuration if the host uses the relevant lifecycle hooks.
5. Update operations and exception handling using the mapping below.

| Bundled interface                                              | Standalone interface                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------- |
| `account_kit.admission` container binding                      | `admission` or `AccountAdmission`                               |
| `account-kit:admission:install`                                | `node ace configure @kevinjohn/adonisjs-account-admission`      |
| `account-kit:admission:<action>`                               | `admission:<action>`                                            |
| `E_ACCOUNT_KIT_ADMISSION_REQUIRED`                             | `E_ADMISSION_REQUIRED`                                          |
| `E_ACCOUNT_KIT_AUTHORIZATION` from admission list or decisions | `E_ADMISSION_FORBIDDEN`                                         |
| `E_ACCOUNT_KIT_ADMISSION_DECISION`                             | `E_ADMISSION_CONFLICT`                                          |
| `E_ACCOUNT_KIT_BOOTSTRAP_APPROVAL_CHANGED`                     | `E_ADMISSION_CONFLICT` with reason `bootstrap_approval_changed` |
| Admission observer failure after commit                        | `E_ADMISSION_POST_COMMIT`                                       |

Account Kit still owns authentication and credential exceptions. Review the migrated config and
registry, then check that a pending account can read its status and that a protected route still
requires admission. See the [error reference](../reference/admission.md#handle-failures).
