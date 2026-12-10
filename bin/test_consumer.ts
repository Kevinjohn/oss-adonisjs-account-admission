import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = new Map(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => {
      const [key, ...values] = arg.replace(/^--/, '').split('=')
      return [key, values.join('=')]
    })
)
const usage = 'Use --profile=floor|latest|all --database=sqlite|pg|all'
const profile = args.get('profile') ?? 'all'
const database = args.get('database') ?? 'all'
if (!['all', 'floor', 'latest'].includes(profile) || !['all', 'sqlite', 'pg'].includes(database)) {
  console.error(usage)
  process.exit(2)
}
const profiles = profile === 'all' ? ['floor', 'latest'] : [profile]
const databases = database === 'all' ? ['sqlite', 'pg'] : [database]
// This repository has no managed PostgreSQL cluster; point the run at one with the DB_* variables.
if (databases.includes('pg') && process.env.CONSUMER_PG_EXTERNAL !== '1') {
  console.error(
    'PostgreSQL consumer runs need CONSUMER_PG_EXTERNAL=1 and DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_DATABASE'
  )
  process.exit(2)
}

const run = (command: string, commandArgs: string[], cwd: string, env = process.env): string =>
  execFileSync(command, commandArgs, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

const packageManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
  devDependencies: Record<string, string>
  peerDependencies: Record<string, string>
  packageManager?: string
}

// Account Kit is an exact pre-1.0 pin consumed from its release tarball: one version for both profiles.
const rangedPeers = [
  '@adonisjs/core',
  '@adonisjs/limiter',
  '@adonisjs/lucid',
  '@adonisjs/session',
  'luxon',
]

/** The peer versions a profile installs: each declared floor, or the newest in each range. */
function peerVersions(selected: string): Record<string, string> {
  return Object.fromEntries(
    rangedPeers.map((name) => {
      const range = packageManifest.peerDependencies[name]
      const floor = /^\^(\d+\.\d+\.\d+)$/.exec(range)?.[1]
      if (!floor) throw new Error(`Expected a caret peer range for ${name}, found ${range}`)
      return [name, selected === 'floor' ? floor : range]
    })
  )
}

const pgConnection = () => ({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
})

// pg ships no types; declare the part used here, as tests/helpers/test_connection.ts does.
const { Client } = createRequire(import.meta.url)('pg') as {
  Client: new (options: ReturnType<typeof pgConnection>) => {
    connect(): Promise<void>
    query(sql: string): Promise<unknown>
    end(): Promise<void>
  }
}

