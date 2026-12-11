# Account Admission

Account Admission gates AdonisJS 7 application routes using domain rules, invitation evidence and
approval queues. This documentation describes setup, application routes, operator workflows,
errors and the package's generated public TypeScript API.

## Guides

- [Getting started](guide/getting-started.md): install the release, configure the provider and run
  the migration.
- [Rules and protected routes](guide/rules-and-routes.md): combine admission rules and gate routes.
- [Approval operations](guide/approval-operations.md): implement approval routes and manage the
  queue from Ace.
- [Migrate from Account Kit](guide/migrate-from-account-kit.md): move from the bundled admission
  behavior.

## Recipes

- [Bootstrap the first administrator](recipes/bootstrap-first-administrator.md): issue an
  invitation with approval waiting for its recipient.

## Reference

- [API, errors and testing](reference/admission.md): service behavior, failure handling and test
  fakes.
- [Public API overview](reference/api-overview.md): package entry points, TypeScript sources and local API
  generation.
- [Project decisions](../DECISIONS.md): recorded departures; this repository currently has none.
