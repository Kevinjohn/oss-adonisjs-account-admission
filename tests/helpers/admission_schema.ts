import type { Group } from '@japa/runner/core'
import type { BootOptions, TestApp } from './app.ts'
import { bootTestApp } from './app.ts'
import { clearRows, resetSchema } from './schema.ts'
import { createAdmissionTable } from './admission_migration.ts'

export { renderAdmissionMigration } from './admission_migration.ts'

/**
 * Like `useTestApp`, with the admission table created per group and emptied before each test.
 * `createTable` replaces the stub-built table, for a group that needs a different schema.
 */
export function useAdmissionApp(
  group: Group,
  options: BootOptions = {},
  createTable: (kit: TestApp) => Promise<void> = createAdmissionTable
): TestApp {
  const kit = {} as TestApp
  group.setup(async () => {
    Object.assign(kit, await bootTestApp(options))
    await resetSchema(kit)
    await createTable(kit)
  })
  group.each.setup(async () => {
    await clearRows(kit)
    await kit.limiter.clear()
  })
  group.teardown(async () => {
    await kit.close()
  })
  return kit
}
