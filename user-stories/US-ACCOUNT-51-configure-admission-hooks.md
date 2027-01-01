# US-ACCOUNT-51 — Record invitation evidence at acceptance

As an application integrator, I want to record the invitation used at account creation so that the resulting account can satisfy the invitation requirement.

**Status:** Current
**Access:** The host enables Account Kit invitations and registers the hook. Kit supplies user, invitation and transaction on acceptance.
**Entry:** In Account Kit configuration, set `onInvitationAccepted` to `withInvitationEvidence(next?, { approve? })` or use the options-only overload `withInvitationEvidence({ approve? })`.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#record-evidence-and-clean-up-on-deletion)
**Source:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts), [`src/decisions.ts`](../src/decisions.ts)
**Coverage:** [Invitation acceptance and rollback](../tests/admission_invitation_evidence.spec.ts), [bootstrap attachment](../tests/admission_bootstrap.spec.ts)

## Acceptance criteria

- The first evidence is retained on subsequent callbacks. Evidence from any scope may satisfy the application-wide invitation requirement and stays on the account until deletion. When Account Kit consumes multiple invitations at once, it applies the unscoped invitation first, then the remaining invitations in ascending scope order.
- A waiting approval attaches only for an unscoped operator invitation matching both bootstrap email and invitation ID. With no admission row, the waiting row becomes the account's row with its approval and new evidence. If a row already exists, a null approval status allows the waiting decision to be copied. An existing approval status stays in place. The matching waiting row is then deleted.
- When a waiting row does not become the account's row, record evidence if missing and [sweep stale waiting approvals](REFERENCE.md#bootstrap-waiting-approvals) after any inviter approval check. The optional callback receives the same inputs and runs after Admission's work in the acceptance transaction.
- If acceptance work or the optional callback throws, Account Kit rolls back account creation and Admission's evidence writes; Admission sends no notification. When the callback throws a committed-class error such as `E_ACCOUNT_KIT_POST_COMMIT` before commit, Account Kit 0.19.0 wraps it in `RuntimeException` with the original error as `cause` ([source at v0.19.0](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/v0.19.0/src/transaction.ts#L494-L504)). The wrapped error does not mean the transaction committed.
- `approve` defaults to `false`. With `approve: true` and the Admission provider registered, an account with no approval decision is also approved, with the invitation's inviter as the approver, when approval is enabled, the distinct inviter exists, meets every required admission rule and `authorize.decide(inviter, user.id, { trx, scope: invitation.scope })` returns true. The invitation scope is passed to the policy, including `null` for a global invitation. The resulting approval remains account-wide. An operator invitation, deleted or unadmitted inviter, or denied policy leaves it without this approval. The hook also preserves a stored approval status with incomplete provenance. Account Kit locks the inviters it finds before consuming the invitations. On PostgreSQL, someone who first invites the address while acceptance runs can still cause a deadlock, which aborts acceptance and can be retried. No `admission.approved` event is sent.

## User flow

```mermaid
flowchart TD
  A["Connect the invitation hook"] --> B["A recipient accepts"]
  B --> C["Record the first evidence and attach a matching waiting approval when eligible"]
  C -->|Automatic approval enabled and policy permits the invitation scope| D["Record the inviter’s approval"]
  C -->|No automatic approval| E["Continue with the recorded evidence"]
  D --> E
  E -->|Acceptance commits| F["Account Kit completes acceptance"]
  E -->|Acceptance fails| X["Recover through the host acceptance flow"]
```

## Code flow

The code flow starts at the callback shared by [Kit invitation-link acceptance](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/v0.19.0/src/invitations.ts) and [Kit’s confirmed-email matching](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/v0.19.0/src/invitation_match.ts).

```mermaid
flowchart TD
  A["Kit applyInvitations invokes the withInvitationEvidence callback for each consumed invitation in scope order"] --> B["readAdmissionRow reads the account’s existing record in trx"]
  B --> C["claimBootstrap looks for the exact unscoped operator invitation"]
  C -->|Matching waiting row and no admission row for this user| A1["Attach waiting approval and evidence to the user"]
  A1 --> E["Invoke next if supplied in the same transaction"]
  C -->|Existing row and unscoped operator invitation| A2["Copy matching approval only if approval_status is null, then delete the exact waiting row"]
  A2 --> H
  C -->|Other fallthrough| H["Keep existing evidence or upsert first evidence"]
  H -->|approve enabled, inviter supplied and no stored status| F["approveFromInvitation validates scope, checks the locked inviter and calls authorize.decide with trx and invitation scope"]
  H -->|Otherwise| S["deleteStaleBootstrapApprovals"]
  F -->|Ineligible or denied| S
  F -->|Allowed| T["applyTransition records account-wide approval"]
  T --> S
  T -->|Write fails| X
  S --> E
  C -->|Database failure| X["Propagate failure to Account Kit for rollback"]
  F -->|Invalid scope or policy throws| X
  E -->|Callback fails| X
  E -->|Callback completes| Y["Return to Account Kit to complete acceptance"]
```

**Code references:** [Scope validation and context](../src/domain.ts), [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts), [`src/decisions.ts`](../src/decisions.ts), [Account Kit transaction callback](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/v0.19.0/src/transaction.ts#L494-L504)
