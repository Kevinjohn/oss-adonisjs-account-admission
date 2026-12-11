# US-ACCOUNT-80 — Move bundled admission to the standalone package

As an application operator, I want to move a deployed Account Kit admission setup to the standalone package so that existing requests and decisions remain usable after the upgrade.

**Status:** Operator
**Access:** Application configuration, shell and migration access, an existing admission schema and access to application audit history for ambiguous decisions.
**Entry:** Follow the [migration guide](../docs/guide/migrate-from-account-kit.md) with the supported Account Kit and Account Admission pair.
**Documentation:** [Move from Account Kit's bundled admission](../docs/guide/migrate-from-account-kit.md)
**Source:** [Configure](../configure.ts), [schema](../stubs/make/migration/create_account_admissions.stub), [saved decision interpretation](../src/domain.ts)
**Coverage:** [Configure preserves the existing migration](../tests/configure.spec.ts), [incomplete legacy decisions](../tests/admission_transitions.spec.ts)

## Acceptance criteria

- Keep applied migration history and reconcile the existing table with a host-owned forward migration. Add the new provenance and integrity constraints. Use audit history to classify a historical decision with a null approver ID as an operator decision or a user decision whose approver was deleted. An existing row alone cannot resolve the distinction.
- Replace the bundled admission provider, loader, service, configuration and error handling using the migration guide. Keep Account Kit's core lifecycle integration. Compose the invitation and deletion hooks where the app uses those flows.
- Configure preserves an existing migration file. It does not upgrade the applied schema. With the new columns present, a row with an incomplete decision reads as pending until reconciled or explicitly decided again. A requested row in that state appears in the pending queue.
- Verify that a signed-in applicant can reach the host's status route before admission and that a protected route still checks the migrated rules.

## User flow

```mermaid
flowchart TD
  A["Plan the upgrade for a deployed admission database"] --> B["Keep migration history and compare the existing table with the current schema"]
  B --> C["Use audit history to resolve ambiguous approvers before assigning provenance"]
  C --> D["Apply the host migration and replace the bundled integration"]
  D --> E["Verify the status route and a protected route"]
  E -->|Verification fails| F["Review the host migration and configuration"]
```

## Code flow

The application owns the forward migration and history reconciliation. Package configure follows the [installation flow](US-ACCOUNT-28-install-admission.md#code-flow).

```mermaid
flowchart TD
  A["configure calls planAdmissionMigration"] --> B["Preserve the existing account_admissions migration"]
  B --> C["Apply the app’s forward migration and load AdmissionProvider with the new defineConfig"]
  C --> D["AccountAdmission.current calls decide for the applicant"]
  D --> E["readAdmissionEvidence maps saved evidence, including valid approval provenance"]
  E -->|Incomplete decision| F["evaluateAdmission reports pending when approval is required"]
  E -->|Complete decision| G["evaluateAdmission checks the saved decision and other required rules"]
  F --> H["Host status action returns the decision or AccountAdmission.require enforces it"]
  G --> H
```

**Code references:** [Configure](../configure.ts), [migration planning](../src/migration_setup.ts), [standalone schema](../stubs/make/migration/create_account_admissions.stub), [provider](../providers/admission_provider.ts), [current and require](../src/service.ts), [evidence and evaluation](../src/domain.ts)
