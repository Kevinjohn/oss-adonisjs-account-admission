# US-ACCOUNT-51 — Record invitation evidence at acceptance

As an application integrator, I want to record the invitation used at account creation so that the resulting account can satisfy the invitation requirement.

**Status:** Current
**Access:** Host registers the hook in Account Kit. The acceptance callback supplies user, invitation and transaction.
**Entry:** Set `onInvitationAccepted: withInvitationEvidence(next?, { approve? })` in Account Kit configuration.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#record-evidence-and-clean-up-on-deletion)
**Source:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts), [`src/decisions.ts`](../src/decisions.ts)
**Coverage:** [Invitation acceptance and rollback](../tests/admission_invitation_evidence.spec.ts), [committed-class failures before commit](../tests/admission_notifications.spec.ts)

## Acceptance criteria

- The first evidence is retained on subsequent callbacks. A waiting approval is attached only when an operator invitation with no scope matches both bootstrap email and invitation ID. With no admission row, the waiting approval becomes the account's row. If the account already has an admission row with no decision, its approval moves onto that row; a row with a decision keeps it. Either way the exact waiting approval is deleted. On other fallthrough paths, record the first evidence on the user’s row when it is missing, including after moving or discarding the exact waiting approval. On those paths, waiting rows for any address are removed when no matching invitation remains that is unexpired or expired under a minute ago. The optional callback receives the same inputs and runs after Admission's work in the acceptance transaction.
- If acceptance work or the optional callback throws, Account Kit rolls back account creation and Admission's evidence writes; Admission sends no notification. The pinned Account Kit v0.16.0 archive propagates a callback-thrown `E_ACCOUNT_KIT_POST_COMMIT` unchanged even before commit. The candidate transaction implementation wraps that error in `RuntimeException` with the original error as `cause` ([source at the candidate commit](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/a9405ec295f9375bdd28c70644a2abfab6c0794f/src/transaction.ts#L494-L504)). Neither error shape means the transaction committed.
- With `approve: true`, an account with no approval decision is also approved, with the invitation's inviter as the approver, when approval is enabled, the distinct inviter exists, meets every admission requirement and `authorize.decide(inviter, user.id, { trx })` returns true. An operator invitation, deleted or unadmitted inviter, or denied policy leaves it without this approval. A rejected, revoked or approved account keeps its decision. No `admission.approved` event is sent.

## User flow

```mermaid
flowchart TD
  A["Connect the invitation hook"] --> B["A recipient accepts"]
  B --> C["Record the first evidence and attach a matching waiting approval when eligible"]
  C -->|Optional policy permits inviter approval| D["Record the inviter’s approval"]
  C -->|Acceptance fails| X["Recover through the host acceptance flow"]
```

## Code flow

```mermaid
flowchart TD
  A["withInvitationEvidence returns Account Kit callback"] --> B["Read current admission row in supplied trx"]
  B --> C["claimBootstrap looks for the exact unscoped operator invitation"]
  C -->|Matching waiting row and no admission row for this user| A1["Attach waiting approval and evidence to the user"]
  A1 --> E["Invoke next if supplied in the same transaction"]
  C -->|Existing row without a decision| A2["Copy the waiting approval onto the row"]
  A2 --> D
  C -->|No attachment| D["Delete the exact waiting row and stale waiting rows for any address"]
  D --> H["Keep existing evidence or write first evidence"]
  H -->|approve enabled, inviter supplied and no decision| F["approveFromInvitation checks locked inviter admission and policy before approving"]
  H -->|Otherwise| E
  F --> E
  C -->|Database failure| X["Return error to Account Kit for rollback"]
  F -->|Policy or write throws| X
  E -->|Callback fails| X
```

**Code references:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts), [`src/decisions.ts`](../src/decisions.ts), [Account Kit transaction callback](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/a9405ec295f9375bdd28c70644a2abfab6c0794f/src/transaction.ts#L494-L504)
