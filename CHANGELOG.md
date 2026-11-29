# Changelog

## Unreleased

- Extract admission into a companion package for Account Kit. Existing admission records retain
  their schema. Replace the old provider and commands, resolve admission through the new service,
  and migrate the configuration and error handling as described in the README.
- Export `AdmissionNotification` and `AdmissionCommandName` from `./types`. The notification
  callback in the admission config is `onEvent`.
- Register opt-in admission middleware in standard kernels and prompt for a verified Lucid
  migration directory when an interactive install has several safe choices.
- Use the published Account Kit 0.11.0 extraction release.
