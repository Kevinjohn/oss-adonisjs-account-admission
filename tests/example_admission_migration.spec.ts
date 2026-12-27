import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import type { TestApp } from './helpers/app.ts'
import { bootTestApp } from './helpers/app.ts'
import { insertUser } from './helpers/fakes.ts'
import { makeAdmission } from './helpers/admission.ts'
import { dbTime } from './helpers/db_time.ts'
import { renderAdmissionMigration, useAdmissionApp } from './helpers/admission_schema.ts'

const exampleMigration = new URL('./helpers/legacy_admission_migration.ts', import.meta.url)
const addedIndexes = [
  'account_admissions_approval_actor_id_index',
  'account_admissions_status_created_at_id_index',
]

async function migrate(kit: TestApp, migrationsPath: string, direction: 'up' | 'down') {
  kit.db.config.connections.test.migrations!.paths = [migrationsPath]
  const runner = new MigrationRunner(kit.db, kit.app, {
    direction,
    ...(direction === 'down' ? { step: 1 } : {}),
  })
  await runner.run()
  if (runner.error) throw runner.error
}

async function admissionSnapshot(kit: TestApp) {
  const columns = await kit.db.connection().getReadClient().table('account_admissions').columnInfo()
  const rawIndexes =
    process.env.DB_CLIENT === 'pg'
      ? await kit.db
          .rawQuery(
            'select indexname from pg_indexes where schemaname = current_schema() and tablename = ?',
            ['account_admissions']
          )
          .exec()
      : await kit.db.rawQuery("PRAGMA index_list('account_admissions')").exec()
  const indexes = Array.isArray(rawIndexes)
    ? rawIndexes
    : (rawIndexes as { rows: Array<{ indexname: string }> }).rows
  return {
    columns,
    indexes: indexes
      .map((index: { indexname?: string; name?: string }) => index.indexname ?? index.name)
      .sort(),
  }
}

async function proveAdmissionConstraints(kit: TestApp, prefix: string, actorKind = false) {
  const now = new Date()
  const insertMigrationUser = async (email: string) => {
    await kit.db.table('users').insert({
      full_name: email,
      email,
      password: 'unused',
      created_at: now,
      updated_at: now,
    })
    const user = await kit.db.from('users').where('email', email).select('id').first()
    if (!user) throw new Error(`failed to create user ${email}`)
    return user.id
  }

  const ownerId = await insertMigrationUser(`${prefix}-owner@example.test`)
  const actorId = await insertMigrationUser(`${prefix}-actor@example.test`)
  const admission = {
    user_id: ownerId,
    approval_actor_id: actorId,
    ...(actorKind && { approval_actor_kind: 'user' }),
    approval_status: 'approved',
    approval_decided_at: now,
    created_at: now,
    updated_at: now,
  }
  await kit.db.table('account_admissions').insert(admission)
  const bootstrapAdmission = {
    user_id: null,
    bootstrap_email: `${prefix}-bootstrap@example.test`,
    invitation_id: 987654,
    ...(actorKind && { approval_actor_kind: 'operator' }),
    approval_status: 'approved',
    approval_decided_at: now,
    created_at: now,
    updated_at: now,
  }
  await kit.db.table('account_admissions').insert(bootstrapAdmission)
  await assertRejectsDuplicate(kit, bootstrapAdmission)
  await assertRejectsOrphan(kit, { ...admission, user_id: -1 })
  await assertRejectsDuplicate(kit, admission)

  await kit.db.from('users').where('id', actorId).delete()
  const approved = await kit.db
    .from('account_admissions')
    .where('user_id', ownerId)
    .select('approval_actor_id')
    .first()
  if (approved?.approval_actor_id !== null) {
    throw new Error('deleting the approval actor did not set approval_actor_id to null')
  }

  await kit.db.from('users').where('id', ownerId).delete()
  const remaining = await kit.db.from('account_admissions').where('user_id', ownerId).first()
  if (remaining) throw new Error('deleting the admitted user did not cascade to its admission')
}

