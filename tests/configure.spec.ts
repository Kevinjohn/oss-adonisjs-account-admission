import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from '@japa/runner'
import { ListLoader } from '@adonisjs/core/ace'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import Configure from '@adonisjs/core/commands/configure'

// Each test runs a full ace command; V8 coverage instrumentation roughly triples its time.
const commandTimeout = process.env.NODE_V8_COVERAGE ? 30_000 : 10_000

test.group('admission configure', () => {
  async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'account-admission-configure-'))
    await writeFile(
      join(root, 'package.json'),
      '{"type":"module","devDependencies":{"@adonisjs/assembler":"8.5.2"}}'
    )
    await writeFile(join(root, 'tsconfig.json'), '{}')
    await writeFile(
      join(root, 'adonisrc.ts'),
      "import { defineConfig } from '@adonisjs/core/app'\nexport default defineConfig({ providers: [] })\n"
    )
    await symlink(
      fileURLToPath(new URL('../node_modules', import.meta.url)),
      join(root, 'node_modules')
    )
    await mkdir(join(root, 'config'), { recursive: true })
    await mkdir(join(root, 'database', 'migrations'), { recursive: true })
    const packageName = '@kevinjohn/adonisjs-account-admission'
    const importer = (specifier: string) =>
      specifier === packageName ? import('../index.ts') : import(specifier)
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: {
          providers: [],
          commands: [async () => new ListLoader([Configure])],
        },
      })
      .create(pathToFileURL(`${root}/`), { importer })
    const run = async (...args: string[]) => {
      const { DB_CONNECTION, ENV_PATH } = process.env
      delete process.env.DB_CONNECTION
      delete process.env.ENV_PATH
      try {
        await ignitor.ace().handle(['configure', packageName, ...args])
      } finally {
        if (DB_CONNECTION !== undefined) process.env.DB_CONNECTION = DB_CONNECTION
        if (ENV_PATH !== undefined) process.env.ENV_PATH = ENV_PATH
      }
    }
    return { root, run }
  }

  test('renders the migration for the chosen table and id type and registers the module', async ({
    assert,
  }) => {
    const { root, run } = await fixture()
    try {
      const printed: string[] = []
      const log = console.log
      console.log = (...parts: unknown[]) => printed.push(parts.join(' '))
      try {
        await run('--users-table=members', '--user-id-type=uuid')
      } finally {
        console.log = log
      }
      assert.isTrue(printed.some((line) => line.includes('node ace migration:run')))
      const migrations = await readdir(join(root, 'database', 'migrations'))
      assert.lengthOf(migrations, 1)
      assert.match(migrations[0], /^\d+_create_account_admissions_table\.ts$/)
      const migration = await readFile(join(root, 'database', 'migrations', migrations[0]), 'utf8')
      assert.include(migration, "table.uuid('user_id').nullable().unique()")
      assert.include(migration, "table.string('bootstrap_email', 254).nullable().unique()")
      assert.include(migration, "table.uuid('approval_actor_id').nullable()")
      assert.equal(migration.match(/inTable\("members"\)/g)?.length, 2)
      assert.notInclude(migration, '{{')

      const config = await readFile(join(root, 'config', 'admission.ts'), 'utf8')
      assert.include(config, "from '@kevinjohn/adonisjs-account-admission'")
      assert.include(config, 'defineConfig(')
      const rc = await readFile(join(root, 'adonisrc.ts'), 'utf8')
      assert.include(rc, '@kevinjohn/adonisjs-account-admission/admission_provider')
      assert.include(rc, '@kevinjohn/adonisjs-account-admission/commands')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('never overwrites the config or adds a second migration', async ({ assert }) => {
    const { root, run } = await fixture()
    try {
      await run()
      const ownConfig = 'export default { owner: true }\n'
      await writeFile(join(root, 'config', 'admission.ts'), ownConfig)
      const firstRc = await readFile(join(root, 'adonisrc.ts'), 'utf8')
      await run('--force')
      assert.equal(await readFile(join(root, 'config', 'admission.ts'), 'utf8'), ownConfig)
      assert.lengthOf(await readdir(join(root, 'database', 'migrations')), 1)
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      const migration = (await readdir(join(root, 'database', 'migrations')))[0]
      const contents = await readFile(join(root, 'database', 'migrations', migration), 'utf8')
      assert.include(contents, "table.integer('user_id').unsigned()")
      const rc = await readFile(join(root, 'adonisrc.ts'), 'utf8')
      assert.equal(rc, firstRc)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('keeps the Account Kit migration and existing provider and command imports on upgrade', async ({
    assert,
  }) => {
    const { root, run } = await fixture()
    const migrations = join(root, 'database/migrations')
    const legacy = '1791906378315_account_kit_admission_create_account_admissions.ts'
    const ownMigration = '// Application-owned admission history\n'
    const ownConfig = 'export default { owner: true }\n'
    try {
      await writeFile(join(migrations, legacy), ownMigration)
      await writeFile(join(root, 'config/admission.ts'), ownConfig)
      await writeFile(
        join(root, 'adonisrc.ts'),
        `import { defineConfig } from '@adonisjs/core/app'
export default defineConfig({
  providers: [
    () => import('@kevinjohn/adonisjs-account-kit/account_kit_provider'),
    () => import("@kevinjohn/adonisjs-account-admission/admission_provider"),
  ],
  commands: [() => import("@kevinjohn/adonisjs-account-admission/commands")],
})`
      )
      await run()
      const rc = await readFile(join(root, 'adonisrc.ts'), 'utf8')
      assert.equal(rc.split('@kevinjohn/adonisjs-account-admission/admission_provider').length, 2)
      assert.equal(rc.split('@kevinjohn/adonisjs-account-admission/commands').length, 2)
      assert.include(rc, '@kevinjohn/adonisjs-account-kit/account_kit_provider')
      assert.deepEqual(await readdir(migrations), [legacy])
      assert.equal(await readFile(join(migrations, legacy), 'utf8'), ownMigration)
      assert.equal(await readFile(join(root, 'config/admission.ts'), 'utf8'), ownConfig)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('installs after users in the primary Lucid path, runs with foreign keys, and preserves the migration on rerun', async ({
    assert,
  }) => {
    const { root, run } = await fixture()
    const directory = join(root, 'db/company/prior#review')
    const configPath = join(root, 'config/database.ts')
    const users = '9999999999000_create_users.ts'
    const admission = '9999999999001_create_account_admissions_table.ts'
    try {
      await mkdir(directory, { recursive: true })
      await writeFile(
        configPath,
        `import { defineConfig } from '@adonisjs/lucid'
const dbConfig = defineConfig({ connection: 'company', connections: {
  other: { client: 'better-sqlite3', connection: { filename: ':memory:' } },
  company: { client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true,
    migrations: { paths: ['db/company'] } }
} })
export type DatabaseConfig = typeof dbConfig
export default dbConfig`
      )
      await writeFile(
        join(directory, users),
        `import { BaseSchema } from '@adonisjs/lucid/schema'
export default class extends BaseSchema {
  async up() { this.schema.createTable('users', (table) => table.increments('id')) }
}`
      )
      await run()
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      assert.deepEqual((await readdir(directory)).sort(), [users, admission])
      assert.deepEqual(await readdir(join(root, 'db/company')), ['prior#review'])
      assert.deepEqual(await readdir(join(root, 'database/migrations')), [])
      const migration = await readFile(join(directory, admission), 'utf8')
      await run()
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      assert.deepEqual((await readdir(directory)).sort(), [users, admission])
      assert.equal(await readFile(join(directory, admission), 'utf8'), migration)

      const { default: database } = await import(pathToFileURL(configPath).href)
      const app = new IgnitorFactory()
        .withCoreProviders()
        .withCoreConfig()
        .merge({
          rcFileContents: { providers: [() => import('@adonisjs/lucid/database_provider')] },
          config: { database },
        })
        .create(pathToFileURL(`${root}/`))
        .createApp('console')
      await app.init()
      await app.boot()
      const db = await app.container.make('lucid.db')
      try {
        await db.rawQuery('PRAGMA foreign_keys = ON').exec()
        const runner = new MigrationRunner(db, app, { direction: 'up' })
        await runner.run()
        if (runner.error) throw runner.error
        const rows = await db.from('adonis_schema').select('name').orderBy('id')
        assert.deepEqual(
          rows.map(({ name }) => name),
          [users, admission].map((file) => `db/company/prior#review/${file.slice(0, -3)}`)
        )
        const dates = { created_at: '2026-11-22', updated_at: '2026-11-22' }
        await assert.rejects(
          () => db.table('account_admissions').insert({ ...dates, user_id: 1 }),
          /FOREIGN KEY constraint failed/
        )
        await db.table('users').insert({ id: 1 })
        await db.table('account_admissions').insert({ ...dates, user_id: 1 })
        // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
        assert.equal((await db.from('account_admissions').first()).user_id, 1)
      } finally {
        await app.terminate()
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('uses the selected connection from an absolute environment directory in the application', async ({
    assert,
  }) => {
    const { root, run } = await fixture()
    const deployment = join(root, 'deployment')
    try {
      await mkdir(deployment)
      await writeFile(join(deployment, '.env.production'), 'DB_CONNECTION=sqlite\n')
      await writeFile(
        join(root, 'config/database.ts'),
        `import { defineConfig } from '@adonisjs/lucid'
import env from '#start/env'
export default defineConfig({ connection: env.get('DB_CONNECTION'), connections: {
  sqlite: { client: 'better-sqlite3', migrations: { paths: ['database/custom'] } },
} })`
      )

      await run('--env=NODE_ENV=production', `--env=ENV_PATH=${deployment}`)

      assert.lengthOf(await readdir(join(root, 'database/custom')), 1)
      assert.lengthOf(await readdir(join(root, 'database/migrations')), 0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('installs into the configured path named by --migration-directory and otherwise writes nothing', async ({
    assert,
  }) => {
    const { root, run } = await fixture()
    const previousExitCode = process.exitCode
    const errors: string[] = []
    const logError = console.error
    try {
      await mkdir(join(root, 'database/tenant'))
      await writeFile(
        join(root, 'config/database.ts'),
        "import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ connection: 'sqlite', connections: { sqlite: { client: 'better-sqlite3', migrations: { paths: ['database/migrations', 'database/tenant'] } } } })"
      )
      console.error = (...parts: unknown[]) => errors.push(parts.join(' '))
      await run()
      console.error = logError
      assert.equal(process.exitCode, 1)
      assert.isTrue(
        errors.some(
          (line) => line.includes('several migration paths') && line.includes('Nothing was written')
        )
      )
      await assert.rejects(() => readFile(join(root, 'config', 'admission.ts'), 'utf8'))

      process.exitCode = undefined
      await run('--migration-directory=database/tenant')
      assert.equal(process.exitCode, 0)
      assert.lengthOf(await readdir(join(root, 'database/tenant')), 1)
      assert.lengthOf(await readdir(join(root, 'database/migrations')), 0)
    } finally {
      console.error = logError
      process.exitCode = previousExitCode
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('installs into the --migration-directory named for a dynamic Lucid path', async ({
    assert,
  }) => {
    const { root, run } = await fixture()
    const previousExitCode = process.exitCode
    try {
      await writeFile(
        join(root, 'config/database.ts'),
        "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nconst paths = ['database/custom']\nexport default defineConfig({ connection: env.get('DB_CONNECTION'), connections: { sqlite: { client: 'better-sqlite3', migrations: { paths } } } })"
      )
      await mkdir(join(root, 'deployment'))
      await writeFile(join(root, 'deployment', '.env.production'), 'DB_CONNECTION=sqlite\n')
      process.exitCode = undefined
      await run(
        '--env=NODE_ENV=production',
        '--env=ENV_PATH=deployment',
        '--migration-directory=database/custom'
      )
      assert.equal(process.exitCode, 0)
      const written = await readdir(join(root, 'database/custom'))
      assert.lengthOf(written, 1)
      assert.match(written[0], /_create_account_admissions_table\.ts$/)
      assert.lengthOf(await readdir(join(root, 'database/migrations')), 0)
    } finally {
      process.exitCode = previousExitCode
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('refuses a selected path that lacks the admission migration another configured path holds', async ({
    assert,
  }) => {
    const { root, run } = await fixture()
    const previousExitCode = process.exitCode
    const errors: string[] = []
    const logError = console.error
    try {
      await rm(join(root, 'database/migrations'), { recursive: true })
      await mkdir(join(root, 'database/landlord'))
      await mkdir(join(root, 'database/tenant'))
      await writeFile(
        join(root, 'config/database.ts'),
        "import { defineConfig } from '@adonisjs/lucid'\nexport default defineConfig({ connection: 'sqlite', connections: { sqlite: { client: 'better-sqlite3', migrations: { paths: ['database/landlord', 'database/tenant'] } } } })"
      )
      // Other Account Kit migrations elsewhere do not block the admission migration.
      await writeFile(
        join(root, 'database/landlord/1700000000000_account_kit_create_account_invitations.ts'),
        '// existing migration'
      )
      await run('--migration-directory=database/tenant')
      assert.equal(process.exitCode, 0)
      assert.lengthOf(await readdir(join(root, 'database/tenant')), 1)

      // Wrong path: the admission migration exists in tenant, landlord selected.
      await rm(join(root, 'config/admission.ts'))
      process.exitCode = undefined
      console.error = (...parts: unknown[]) => errors.push(parts.join(' '))
      await run('--migration-directory=database/landlord')
      console.error = logError
      assert.equal(process.exitCode, 1)
      assert.isTrue(
        errors.some(
          (line) =>
            line.includes('Another configured Lucid path already holds the admission migration') &&
            line.includes('Nothing was written')
        )
      )
      assert.lengthOf(await readdir(join(root, 'database/landlord')), 1)
      await assert.rejects(() => readFile(join(root, 'config', 'admission.ts'), 'utf8'))
    } finally {
      console.error = logError
      process.exitCode = previousExitCode
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('refuses an unsupported id type without writing', async ({ assert }) => {
    const { root, run } = await fixture()
    try {
      // Ace reports the failure through the process exit code; keep the test run's own.
      const previousExitCode = process.exitCode
      await run('--user-id-type=bigint')
      assert.equal(process.exitCode, 1)
      process.exitCode = previousExitCode
      assert.lengthOf(await readdir(join(root, 'database', 'migrations')), 0)
      await assert.rejects(() => readFile(join(root, 'config', 'admission.ts'), 'utf8'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  const unsafeInputs = [
    {
      name: 'a migration directory outside the application',
      args: ['--migration-directory=../outside'],
      message: /Path escapes the application/,
    },
    {
      name: 'a named default config referenced outside its declaration and default export',
      database: `import { defineConfig } from '@adonisjs/lucid'
const dbConfig = defineConfig({ connection: 'sqlite', connections: {
  sqlite: { client: 'better-sqlite3', migrations: { paths: ['database/custom'] } },
} })
export const settings = dbConfig
export default dbConfig`,
      message: /Pass --migration-directory/,
    },
    {
      name: 'an absolute environment directory outside the application',
      envDirectory: () => tmpdir(),
      message: /Path escapes the application/,
    },
    {
      name: 'an absolute environment directory reached through a symlink',
      envDirectory: (root: string) => join(root, 'deployment'),
      symlinkEnvironment: true,
      message: /Expected a regular directory/,
    },
    {
      name: 'an adonisrc export without defineConfig',
      rc: 'export default { providers: [], commands: [] }\n',
      message: /object literal to defineConfig/,
    },
    {
      name: 'a nonliteral command list',
      rc: "import { defineConfig } from '@adonisjs/core/app'\nconst commands = []\nexport default defineConfig({ providers: [], commands })\n",
      message: /commands must be an array literal/,
    },
    {
      name: 'two existing admission migrations',
      migrations: [
        '1790000000000_account_kit_admission_create_account_admissions.ts',
        '1790000000001_create_account_admissions_table.ts',
      ],
      message: /Multiple existing admission migrations/,
    },
  ] as const

  for (const input of unsafeInputs) {
    test(`configure refuses ${input.name} without writing`, async ({ assert }) => {
      const { root, run } = await fixture()
      const rcPath = join(root, 'adonisrc.ts')
      const migrationPath = join(root, 'database/migrations')
      const previousExitCode = process.exitCode
      const logError = console.error
      try {
        if ('rc' in input) await writeFile(rcPath, input.rc)
        if ('database' in input) await writeFile(join(root, 'config/database.ts'), input.database)
        if ('envDirectory' in input) {
          await writeFile(
            join(root, 'config/database.ts'),
            `import { defineConfig } from '@adonisjs/lucid'
import env from '#start/env'
export default defineConfig({ connection: env.get('DB_CONNECTION'), connections: {
  sqlite: { client: 'better-sqlite3' },
} })`
          )
          if ('symlinkEnvironment' in input)
            await symlink(tmpdir(), input.envDirectory(root), 'dir')
        }
        if ('migrations' in input)
          for (const file of input.migrations) await writeFile(join(migrationPath, file), '')
        const originalRc = await readFile(rcPath, 'utf8')
        const files = await readdir(migrationPath)
        const diagnostics: string[] = []
        console.error = (...parts: unknown[]) => diagnostics.push(parts.join(' '))

        const args: string[] = 'args' in input ? [...input.args] : []
        if ('envDirectory' in input)
          args.push('--env=NODE_ENV=production', `--env=ENV_PATH=${input.envDirectory(root)}`)
        await run(...args)

        assert.equal(process.exitCode, 1)
        assert.match(diagnostics.join('\n'), input.message)
        assert.match(diagnostics.join('\n'), /Nothing was written/)
        await assert.rejects(() => readFile(join(root, 'config/admission.ts'), 'utf8'), /ENOENT/)
        assert.deepEqual(await readdir(migrationPath), files)
        assert.equal(await readFile(rcPath, 'utf8'), originalRc)
      } finally {
        console.error = logError
        process.exitCode = previousExitCode
        await rm(root, { recursive: true, force: true })
      }
    }).timeout(commandTimeout)
  }
})
