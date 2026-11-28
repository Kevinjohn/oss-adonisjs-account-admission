# Changelog

## Unreleased

- Extract admission into a companion package for Account Kit. Existing admission records retain
  their schema. Replace the old provider and commands, resolve admission through the new service,
  and migrate the configuration and error handling as described in the README.