/** Run one statement on the external PostgreSQL server, outside the consumer. */
async function postgres(sql: string): Promise<void> {
  const client = new Client(pgConnection())
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

const exportsProbe = `
    import assert from 'node:assert/strict'
    import { access } from 'node:fs/promises'
    import { registerHooks } from 'node:module'
    import { join } from 'node:path'

    const commandsUrl = import.meta.resolve('@kevinjohn/adonisjs-account-admission/commands')
    const loaded = new Set()
    const hook = registerHooks({
      load(url, context, next) {
        loaded.add(url)
        return next(url, context)
      },
    })
    const { defineCommands } = await import('@kevinjohn/adonisjs-account-admission/define_commands')
    const factory = defineCommands({ exclude: ['admission:revoke'] })
    assert.equal(loaded.has(commandsUrl), false)
    const loader = await factory()
    assert.equal(loaded.has(commandsUrl), true)
    hook.deregister()

    const root = await import('@kevinjohn/adonisjs-account-admission')
    const types = await import('@kevinjohn/adonisjs-account-admission/types')
    const errors = await import('@kevinjohn/adonisjs-account-admission/errors')
    const provider = await import('@kevinjohn/adonisjs-account-admission/admission_provider')
    const middleware = await import('@kevinjohn/adonisjs-account-admission/middleware/admission')
    const testing = await import('@kevinjohn/adonisjs-account-admission/testing')
    const commands = await import('@kevinjohn/adonisjs-account-admission/commands')

    assert.equal(typeof root.configure, 'function')
    assert.equal(typeof root.defineConfig, 'function')
    assert.equal(typeof root.createAdmissionMiddleware, 'function')
    assert.equal(typeof root.withInvitationEvidence, 'function')
    assert.equal(typeof root.withAdmissionCleanup, 'function')
    assert.equal(typeof provider.default, 'function')
    assert.equal(typeof testing.fakeAdmission, 'function')
    assert.deepEqual(Object.keys(types), [])
    assert.ok(root.createAdmissionMiddleware() instanceof middleware.default)

    for (const ErrorClass of [
      errors.E_ADMISSION_REQUIRED,
      errors.E_ADMISSION_CONFLICT,
      errors.E_ADMISSION_INVALID_TRANSITION,
      errors.E_ADMISSION_INVITATION_ALREADY_RECORDED,
      errors.E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED,
      errors.E_ADMISSION_FORBIDDEN,
      errors.E_ADMISSION_POST_COMMIT,
    ]) {
      assert.ok(ErrorClass.prototype instanceof errors.E_ADMISSION)
      assert.equal(root.errors[ErrorClass.code], ErrorClass)
    }

    await access(join(root.stubsRoot, 'config/admission.stub'))
    await access(join(root.stubsRoot, 'make/migration/create_account_admissions.stub'))

    const metadata = await commands.getMetaData()
    assert.deepEqual(
      metadata.map((entry) => entry.commandName).sort(),
      ['admission:approve', 'admission:bootstrap', 'admission:grant-invitation', 'admission:revoke']
    )

    assert.deepEqual(
      (await loader.getMetaData()).map((entry) => entry.commandName).sort(),
      ['admission:approve', 'admission:bootstrap', 'admission:grant-invitation']
    )
    for (const entry of metadata) {
      const expected =
        entry.commandName === 'admission:revoke' ? null : await commands.getCommand(entry)
      assert.equal(await loader.getCommand(entry), expected)
    }

    await assert.rejects(
      import('@kevinjohn/adonisjs-account-admission/src/domain'),
      { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }
    )
  `

// Boots an app on the packed provider, renders the Account Kit and packed admission migrations
// into it, migrates the selected database and drives one admission through the service.
const databaseProbe = `
  import assert from 'node:assert/strict'
  import { randomBytes } from 'node:crypto'
  import { pathToFileURL } from 'node:url'
  import { IgnitorFactory } from '@adonisjs/core/factories'
  import { defineConfig as defineLimiterConfig, stores } from '@adonisjs/limiter'
  import { defineConfig as defineDatabaseConfig } from '@adonisjs/lucid'
  import { MigrationRunner } from '@adonisjs/lucid/migration'
  import { defineConfig as defineKitConfig, stubsRoot as kitStubs } from '@kevinjohn/adonisjs-account-kit'
  import { createSqlUsersAdapter } from '@kevinjohn/adonisjs-account-kit/adapters/sql'
  import { defineConfig, stubsRoot } from '@kevinjohn/adonisjs-account-admission'

  const env = process.env
  const connection =
    env.DB_CLIENT === 'pg'
      ? {
          client: 'pg',
          searchPath: [env.DB_SCHEMA],
          connection: {
            host: env.DB_HOST,
            port: Number(env.DB_PORT),
            user: env.DB_USER,
            password: env.DB_PASSWORD,
            database: env.DB_DATABASE,
          },
        }
      : {
          client: 'better-sqlite3',
          connection: { filename: env.SQLITE_FILENAME },
          useNullAsDefault: true,
          pool: {
            afterCreate(sqlite, done) {
              sqlite.pragma('foreign_keys = ON')
              done(null, sqlite)
            },
          },
        }
  const allow = async () => true
  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: {
        providers: [
          () => import('@adonisjs/lucid/database_provider'),
          () => import('@adonisjs/limiter/limiter_provider'),
          () => import('@kevinjohn/adonisjs-account-kit/account_kit_provider'),
          () => import('@kevinjohn/adonisjs-account-admission/admission_provider'),
        ],
      },
      config: {
        database: defineDatabaseConfig({ connection: 'main', connections: { main: connection } }),
        limiter: defineLimiterConfig({ default: 'memory', stores: { memory: stores.memory({}) } }),
        account_kit: defineKitConfig({
          users: createSqlUsersAdapter({ table: 'users' }),
          limiterSecret: randomBytes(32).toString('hex'),
          registration: { availability: 'open' },
          enabled: [],
          urls: {},
          notify: {},
        }),
        admission: defineConfig({ approval: { required: true, authorize: { decide: allow, list: allow } } }),
      },
    })
    .create(pathToFileURL(process.cwd() + '/'))
  const app = ignitor.createApp('console')
  try {
    await app.init()
    await app.boot()
    const db = await app.container.make('lucid.db')
    await db.connection().schema.createTable('users', (table) => {
      table.increments('id')
      table.string('email', 254).notNullable().unique()
      table.string('password').nullable()
      table.timestamp('created_at').notNullable()
    })

    const stubs = await app.stubs.create()
    const column = (name) => "table.integer('" + name + "').unsigned()"
    const migration = (path) => ({
      path,
      usersTable: JSON.stringify('users'),
      userIdColumn: column('user_id'),
      tokenableIdColumn: column('tokenable_id'),
      inviterIdColumn: column('inviter_id'),
      actorIdColumn: column('approval_actor_id'),
    })
    // Account Kit's migrations in the order its configure publishes them, then the packed one.
    const migrations = [
      ...[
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
      ].map((name) => [kitStubs, name]),
      [stubsRoot, 'create_account_admissions'],
    ]
    const start = Date.now()
    for (const [index, [source, name]] of migrations.entries()) {
      const stub = await stubs.build('make/migration/' + name + '.stub', { source })
      await stub.generate({ migration: migration(start + index + '_' + name + '.ts') })
    }
    const runner = new MigrationRunner(db, app, { direction: 'up' })
    await runner.run()
    if (runner.error) throw runner.error
    const migrated = Object.values(runner.migratedFiles)
    assert.equal(migrated.length, migrations.length)
    assert.ok(migrated.every((file) => file.status === 'completed'))

    const now = new Date()
    const insert = async (email) => {
      await db.table('users').insert({ email, email_verified_at: now, created_at: now })
      return (await db.from('users').where('email', email).first()).id
    }
    const actorId = await insert('approver@example.test')
    const userId = await insert('person@example.test')

    const admission = await app.container.make('admission')
    assert.equal((await import('@kevinjohn/adonisjs-account-admission/services/main')).default, admission)
    await admission.operator.approve({ email: 'approver@example.test' })
    assert.equal(await admission.isAdmitted(userId), false)
    const actor = { credential: 'trusted', actorId }
    const approved = await admission.approve({ ...actor, userId })
    assert.equal(approved.approval.status, 'approved')
    assert.equal(approved.approval.actorId, actorId)
    assert.equal(await admission.isAdmitted(userId), true)
    const page = await admission.list({ ...actor, status: 'approved' })
    assert.deepEqual(page.items.map((item) => item.userId).sort(), [actorId, userId].sort())
    await admission.revoke({ ...actor, userId })
    assert.equal(await admission.isAdmitted(userId), false)
    assert.equal((await admission.record(userId)).approval.status, 'revoked')
    const stored = await db.from('account_admissions').where('user_id', userId).first()
    assert.equal(stored.approval_status, 'revoked')
  } finally {
    await ignitor.terminate()
  }
`

const workdir = await mkdtemp(join(tmpdir(), 'account_admission_consumer_'))

try {
  let tarballPath: string
  const explicitTarball = args.get('package') ?? args.get('candidate-tarball')
  if (explicitTarball) {
    tarballPath = resolve(root, explicitTarball)
  } else {
    run('pnpm', ['build'], root)
    const packDir = join(workdir, 'pack')
    run('pnpm', ['pack', '--pack-destination', packDir], root)
    const dirEntries = await readdir(packDir)
    const entries = dirEntries.filter((entry) => entry.endsWith('.tgz'))
    if (entries.length !== 1) throw new Error(`Expected one tarball in ${packDir}`)
    tarballPath = join(packDir, entries[0])
  }

  for (const selected of profiles) {
    const appDir = join(workdir, selected)
    await mkdir(appDir, { recursive: true })
    await cp(tarballPath, join(appDir, 'package.tgz'))
    const versions = peerVersions(selected)
    await writeFile(
      join(appDir, 'package.json'),
      JSON.stringify(
        {
          name: 'account-admission-consumer-probe',
          private: true,
          type: 'module',
          ...(packageManifest.packageManager
            ? { packageManager: packageManifest.packageManager }
            : {}),
          dependencies: {
            '@kevinjohn/adonisjs-account-admission': 'file:./package.tgz',
            '@kevinjohn/adonisjs-account-kit':
              packageManifest.devDependencies['@kevinjohn/adonisjs-account-kit'],
            ...versions,
            'better-sqlite3': packageManifest.devDependencies['better-sqlite3'],
            'pg': packageManifest.devDependencies['pg'],
          },
        },
        null,
        2
      ) + '\n'
    )
    // Pin transitive copies to the profile too, so the floor run cannot pick up a newer peer.
    await writeFile(
      join(appDir, 'pnpm-workspace.yaml'),
      JSON.stringify({ overrides: versions, allowBuilds: { 'better-sqlite3': true } }, null, 2) +
        '\n'
    )

    // Cached registry metadata could hide a newer release from the latest profile.
    const installArgs = ['install', '--no-frozen-lockfile']
    if (selected === 'floor') installArgs.push('--prefer-offline')
    if (args.has('offline')) installArgs.push('--offline')
    const installOutput = run('pnpm', installArgs, appDir)
    if (/unmet peer|issues with peer dependencies|ERR_PNPM_PEER_DEP/i.test(installOutput)) {
      throw new Error(`Consumer installation reported peer dependency issues:\n${installOutput}`)
    }
    const resolved: string[] = []
    for (const name of rangedPeers) {
      const installed = JSON.parse(
        await readFile(join(appDir, 'node_modules', name, 'package.json'), 'utf8')
      ) as { version: string }
      if (selected === 'floor' && installed.version !== versions[name])
        throw new Error(`floor: ${name} resolved ${installed.version}, expected ${versions[name]}`)
      resolved.push(`${name}@${installed.version}`)
    }
    console.log(`[consumer] ${selected} peers: ${resolved.join(', ')}`)

    run('node', ['--input-type=module', '--eval', exportsProbe], appDir)
    console.log(`[consumer] PASS ${selected} packed exports`)

    for (const engine of databases) {
      const schema = `consumer_${selected}_${randomUUID().replaceAll('-', '')}`
      const env =
        engine === 'pg'
          ? { ...process.env, DB_CLIENT: 'pg', DB_SCHEMA: schema }
          : {
              ...process.env,
              DB_CLIENT: 'better-sqlite3',
              SQLITE_FILENAME: join(appDir, 'tmp', 'db.sqlite3'),
            }
      await rm(join(appDir, 'database'), { recursive: true, force: true })
      await mkdir(join(appDir, 'tmp'), { recursive: true })
      if (engine === 'pg') await postgres(`create schema "${schema}"`)
      let failure: unknown
      try {
        run('node', ['--input-type=module', '--eval', databaseProbe], appDir, env)
      } catch (error) {
        failure = error
      }
      if (engine === 'pg') {
        try {
          await postgres(`drop schema if exists "${schema}" cascade`)
        } catch (error) {
          failure =
            failure === undefined
              ? error
              : new AggregateError([failure, error], 'The probe and its schema cleanup failed')
        }
      }
      if (failure !== undefined) throw failure
      console.log(`[consumer] PASS ${selected}/${engine} packed migrations and admission service`)
    }
  }
} finally {
  await rm(workdir, { recursive: true, force: true })
}
