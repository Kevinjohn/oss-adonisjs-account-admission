import { rejects } from 'node:assert/strict'
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from '@japa/runner'
import type { FileSystem } from '@japa/file-system'
import { ListLoader } from '@adonisjs/core/ace'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import Configure from '@adonisjs/core/commands/configure'

// Each test runs a full ace command; V8 coverage instrumentation roughly triples its time.
const commandTimeout = process.env.NODE_V8_COVERAGE ? 30_000 : 10_000
const migrationPrompt = 'Select the Lucid migration directory'
const middlewarePath = '@kevinjohn/adonisjs-account-admission/middleware/admission'
const kernel = `import router from '@adonisjs/core/services/router'
import server from '@adonisjs/core/services/server'

server.use([() => import('#middleware/server_middleware')])
router.use([() => import('#middleware/router_middleware')])
export const middleware = router.named({
  auth: () => import('#middleware/auth_middleware'),
})
`
const multipleLucidPaths = `import { defineConfig } from '@adonisjs/lucid'
export default defineConfig({ connection: 'sqlite', connections: {
  sqlite: { client: 'better-sqlite3', migrations: { paths: ['database/migrations', 'database/tenant'] } },
} })`

test.group('admission configure', () => {
  async function fixture(
    fs: FileSystem,
    chooseMigration?: { index: number; before?: () => Promise<void> }
  ) {
    const root = fs.basePath
    await fs.createJson('package.json', {
      type: 'module',
      devDependencies: { '@adonisjs/assembler': '8.5.2' },
    })
    await fs.createJson('tsconfig.json', {})
    await fs.create(
      'adonisrc.ts',
      "import { defineConfig } from '@adonisjs/core/app'\nexport default defineConfig({ providers: [] })\n"
    )
    await symlink(
      fileURLToPath(new URL('../node_modules', import.meta.url)),
      join(root, 'node_modules')
    )
    await fs.mkdir('config')
    await fs.mkdir('database/migrations')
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
      const streams = [process.stdin, process.stdout].map((stream) => ({
        stream,
        original: Object.getOwnPropertyDescriptor(stream, 'isTTY'),
      }))
      try {
        for (const { stream } of streams)
          Object.defineProperty(stream, 'isTTY', {
            value: chooseMigration !== undefined,
            configurable: true,
          })
        const ace = ignitor.ace()
        let promptPending = false
        if (chooseMigration !== undefined) {
          ace.configure(async (app) => {
            const aceKernel = await app.container.make('ace')
            const prompt = aceKernel.prompt
              .trap(migrationPrompt)
              .chooseOption(chooseMigration.index)
            const handle = prompt.handle.bind(prompt)
            prompt.handle = async (options) => {
              await chooseMigration.before?.()
              return handle(options)
            }
            app.terminating(() => {
              promptPending = aceKernel.prompt.traps.prompts.has(migrationPrompt)
            })
          })
        }
        await ace.handle(['configure', packageName, ...args])
        return { prompted: chooseMigration !== undefined && !promptPending }
      } finally {
        for (const { stream, original } of streams) {
          if (original) Object.defineProperty(stream, 'isTTY', original)
          else Reflect.deleteProperty(stream, 'isTTY')
        }
        if (DB_CONNECTION !== undefined) process.env.DB_CONNECTION = DB_CONNECTION
        if (ENV_PATH !== undefined) process.env.ENV_PATH = ENV_PATH
      }
    }
    return { root, run }
  }

  test('renders the migration for the chosen table and id type and registers the module', async ({
    assert,
    fs,
  }) => {
    const { root, run } = await fixture(fs)
    try {
      await fs.create('start/kernel.ts', kernel)
      const printed: string[] = []
      const log = console.log
      console.log = (...parts: unknown[]) => printed.push(parts.join(' '))
      try {
        await run('--users-table=members', '--user-id-type=uuid')
      } finally {
        console.log = log
      }
      assert.isTrue(printed.some((line) => line.includes('node ace migration:run')))
      const migrationEntries = await fs.readDir('database/migrations')
      const migrations = migrationEntries.map((entry) => entry.path)
      assert.lengthOf(migrations, 1)
      assert.match(migrations[0], /^\d+_create_account_admissions_table\.ts$/)
      const migration = await fs.contents(`database/migrations/${migrations[0]}`)
      assert.include(migration, "table.uuid('user_id').nullable().unique()")
      assert.include(migration, "table.string('bootstrap_email', 254).nullable().unique()")
      assert.include(migration, "table.uuid('approval_actor_id').nullable()")
      assert.equal(migration.match(/inTable\("members"\)/g)?.length, 2)
      assert.notInclude(migration, '{{')

      const config = await fs.contents('config/admission.ts')
      assert.include(config, "from '@kevinjohn/adonisjs-account-admission'")
      assert.include(config, 'defineConfig(')
      const rc = await fs.contents('adonisrc.ts')
      assert.include(rc, '@kevinjohn/adonisjs-account-admission/admission_provider')
      assert.include(rc, '@kevinjohn/adonisjs-account-admission/commands')
      const registered = await fs.contents('start/kernel.ts')
      assert.include(registered, `admission: () => import('${middlewarePath}')`)
      for (const line of kernel.split('\n').filter(Boolean)) assert.include(registered, line)
      await run()
      assert.equal(await fs.contents('start/kernel.ts'), registered)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('leaves the host-owned {key} alias in the named stack unchanged')
    .with([{ key: 'admission' }, { key: "'admission'" }])
    .timeout(commandTimeout)
    .run(async ({ assert, fs }, { key }) => {
      const { run } = await fixture(fs)
      const custom = kernel.replace('  auth:', `  ${key}:`)
      await fs.create('start/kernel.ts', custom)
      await run()
      assert.equal(await fs.contents('start/kernel.ts'), custom)
      assert.isTrue(await fs.exists('config/admission.ts'))
    })

  test('never overwrites the config or adds a second migration', async ({ assert, fs }) => {
    const { root, run } = await fixture(fs)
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

  test('warns that {flag} is ignored when the migration exists and keeps the file')
    .with([{ flag: '--users-table=members' }, { flag: '--user-id-type=uuid' }])
    .timeout(commandTimeout)
    .run(async ({ assert, fs }, { flag }) => {
      const { root, run } = await fixture(fs)
      const printed: string[] = []
      const log = console.log
      const runLogged = async (...args: string[]) => {
        printed.length = 0
        console.log = (...parts: unknown[]) => printed.push(parts.join(' '))
        try {
          await run(...args)
        } finally {
          console.log = log
        }
        return printed.filter((line) => line.includes('Ignored'))
      }
      try {
        await run()
        const [file] = await readdir(join(root, 'database/migrations'))
        const path = join(root, 'database/migrations', file)
        const migration = await readFile(path, 'utf8')

        const warnings = await runLogged(flag)
        assert.lengthOf(warnings, 1)
        const [warning] = warnings
        assert.include(warning, `Ignored ${flag.split('=')[0]} because database/migrations/${file}`)
        assert.include(warning, 'never applied, delete it and run configure again')
        assert.include(warning, 'forward migration')
        assert.equal(await readFile(path, 'utf8'), migration)
        assert.deepEqual(await runLogged(), [])
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

  test('keeps the Account Kit migration and existing provider and command imports on upgrade', async ({
    assert,
    fs,
  }) => {
    const { root, run } = await fixture(fs)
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
const shared = { preloads: [] }
export default defineConfig({
  ...shared,
  providers: [
    { file: () => import('@kevinjohn/adonisjs-account-kit/account_kit_provider'), environment: ['web', 'console'] },
    () => import("@kevinjohn/adonisjs-account-admission/admission_provider"),
  ],
  commands: [() => { return import("@kevinjohn/adonisjs-account-admission/commands") }],
})`
      )
      await run()
      const rc = await readFile(join(root, 'adonisrc.ts'), 'utf8')
      assert.equal(rc.split('@kevinjohn/adonisjs-account-admission/admission_provider').length, 2)
      assert.equal(rc.split('@kevinjohn/adonisjs-account-admission/commands').length, 2)
      assert.include(rc, '@kevinjohn/adonisjs-account-kit/account_kit_provider')
      assert.include(rc, '...shared')
      assert.deepEqual(await readdir(migrations), [legacy])
      assert.equal(await readFile(join(migrations, legacy), 'utf8'), ownMigration)
      assert.equal(await readFile(join(root, 'config/admission.ts'), 'utf8'), ownConfig)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('keeps {name} defineCommands loader and its exclusions on rerun')
    .with([
      {
        name: 'an aliased',
        binding: '{ defineCommands as admissionCommands }',
        filtered: "admissionCommands({ exclude: ['admission:bootstrap'] })",
      },
      {
        name: 'a namespace-imported',
        binding: '* as admission',
        filtered: "admission.defineCommands({ exclude: ['admission:bootstrap'] })",
      },
    ])
    .timeout(commandTimeout)
    .run(async ({ assert, fs }, { binding, filtered }) => {
      const { root, run } = await fixture(fs)
      const previousExitCode = process.exitCode
      try {
        await run()
        await writeFile(
          join(root, 'adonisrc.ts'),
          `import { defineConfig } from '@adonisjs/core/app'
import ${binding} from '@kevinjohn/adonisjs-account-admission/define_commands'
export default defineConfig({
  providers: [() => import('@kevinjohn/adonisjs-account-admission/admission_provider')],
  commands: [() => import('@adonisjs/core/commands'), ${filtered}],
})
`
        )
        process.exitCode = undefined
        await run()
        assert.equal(process.exitCode, 0)
        const rc = await readFile(join(root, 'adonisrc.ts'), 'utf8')
        assert.include(rc, filtered)
        assert.include(rc, "() => import('@adonisjs/core/commands')")
        assert.notInclude(rc, '@kevinjohn/adonisjs-account-admission/commands')

        // Load the registry as Ace would, with the package specifiers pointing at this checkout.
        const loadable = join(root, 'adonisrc_loadable.ts')
        await writeFile(
          loadable,
          rc
            .replace(
              '@kevinjohn/adonisjs-account-admission/define_commands',
              new URL('../src/define_commands.ts', import.meta.url).href
            )
            .replaceAll(
              '@kevinjohn/adonisjs-account-admission/commands',
              new URL('../commands/main.ts', import.meta.url).href
            )
        )
        const { default: config } = await import(pathToFileURL(loadable).href)
        const names: string[] = []
        for (const entry of config.commands.slice(1)) {
          const loader = await entry()
          for (const { commandName } of await loader.getMetaData()) names.push(commandName)
        }
        assert.deepEqual(names, [
          'admission:approve',
          'admission:grant-invitation',
          'admission:revoke',
        ])
      } finally {
        process.exitCode = previousExitCode
        await rm(root, { recursive: true, force: true })
      }
    })

  test('installs after users in the primary Lucid path, runs with foreign keys, and preserves the migration on rerun', async ({
    assert,
    fs,
  }) => {
    const { root, run } = await fixture(fs)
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
    fs,
  }) => {
    const { root, run } = await fixture(fs)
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
    fs,
  }) => {
    const { root, run } = await fixture(fs)
    const previousExitCode = process.exitCode
    const errors: string[] = []
    const logError = console.error
    try {
      await mkdir(join(root, 'database/tenant'))
      await fs.create('start/kernel.ts', kernel)
      await fs.create('config/database.ts', multipleLucidPaths)
      console.error = (...parts: unknown[]) => errors.push(parts.join(' '))
      await run()
      console.error = logError
      assert.equal(process.exitCode, 1)
      assert.isTrue(
        errors.some(
          (line) => line.includes('several migration paths') && line.includes('Nothing was written')
        )
      )
      await rejects(readFile(join(root, 'config', 'admission.ts'), 'utf8'), { code: 'ENOENT' })
      assert.equal(await fs.contents('start/kernel.ts'), kernel)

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

  test('prompts for a verified Lucid path in a terminal after handling an explicit flag', async ({
    assert,
    fs,
  }) => {
    const { run } = await fixture(fs, { index: 1 })
    const previousExitCode = process.exitCode
    try {
      await fs.create('config/database.ts', multipleLucidPaths)
      const explicit = await run('--migration-directory=database/other')
      assert.isFalse(explicit.prompted)
      assert.equal(process.exitCode, 1)
      assert.isFalse(await fs.exists('config/admission.ts'))

      const interactive = await run()
      assert.isTrue(interactive.prompted)
      assert.equal(process.exitCode, 0)
      assert.lengthOf(await fs.readDir('database/tenant'), 1)
      assert.lengthOf(await fs.readDir('database/migrations'), 0)
    } finally {
      process.exitCode = previousExitCode
    }
  }).timeout(commandTimeout)

  test('refuses an interactive choice when the configured paths change before confirmation', async ({
    assert,
    fs,
  }) => {
    const { run } = await fixture(fs, {
      index: 1,
      before: () =>
        fs.create(
          'config/database.ts',
          multipleLucidPaths.replace("'database/migrations'", "'database/landlord'")
        ),
    })
    const previousExitCode = process.exitCode
    try {
      await fs.create('config/database.ts', multipleLucidPaths)
      const result = await run()
      assert.isTrue(result.prompted)
      assert.equal(process.exitCode, 1)
      assert.isFalse(await fs.exists('config/admission.ts'))
      assert.lengthOf(await fs.readDir('database/tenant'), 0)
    } finally {
      process.exitCode = previousExitCode
    }
  }).timeout(commandTimeout)

  test('installs into the --migration-directory named for a dynamic Lucid path', async ({
    assert,
    fs,
  }) => {
    const { root, run } = await fixture(fs)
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

  test('refuses a syntactically invalid Lucid config without writing any files', async ({
    assert,
    fs,
  }) => {
    const { run } = await fixture(fs)
    const previousExitCode = process.exitCode
    try {
      const rc = await fs.contents('adonisrc.ts')
      await fs.create('start/kernel.ts', kernel)
      const broken = multipleLucidPaths.replace(/\)$/, '')
      await fs.create('config/database.ts', broken)

      await run('--migration-directory=database/tenant')

      assert.equal(process.exitCode, 1)
      assert.isFalse(await fs.exists('config/admission.ts'))
      assert.isFalse(await fs.exists('database/tenant'))
      assert.lengthOf(await fs.readDir('database/migrations'), 0)
      assert.equal(await fs.contents('adonisrc.ts'), rc)
      assert.equal(await fs.contents('start/kernel.ts'), kernel)
      assert.equal(await fs.contents('config/database.ts'), broken)
    } finally {
      process.exitCode = previousExitCode
    }
  }).timeout(commandTimeout)

  test('uses the literal connection default only when the environment value is absent', async ({
    assert,
    fs,
  }) => {
    const { run } = await fixture(fs)
    const previousExitCode = process.exitCode
    try {
      const rc = await fs.contents('adonisrc.ts')
      await fs.create(
        'config/database.ts',
        `import { defineConfig } from '@adonisjs/lucid'
import env from '#start/env'
export default defineConfig({ connection: env.get('DB_CONNECTION', 'sqlite'), connections: {
  sqlite: { client: 'better-sqlite3', migrations: { paths: [] } },
} })`
      )
      await fs.create('deployment/.env.production', 'DB_CONNECTION=sqlite\nDB_CONNECTION=sqlite\n')
      const flags = ['--env=NODE_ENV=production', '--env=ENV_PATH=deployment']
      await run(...flags)
      assert.equal(process.exitCode, 1)
      assert.isFalse(await fs.exists('config/admission.ts'))
      assert.lengthOf(await fs.readDir('database/migrations'), 0)
      assert.equal(await fs.contents('adonisrc.ts'), rc)

      await fs.create('deployment/.env.production', 'OTHER_SETTING=sqlite\n')
      await run(...flags)
      assert.equal(process.exitCode, 0)
      assert.isTrue(await fs.exists('config/admission.ts'))
      assert.lengthOf(await fs.readDir('database/migrations'), 1)
    } finally {
      process.exitCode = previousExitCode
    }
  }).timeout(commandTimeout)

  test('refuses a selected path that lacks the admission migration another configured path holds', async ({
    assert,
    fs,
  }) => {
    const { root, run } = await fixture(fs)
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
      await rejects(readFile(join(root, 'config', 'admission.ts'), 'utf8'), { code: 'ENOENT' })
    } finally {
      console.error = logError
      process.exitCode = previousExitCode
      await rm(root, { recursive: true, force: true })
    }
  }).timeout(commandTimeout)

  test('refuses an unsupported id type without writing', async ({ assert, fs }) => {
    const { root, run } = await fixture(fs)
    try {
      // Ace reports the failure through the process exit code; keep the test run's own.
      const previousExitCode = process.exitCode
      await run('--user-id-type=bigint')
      assert.equal(process.exitCode, 1)
      process.exitCode = previousExitCode
      assert.lengthOf(await readdir(join(root, 'database', 'migrations')), 0)
      await rejects(readFile(join(root, 'config', 'admission.ts'), 'utf8'), { code: 'ENOENT' })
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
      name: 'a Lucid path list with an unknown path even in a terminal',
      chooseMigration: { index: 0 },
      database: `import { defineConfig } from '@adonisjs/lucid'
const otherPath = 'database/custom'
export default defineConfig({ connection: 'sqlite', connections: {
  sqlite: { client: 'better-sqlite3', migrations: { paths: ['database/migrations', otherPath] } },
} })`,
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
      name: 'registration arrays inherited from a spread',
      rc: `import { defineConfig } from '@adonisjs/core/app'
const shared = { providers: [() => import('@adonisjs/lucid/database_provider')], commands: [] }
export default defineConfig({ ...shared })`,
      message: /after the last spread/,
    },
    {
      name: 'a spread after the registration arrays',
      rc: `import { defineConfig } from '@adonisjs/core/app'
const shared = { providers: [() => import('@adonisjs/lucid/database_provider')] }
export default defineConfig({ providers: [], commands: [], ...shared })`,
      message: /after the last spread/,
    },
    {
      name: 'quoted registration keys',
      rc: `import { defineConfig } from '@adonisjs/core/app'
export default defineConfig({ 'providers': [() => import('@adonisjs/lucid/database_provider')], 'commands': [] })`,
      message: /unquoted providers/,
    },
    {
      name: 'a computed registration key',
      rc: `import { defineConfig } from '@adonisjs/core/app'
const key = 'providers'
export default defineConfig({ [key]: [], commands: [] })`,
      message: /static config property names/,
    },
    {
      name: 'a non-exported defineConfig call before the active config',
      rc: `import { defineConfig } from '@adonisjs/core/app'
const testing = defineConfig({ providers: [], commands: [] })
export default defineConfig({ providers: [], commands: [] })`,
      message: /first defineConfig call/,
    },
    {
      name: 'a provider loader that calls a helper',
      rc: `import { defineConfig } from '@adonisjs/core/app'
const load = () => import('@adonisjs/lucid/database_provider')
export default defineConfig({ providers: [() => load()], commands: [] })`,
      message: /provider entries must use literal imports/,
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
    test(`configure refuses ${input.name} without writing`, async ({ assert, fs }) => {
      const { root, run } = await fixture(
        fs,
        'chooseMigration' in input ? input.chooseMigration : undefined
      )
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
        const result = await run(...args)
        assert.isFalse(result.prompted)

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
