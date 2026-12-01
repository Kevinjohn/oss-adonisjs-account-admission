# US-ACCOUNT-51 — Record invitation evidence at acceptance

As an application integrator, I want to record the invitation used at account creation so that the resulting account can satisfy the invitation requirement.

**Status:** Current
**Access:** Host registers the hook in Account Kit. The acceptance callback supplies user, invitation and transaction.
**Entry:** Set `onInvitationAccepted: withInvitationEvidence(next?, { approve? })` in Account Kit configuration.
**Documentation:** [Account Admission guide](../README.md#install-and-configure)
**Source:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts)

## Acceptance criteria

- The first evidence is retained on subsequent callbacks. A waiting approval is attached only when there is no user row yet and both bootstrap email and invitation ID match. Otherwise evidence is written on the user's row. The optional callback receives the same inputs, runs after Admission's work, and rolls it back if it throws.
- With `approve: true`, an account with no approval decision is also approved, with the invitation's inviter as the approver, when that inviter's own approval stands. An operator invitation, a deleted inviter or a revoked inviter leaves it waiting. A rejected, revoked or approved account keeps its decision. No `admission.approved` event is sent.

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
  B --> C["Keep existing evidence or try matching bootstrap attachment"]
  C --> D["Write evidence to the user row if no attachment"]
  D --> F["With approve and an approved inviter, approve the row if it has no decision"]
  F --> E["Invoke next in the same transaction"]
  E -->|Callback fails| X["Propagate error to Account Kit for rollback"]
```

**Code references:** [`src/hooks.ts`](../src/hooks.ts), [`src/store.ts`](../src/store.ts)
