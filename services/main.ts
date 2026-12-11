/** @module Configured admission service */
import app from '@adonisjs/core/services/app'
import type { AccountAdmission } from '../src/service.ts'

/** The configured admission service, shared with the container's class binding. */
let admission: AccountAdmission

await app.booted(async () => {
  admission = await app.container.make('admission')
})

export { admission as default }