async function assertRejectsOrphan(kit: TestApp, admission: Record<string, unknown>) {
  try {
    await kit.db.table('account_admissions').insert(admission)
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || code === '23503') return
    throw error
  }
  throw new Error('an admission referencing an unknown user was accepted')
}

async function assertRejectsDuplicate(kit: TestApp, admission: Record<string, unknown>) {
  try {
    await kit.db.table('account_admissions').insert(admission)
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === '23505') return
    throw error
  }
  throw new Error('two admissions for one user were accepted')
}

test.group('admission migration compatibility', () => {
  test('keeps the existing default columns, indexes and foreign keys', async ({ assert }) => {
    const kit = await bootTestApp()
    try {
      const fixtureRoot = kit.migrationDirectory
      const sourceMigrations = join(fixtureRoot, 'source-migrations')
      const stubMigrations = join(fixtureRoot, 'stub-migrations')
      await Promise.all([mkdir(sourceMigrations), mkdir(stubMigrations)])
      await symlink(
        fileURLToPath(new URL('../node_modules', import.meta.url)),
        join(fixtureRoot, 'node_modules')
      )

      await kit.db.connection().schema.dropTableIfExists('account_admissions')
      await kit.db.connection().schema.dropTableIfExists('auth_access_tokens')
      await kit.db.connection().schema.dropTableIfExists('users')
      await writeFile(
        join(sourceMigrations, '1791906378315_account_kit_admission_create_account_admissions.ts'),
        await readFile(exampleMigration)
      )
      const stubPath = join(
        stubMigrations,
        '1791906378315_account_kit_admission_create_account_admissions.ts'
      )
      await writeFile(stubPath, await renderAdmissionMigration(kit, stubPath))

      await kit.db.connection().schema.createTable('users', (table) => {
        table.increments('id').notNullable()
        table.string('full_name').notNullable()
        table.string('email', 254).notNullable().unique()
        table.string('password').notNullable()
        table.timestamp('created_at').notNullable()
        table.timestamp('updated_at').nullable()
      })

      await migrate(kit, sourceMigrations, 'up')
      const committedSchema = await admissionSnapshot(kit)
      await proveAdmissionConstraints(kit, 'committed')
      await migrate(kit, sourceMigrations, 'down')

      await migrate(kit, stubMigrations, 'up')
      const renderedSchema = await admissionSnapshot(kit)
      await proveAdmissionConstraints(kit, 'rendered', true)
      assert.exists(renderedSchema.columns.approval_actor_kind)
      assert.deepEqual(renderedSchema, {
        columns: {
          ...committedSchema.columns,
          approval_actor_kind: renderedSchema.columns.approval_actor_kind,
        },
        indexes: [...committedSchema.indexes, ...addedIndexes].sort(),
      })
    } finally {
      await kit.db.connection().schema.dropTableIfExists('account_admissions')
      await kit.db.connection().schema.dropTableIfExists('auth_access_tokens')
      await kit.db.connection().schema.dropTableIfExists('users')
      await kit.db.connection().schema.dropTableIfExists('adonis_schema_versions')
      await kit.db.connection().schema.dropTableIfExists('adonis_schema')
      await kit.close()
    }
  })
})

