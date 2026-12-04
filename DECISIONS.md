# Decisions

## Departures

1. **PKG-7.** Pin the first-party Account Kit peer to the release used to test Admission's
   transaction and authentication integration. Third-party peers use caret ranges.
2. **Aligning.** PKG-31 at `E_ADMISSION_CONFLICT` (`src/errors.ts`). That one code covers three
   conflict causes (an invalid decision transition, an invitation already recorded, a bootstrap
   approval replaced or cancelled after its invitation was issued) until #41 gives each its own
   code. The split changes the HTTP `code` and the Ace `failure` value, so it waits for the next
   minor.
