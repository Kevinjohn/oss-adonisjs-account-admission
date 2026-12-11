# US-ACCOUNT-79 — Observe committed admission changes

As an application integrator, I want to receive committed admission changes so that the host can notify people or update its own audit trail.

**Status:** Current
**Access:** Application configuration with the Admission provider. The underlying action retains its own access requirements.
**Entry:** Supply `onEvent: async (notification) => …` to `defineConfig` in `config/admission.ts`.
**Documentation:** [Handle failures and recover an undelivered notification](../docs/reference/admission.md#handle-failures)
**Source:** [Notification delivery](../src/notifications.ts), [configuration](../src/config.ts), [public types](../src/types.ts)
**Coverage:** [Notifications, commit and rollback](../tests/admission_notifications.spec.ts)

## Acceptance criteria

- Omitting `onEvent` leaves observer delivery disabled. When configured, the callback receives one [typed notification](../src/types.ts) at most per committed operation. The payload identifies the event, subject and operation. A decision includes its stored actor ID and decision time. Operator decisions and operator evidence grants include `source: 'operator'`.
- A first undecided request, an explicit approval decision or an operator grant can notify. An unchanged request, bootstrap issuance, and evidence or approval written during Account Kit acceptance do not call Admission's observer. Account Kit supplies its own invitation lifecycle notifications.
- Calls from concurrent operations can finish out of order. Use the decision time or read saved state for the current decision. A process exit between commit and delivery can lose the event.
- A pre-commit failure leaves the change unsaved and skips delivery. `E_ADMISSION_POST_COMMIT` identifies a confirmed commit with a cleanup failure, observer failure or both. Inspect saved state. When the error includes `cause.notification`, recover that payload in the host's failure handler instead of repeating the admission mutation.

## User flow

```mermaid
flowchart TD
  A["Configure a handler for admission changes"] --> B["An admission action runs"]
  B -->|Stops before commit| X["No notification to handle"]
  B -->|Commits without an event| G["Use the operation’s result or inspect saved state if cleanup failed"]
  B -->|Commits with an event| C["Handle the notification"]
  C -->|Operation returns successfully| D["Finish handling the saved change"]
  C -->|Follow-up fails| E["Inspect saved state and recover any undelivered payload"]
```

## Code flow

Starts at the notification wrapper shared by explicit mutations. Other stories own each operation's authorization and writes.

```mermaid
flowchart TD
  A["resolveAdmissionConfig resolves optional onEvent"] --> B["An explicit mutation enters withAdmissionNotification"]
  B --> C["Capture once after each attempt’s database work. Rollback clears the capture"]
  C -->|Fails before a confirmed commit| X["Propagate the failure without a notification"]
  C -->|Commit confirmed, including when Kit cleanup failed| D["Build the operation’s notification if any"]
  D -->|Notification and onEvent configured| F["Await onEvent with the committed payload"]
  D -->|Callback omitted or no notification| G["Check for a recorded cleanup failure"]
  F -->|Callback succeeds| G
  F -->|Callback throws| Z["Throw E_ADMISSION_POST_COMMIT with observer cause, notification and any cleanup cause"]
  G -->|Cleanup failed| H["Throw E_ADMISSION_POST_COMMIT with transaction cause"]
  G -->|No failure| I["Return the captured result to the operation"]
```

**Code references:** [Notification wrapper](../src/notifications.ts), [request](../src/service.ts), [decision events](../src/decisions.ts), [operator events](../src/operator.ts), [configuration](../src/config.ts), [exception](../src/errors.ts)
