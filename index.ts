/** @module Account Admission package root */
export { configure } from './configure.ts'
export { stubsRoot } from './stubs/main.ts'
export { defineConfig } from './src/config.ts'
export { AccountAdmission } from './src/service.ts'
export { createAdmissionMiddleware } from './src/middleware.ts'
export { withInvitationEvidence, withAdmissionCleanup } from './src/hooks.ts'
export * as errors from './src/errors.ts'
export type * from './src/types.ts'
