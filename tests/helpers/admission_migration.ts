import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import { migrationStubPath, migrationTemplateData } from './schema.ts'
import type { TestApp } from './app.ts'

/** Render the admission migration stub the way configure does. */
export async function renderAdmissionMigration(kit: TestApp, destination: string): Promise<string> {
  const stubs = await kit.app.stubs.create()
  const stub = await stubs.build('make/migration/create_account_admissions.stub', {
    source: fileURLToPath(new URL('../../stubs', import.meta.url)),
  })
  const prepared = await stub.prepare({
    migration: {
      ...migrationTemplateData(),
      path: migrationStubPath(kit.app.migrationsPath(), destination),
    },
  })
  return prepared.contents
}

/** Apply the admission migration after the Account Kit migrations. */
export async function createAdmissionTable(kit: TestApp): Promise<void> {
  const destination = join(
    kit.migrationDirectory,
    `${Date.now()}_create_account_admissions_table.ts`
  )
  await writeFile(destination, await renderAdmissionMigration(kit, destination))
  const runner = new MigrationRunner(kit.db, kit.app, { direction: 'up' })
  await runner.run()
  if (runner.error) throw runner.error
}
