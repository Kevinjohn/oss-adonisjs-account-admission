import { stubsRoot } from '@kevinjohn/adonisjs-account-kit'
import { symlink, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import type { TestApp } from './app.ts'

const migrationNames = [
  'add_account_columns_to_users',
  'create_password_reset_tokens',
  'create_email_verification_tokens',
  'create_account_invitations',
  'create_account_transaction_lock',
  'create_social_identities',
  'create_social_transactions',
  'create_social_sensitive_proofs',
  'create_social_handoff_codes',
  'create_login_link_tokens',
  'create_account_sessions',
  'add_scope_to_account_invitations',
]

export function migrationStubPath(directory: string, destination: string): string {
  return relative(directory, destination).split(sep).map(encodeURIComponent).join('/')
}

export function migrationTemplateData() {
  const column = (name: string) => `table.integer('${name}').unsigned()`
  return {
    usersTable: JSON.stringify('users'),
    userIdColumn: column('user_id'),
    tokenableIdColumn: column('tokenable_id'),
    inviterIdColumn: column('inviter_id'),
    actorIdColumn: column('approval_actor_id'),
  }
}

export async function resetSchema(kit: TestApp): Promise<void> {
  const usersTable = 'users'
  const connection = kit.db.connection()
  await connection.schema.createTable(usersTable, (table) => {
    table.increments('id')
    table.string('email').notNullable().unique()
    table.string('password').nullable()
    table.timestamp('disabled_at').nullable()
    table.timestamp('created_at').notNullable()
  })
  // The columns and foreign key AdonisJS Auth's migration creates for access tokens.
  await connection.schema.createTable('auth_access_tokens', (table) => {
    table.increments('id')
    table.integer('tokenable_id').unsigned().notNullable()
    table.foreign('tokenable_id').references('id').inTable(usersTable).onDelete('CASCADE')
    table.string('type').notNullable()
    table.string('name').nullable()
    table.string('hash').notNullable()
    table.text('abilities').notNullable()
    table.timestamp('created_at').nullable()
    table.timestamp('updated_at').nullable()
    table.timestamp('last_used_at').nullable()
    table.timestamp('expires_at').nullable()
  })

  await symlink(
    fileURLToPath(new URL('../../node_modules', import.meta.url)),
    join(kit.migrationDirectory, 'node_modules')
  )
  const timestamp = Date.now()
  const stubs = await kit.app.stubs.create()

  for (const [index, name] of migrationNames.entries()) {
    const filename = `${timestamp + index}_account_kit_${name}.ts`
    const destination = join(kit.migrationDirectory, filename)
    const stub = await stubs.build(`make/migration/${name}.stub`, { source: stubsRoot })
    const prepared = await stub.prepare({
      migration: {
        ...migrationTemplateData(),
        path: migrationStubPath(kit.app.migrationsPath(), destination),
      },
    })
    await writeFile(destination, prepared.contents)
  }

  const runner = new MigrationRunner(kit.db, kit.app, { direction: 'up' })
  await runner.run()
  if (runner.error) throw runner.error
}

export { clearRows } from './test_rows.ts'
