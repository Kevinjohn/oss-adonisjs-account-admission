# US-ACCOUNT-51 — Record invitation evidence at acceptance

As an application integrator, I want to record the invitation used at account creation so that the resulting account can satisfy the invitation requirement.

**Status:** Current
**Access:** Host registers the hook in Account Kit. The acceptance callback supplies user, invitation and transaction.
**Entry:** Set `onInvitationAccepted: withInvitationEvidence(next?, { approve? })` in Account Kit configuration.
**Documentation:** [Account Admission guide](../docs/guide/rules-and-routes.md#record-evidence-and-clean-up-on-deletion)
**Source:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts), [`src/decisions.ts`](../src/decisions.ts)

## Acceptance criteria

- The first evidence is retained on subsequent callbacks. A waiting approval is attached only when there is no user row yet and an operator invitation with no scope matches both bootstrap email and invitation ID. Otherwise the first evidence is written on the user's row. Stale waiting rows for other invitations are removed only if no matching unexpired invitation remains. The optional callback receives the same inputs, runs after Admission's work, and rolls it back if it throws.
- With `approve: true`, an account with no approval decision is also approved, with the invitation's inviter as the approver, when approval is enabled, the distinct inviter exists, meets every admission requirement and `authorize.decide(inviter, user.id, { trx })` returns true. An operator invitation, deleted or unadmitted inviter, or denied policy leaves it without this approval. A rejected, revoked or approved account keeps its decision. No `admission.approved` event is sent.

## User flow

```mermaid
flowchart TD
  A["Connect the invitation hook"] --> B["A recipient accepts"]
  B --> C["Record the first evidence and attach a matching waiting approval if present"]
```

## Code flow

```mermaid
flowchart TD
  A["withInvitationEvidence returns Account Kit callback"] --> B["Read current admission row in supplied trx"]
  B --> C["Try matching operator bootstrap attachment; otherwise clean stale waiting rows"]
  C -->|Attached| E["Invoke next in the same transaction"]
  C -->|Not attached| D["Keep existing evidence or write first evidence"]
  D --> F["With approve and no decision, check inviter admission and policy before approving"]
  F --> E
  E -->|Callback fails| X["Propagate error to Account Kit for rollback"]
```

**Code references:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts), [`src/decisions.ts`](../src/decisions.ts)
