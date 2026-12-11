# Bootstrap the first administrator

Use the trusted-shell bootstrap command to issue an invitation and reserve an approval for the
matching account. This is useful when the first operator must be onboarded before anyone can use
the application approval routes.

## Prepare the application

Keep approval enabled in `config/admission.ts`, enable Account Kit invitations, and compose
`withInvitationEvidence()` into Account Kit's `onInvitationAccepted` callback. The generated config
denies requests to list or decide approvals. Provide the application's `approval.authorize`
callbacks before exposing the approval routes. The trusted-shell command can run with the default
callbacks because it uses the operator service.

See [getting started](../guide/getting-started.md) for installation and migration, and
[rules and routes](../guide/rules-and-routes.md#record-evidence-and-clean-up-on-deletion) for the
invitation acceptance hook.

## Issue the invitation

Run the command from a trusted shell:

```sh
node ace admission:bootstrap admin@example.com --role owner
```

Omit `--role` to use the default `owner` role. The command prints a secret invitation link; share
it only through a trusted channel. Its result reports a waiting approval, which attaches when the
recipient accepts the matching invitation through `withInvitationEvidence()`.

## Confirm admission

After acceptance, the account has the operator approval and invitation evidence. Other configured
requirements still apply, so approval alone does not bypass a domain allowlist or another gate.
The operator decision is recorded with its provenance and time. The command does not use the
application's approval authorization callbacks.

If the invitation was accepted without the hook, confirm the account exists and run
`node ace admission:approve admin@example.com`. If the installation also requires invitation
evidence, verify the original acceptance and run `node ace admission:grant-invitation
admin@example.com` to record it. See [approval operations](../guide/approval-operations.md#trusted-shell)
for the shell commands and cancellation behavior.
