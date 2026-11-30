# Operate the approval queue

## Application routes

A signed-in active account can ask for review with `admission.request(input)`. The service records
the first request timestamp. An initial undecided request emits `admission.requested` after commit.
Repeated requests keep the original timestamp.

Use `admission.list({ actorId, status, cursor, limit })` from an owner or approver route with a
host-derived actor ID. The package checks the actor's admission and calls
`authorize.list(actor, { trx })`. `status: 'pending'` lists requested accounts with no decision.
Omit `status` for records of all states. `limit` defaults to 25 and accepts 1–100. Pass
`nextCursor` back unchanged for the next page. A null cursor ends pagination.

Call `approve`, `reject` or `revoke` with `{ actorId, userId }`. The service checks the actor and
calls `authorize.decide(actor, subject, { trx })` before the write. Read through the supplied
transaction in both policy callbacks. Revoking approval affects later admission checks and
preserves the account's existing credentials.

| Action  | Allowed starting state       | Result   |
| ------- | ---------------------------- | -------- |
| Approve | Pending, rejected or revoked | Approved |
| Reject  | Pending                      | Rejected |
| Revoke  | Approved                     | Revoked  |

Pending means no decision has been recorded. An invalid transition raises
`E_ADMISSION_CONFLICT`. Neither approving an account nor operator bootstrap satisfies any other
configured requirement by itself.

## Trusted shell

| Ace command                                          | Effect                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `admission:approve <email>`                          | Approve an existing account.                                                                |
| `admission:revoke <email>`                           | Revoke an existing approval.                                                                |
| `admission:grant-invitation <email> [--role <role>]` | Record invitation evidence for an account without it. The optional role is historical data. |
| `admission:bootstrap <email> --role <role>`          | Issue an invitation link and its waiting approval together.                                 |
| `admission:bootstrap <email> --cancel`               | Remove the waiting approval for that address. The invitation itself remains.                |

Run these commands from a trusted shell. They use the operator service and do not use the
application's approval-authorisation callbacks. Approve, revoke and bootstrap require approval to
be enabled. Bootstrap also uses Account Kit's invitation capability. The grant command requires
the invitation requirement to be enabled.

Bootstrap prints a secret invitation link. Share it through a trusted channel. A later bootstrap
replaces the pending pair. With the [invitation acceptance hook](rules-and-routes.md#record-evidence-and-clean-up-on-deletion)
installed, the matching invitation can attach its waiting approval on acceptance. Cancelling
bootstrap leaves the invitation usable on its ordinary terms.

After a committed failure, inspect the stored record before retrying. See
[error and recovery semantics](../reference/admission.md#handle-failures).