test.group('admission row integrity', (group) => {
  const kit = useAdmissionApp(group)

  test('rejects invalid row kinds and incomplete invitation and approval tuples', async ({
    assert,
  }) => {
    const subject = await insertUser(kit, { email: 'victor.stone@example.test' })
    const now = dbTime(kit)
    const common = { created_at: now, updated_at: now }
    const user = { ...common, user_id: subject.id }
    const invitation = {
      invitation_source: 'invitation',
      invitation_id: 4,
      invitation_recorded_at: now,
    }
    const approval = { approval_status: 'approved', approval_decided_at: now }
    const bootstrap = {
      ...common,
      bootstrap_email: 'garfield.logan@example.test',
      invitation_id: 5,
      ...approval,
      approval_actor_kind: 'operator',
    }
    const invalid = [
      ['row_kind', common],
      ['row_kind', { ...user, bootstrap_email: bootstrap.bootstrap_email }],
      ['row_kind', { ...bootstrap, requested_at: now }],
      [
        'row_kind',
        {
          ...bootstrap,
          approval_status: null,
          approval_decided_at: null,
          approval_actor_kind: null,
        },
      ],
      ['row_kind', { ...bootstrap, invitation_id: null }],
      ['invitation', { ...user, invitation_recorded_at: now }],
      ['invitation', { ...user, ...invitation }],
      [
        'invitation',
        {
          ...user,
          invitation_source: 'operator',
          invitation_id: 4,
          invitation_recorded_at: now,
          invited_email: subject.email,
        },
      ],
      ['approval', { ...user, approval_status: 'approved' }],
      ['approval', { ...user, ...approval }],
      [
        'approval',
        { ...user, ...approval, approval_status: 'pending', approval_actor_kind: 'operator' },
      ],
      [
        'approval',
        { ...user, ...approval, approval_actor_kind: 'user', approval_actor_id: subject.id },
      ],
    ] as const
    for (const [constraint, values] of invalid)
      await assert.rejects(
        () => kit.db.table('account_admissions').insert(values),
        new RegExp(`account_admissions_${constraint}_check`)
      )
    await kit.db.table('account_admissions').insert(bootstrap)
    assert.lengthOf(await kit.db.from('account_admissions'), 1)
  })

  test('indexes status-filtered pages and approver cleanup', async ({ assert }) => {
    const { indexes } = await admissionSnapshot(kit)
    for (const index of addedIndexes) assert.include(indexes, index)
  })

  test('SQLite uses the indexes for status pages and approver cleanup', async ({ assert }) => {
    const plan = async (query: { toSQL(): { toNative(): { sql: string; bindings: unknown } } }) => {
      const { sql, bindings } = query.toSQL().toNative()
      const rows: Array<{ detail: string }> = await kit.db
        .rawQuery(`EXPLAIN QUERY PLAN ${sql}`, bindings as readonly unknown[])
        .exec()
      return rows.map(({ detail }) => detail).join('\n')
    }
    // The shapes of the status-filtered list page and of withAdmissionCleanup's approver update.
    const page = kit.db
      .from('account_admissions')
      .whereNotNull('user_id')
      .where('approval_status', 'approved')
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .limit(11)
    const pagePlan = await plan(page)
    assert.match(pagePlan, /USING (COVERING )?INDEX account_admissions_status_created_at_id_index/)
    // The index also serves the keyset order, so the page is not sorted row by row.
    assert.notInclude(pagePlan, 'TEMP B-TREE')
    const cleanup = kit.db
      .from('account_admissions')
      .where('approval_actor_id', 1)
      .update({ approval_actor_id: null })
    assert.match(
      await plan(cleanup),
      /USING (COVERING )?INDEX account_admissions_approval_actor_id_index/
    )
  }).tags(['@sqlite'])

  test('keeps deleted-approver provenance distinct from an operator decision', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(kit, {
      approval: { required: true, authorize: { decide: async () => true, list: async () => true } },
    })
    const approver = await insertUser(kit, { email: 'oliver.queen@example.test' })
    const subject = await insertUser(kit, { email: 'roy.harper@example.test' })
    const operatorApproved = await admission.operator.approve({ email: approver.email })
    assert.include(operatorApproved.approval, { actorId: null, actorKind: 'operator' })
    await admission.approve({ credential: 'trusted', actorId: approver.id, userId: subject.id })

    await kit.db.from('users').where('id', approver.id).delete()
    const record = await admission.record(subject.id)
    assert.include(record?.approval, { actorId: null, actorKind: 'user', status: 'approved' })
    assert.isTrue(await admission.isAdmitted(subject.id))
  })
})
