# Account Admission user stories

This catalogue covers 24 actions at reviewed main revision [`a6c6611b11ebe261475268a5a6de36935dc91993`](https://github.com/Kevinjohn/oss-adonisjs-account-admission/tree/a6c6611b11ebe261475268a5a6de36935dc91993). The release at that review was Account Admission v0.10.4 with [Account Kit v0.17.4](https://github.com/Kevinjohn/oss-adonisjs-account-kit/tree/2de2db24364ef5bbbd4acd5e842b28fece2358d6). All stories carry forward from the previous source review at `cb3d97ba8afdb551047f8aa8596a4f6feb02c587` in [PR #107](https://github.com/Kevinjohn/oss-adonisjs-account-admission/pull/107) and the earlier full reconciliation at `920b927` in [PR #99](https://github.com/Kevinjohn/oss-adonisjs-account-admission/pull/99), including the original IDs for actions moved from Account Kit.

| Story                                                                 | Action                                           | Status                        |
| --------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------- |
| [US-ACCOUNT-24](US-ACCOUNT-24-request-admission.md)                   | Request admission                                | Current                       |
| [US-ACCOUNT-25](US-ACCOUNT-25-gate-application-route.md)              | Gate an application route                        | Current                       |
| [US-ACCOUNT-26](US-ACCOUNT-26-decide-admission.md)                    | Approve an account                               | Current                       |
| [US-ACCOUNT-27](US-ACCOUNT-27-revoke-admission.md)                    | Revoke approval                                  | Current                       |
| [US-ACCOUNT-28](US-ACCOUNT-28-install-admission.md)                   | Install Account Admission                        | Operator                      |
| [US-ACCOUNT-45](US-ACCOUNT-45-list-admission-records.md)              | List admission records                           | Current                       |
| [US-ACCOUNT-46](US-ACCOUNT-46-bootstrap-first-administrator.md)       | Bootstrap an invitation with approval            | Operator                      |
| [US-ACCOUNT-47](US-ACCOUNT-47-cancel-admission-bootstrap.md)          | Cancel a waiting bootstrap approval              | Operator                      |
| [US-ACCOUNT-48](US-ACCOUNT-48-grant-admission-invitation-evidence.md) | Grant invitation evidence                        | Operator                      |
| [US-ACCOUNT-49](US-ACCOUNT-49-approve-admission-as-operator.md)       | Approve an account from the shell                | Operator                      |
| [US-ACCOUNT-50](US-ACCOUNT-50-revoke-admission-as-operator.md)        | Revoke approval from the shell                   | Operator                      |
| [US-ACCOUNT-51](US-ACCOUNT-51-configure-admission-hooks.md)           | Record invitation evidence at acceptance         | Current                       |
| [US-ACCOUNT-56](US-ACCOUNT-56-read-current-admission-status.md)       | Read my admission status                         | Current                       |
| [US-ACCOUNT-57](US-ACCOUNT-57-check-admission-record.md)              | Read an admission record                         | Current                       |
| [US-ACCOUNT-58](US-ACCOUNT-58-check-domain-eligibility.md)            | Check email-domain eligibility                   | Current                       |
| [US-ACCOUNT-72](US-ACCOUNT-72-reject-admission.md)                    | Reject an approval request                       | Current                       |
| [US-ACCOUNT-73](US-ACCOUNT-73-remove-admission-state-on-deletion.md)  | Remove admission state on account deletion       | Current                       |
| [US-ACCOUNT-74](US-ACCOUNT-74-configure-admission-rules.md)           | Configure admission rules                        | Current                       |
| [US-ACCOUNT-75](US-ACCOUNT-75-check-account-admission.md)             | Check whether an account is admitted             | Current                       |
| [US-ACCOUNT-76](US-ACCOUNT-76-fake-admission-operation.md)            | Fake an admission operation in a test            | Current for application tests |
| [US-ACCOUNT-77](US-ACCOUNT-77-record-optional-invitation-evidence.md) | Record optional invitation evidence              | Current                       |
| [US-ACCOUNT-78](US-ACCOUNT-78-exclude-admission-commands.md)          | Exclude Admission commands                       | Current                       |
| [US-ACCOUNT-79](US-ACCOUNT-79-observe-admission-changes.md)           | Observe committed admission changes              | Current                       |
| [US-ACCOUNT-80](US-ACCOUNT-80-migrate-bundled-admission.md)           | Move bundled admission to the standalone package | Operator                      |

[Coverage](COVERAGE.md) · [Reference](REFERENCE.md) · [Gaps](GAPS.md) · [Template](TEMPLATE.md)
