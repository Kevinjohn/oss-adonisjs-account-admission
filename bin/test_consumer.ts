import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  consumerUsage,
  effectiveFloor,
  failureExitCode,
  parseConsumerArgs,
  postgresSettings,
  type ConsumerOptions,
  type PostgresSettings,
} from './test_consumer_options.ts'
import {
  readSuiteInputs,
  suiteDependencies,
  suiteOverrides,
  suiteRuntimeClosure,
  verifyInstalledArchive,
  verifyOriginalPins,
  type SuiteInputs,
} from './helpers/consumer_suite_archives.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
let options: ConsumerOptions
let pgSettings: PostgresSettings | undefined
let suite: SuiteInputs | undefined
try {
  options = parseConsumerArgs(process.argv.slice(2))
  suite = await readSuiteInputs(
    process.env,
    '@kevinjohn/adonisjs-account-admission',
    'oss-adonisjs-account-admission'
  )
  if (suite && (options.profiles.length !== 1 || options.databases.length !== 1))
    throw new Error('Suite archive runs need one --profile and one --database')
  // This repository has no managed PostgreSQL cluster; point the run at one with DB_*.
  if (options.databases.includes('pg')) pgSettings = postgresSettings(process.env)
} catch (error) {
  console.error(`${(error as Error).message}\n${consumerUsage}`)
  process.exit(2)
}

// The child gets the signal too when it comes from the terminal. Either way, stop at the next
// step and let the cleanup below run instead of exiting with a schema and temp app left behind.
let interruptedBy: NodeJS.Signals | undefined
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    interruptedBy ??= signal
    process.exitCode = failureExitCode(interruptedBy)
  })

async function run(
  command: string,
  commandArgs: string[],
  cwd: string,
  env = process.env
): Promise<string> {
  let output = ''
  try {
    output = execFileSync(command, commandArgs, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } finally {
    // A signal that arrived during the synchronous call is delivered once the loop turns.
    await new Promise((resolveTurn) => setImmediate(resolveTurn))
  }
  if (interruptedBy) throw new Error(`Interrupted by ${interruptedBy}`)
  return output
}

const checkoutManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
  devDependencies: Record<string, string>
  packageManager?: string
}

// Account Kit is an exact pre-1.0 pin consumed from its release tarball: one version for both
// profiles. Assembler and TypeScript are optional peers used only by configure, which
// tests/configure.spec.ts covers; the runtime probes below do not load them.
const rangedPeers = [
  '@adonisjs/core',
  '@adonisjs/limiter',
  '@adonisjs/lucid',
  '@adonisjs/session',
  'luxon',
]

/**
 * The peer versions a profile installs: the newest in each declared range, or the lowest that
 * meets both the declared range and what the other floor peers require of it.
 */
async function peerVersions(
  selected: string,
  ranges: Record<string, string>
): Promise<Record<string, string>> {
  if (selected === 'latest')
    return Object.fromEntries(rangedPeers.map((name) => [name, ranges[name]]))
  const declared = Object.fromEntries(
    rangedPeers.map((name) => [name, effectiveFloor(ranges[name], []).version])
  )
  const requirements = await Promise.all(
    rangedPeers.map(async (name) => {
      const viewArgs = ['view', `${name}@${declared[name]}`, 'peerDependencies', '--json']
      if (options.offline) viewArgs.push('--offline')
      const listed = await run('pnpm', viewArgs, root)
      return [name, listed.trim() ? (JSON.parse(listed) as Record<string, string>) : {}] as const
    })
  )
  const versions: Record<string, string> = {}
  for (const name of rangedPeers) {
    const floor = effectiveFloor(
      ranges[name],
      requirements.flatMap(([from, peers]) =>
        peers[name] ? [{ from: `${from}@${declared[from]}`, range: peers[name] }] : []
      )
    )
    versions[name] = floor.version
    if (floor.raisedBy.length)
      console.log(
        `[consumer] floor: ${name} ${floor.version}, above the declared ${ranges[name]}, for ${floor.raisedBy.join(', ')}`
      )
  }
  return versions
}

// pg ships no types; declare the part used here, as tests/helpers/test_connection.ts does.
const { Client } = createRequire(import.meta.url)('pg') as {
  Client: new (options: PostgresSettings & { connectionTimeoutMillis: number }) => {
    connect(): Promise<void>
    query(sql: string): Promise<{ rows: Array<Record<string, string>> }>
    end(): Promise<void>
  }
}

/** Run one statement on the external PostgreSQL server, outside the consumer. */
async function postgres(sql: string): Promise<Array<Record<string, string>>> {
  const client = new Client({ ...pgSettings!, connectionTimeoutMillis: 10_000 })
  await client.connect()
  try {
    const result = await client.query(sql)
    return result.rows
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
    // Lucid's PostgreSQL lock is database-wide; this run owns its schema, so parallel runs need none.
    const runner = new MigrationRunner(db, app, { direction: 'up', disableLocks: true })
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
    await admission.revoke({ ...actor, userId })
    assert.equal(await admission.isAdmitted(userId), false)
    const page = await admission.list({ ...actor, status: 'approved' })
    assert.deepEqual(page.items.map((item) => item.userId), [actorId])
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
  if (suite) {
    if (options.packagePath)
      throw new Error('Do not combine --package with suite archive variables')
    tarballPath = suite.candidate.path
  } else if (options.packagePath) {
    tarballPath = resolve(root, options.packagePath)
  } else {
    await run('pnpm', ['build'], root)
    const packDir = join(workdir, 'pack')
    await run('pnpm', ['pack', '--pack-destination', packDir], root)
    const dirEntries = await readdir(packDir)
    const entries = dirEntries.filter((entry) => entry.endsWith('.tgz'))
    if (entries.length !== 1) throw new Error(`Expected one tarball in ${packDir}`)
    tarballPath = join(packDir, entries[0])
  }
  // Profiles follow the archive under test, which may not be this checkout.
  const packedManifest = JSON.parse(
    await run('tar', ['-xOf', tarballPath, 'package/package.json'], root)
  ) as { peerDependencies: Record<string, string> }
  const ranges = packedManifest.peerDependencies
  const accountKit = checkoutManifest.devDependencies['@kevinjohn/adonisjs-account-kit']
  const accountKitArchive = suite?.archives.find(
    (archive) => archive.name === '@kevinjohn/adonisjs-account-kit'
  )
  if (!suite && !accountKit.endsWith(`-${ranges['@kevinjohn/adonisjs-account-kit']}.tgz`))
    throw new Error(
      `The archive requires Account Kit ${ranges['@kevinjohn/adonisjs-account-kit']}; this checkout installs ${accountKit}`
    )

  for (const selected of options.profiles) {
    const appDir = join(workdir, selected)
    await mkdir(appDir, { recursive: true })
    await cp(tarballPath, join(appDir, 'package.tgz'))
    const versions = await peerVersions(selected, ranges)
    const sqlite = options.databases.includes('sqlite')
    const runtimeArchives = suite ? await suiteRuntimeClosure(suite.archives, suite.candidate) : []
    if (suite)
      await verifyOriginalPins(
        await Promise.all(
          suite.archives.map(async (archive) => ({
            path: archive.path,
            value: JSON.parse(
              await run('tar', ['-xOf', archive.path, 'package/package.json'], root)
            ),
          }))
        ),
        suite.archives
      )
    await writeFile(
      join(appDir, 'package.json'),
      JSON.stringify(
        {
          name: 'account-admission-consumer-probe',
          private: true,
          type: 'module',
          ...(checkoutManifest.packageManager
            ? { packageManager: checkoutManifest.packageManager }
            : {}),
          dependencies: {
            '@kevinjohn/adonisjs-account-admission': 'file:./package.tgz',
            '@kevinjohn/adonisjs-account-kit': suite
              ? `file:${accountKitArchive!.path}`
              : accountKit,
            ...(suite ? suiteDependencies(runtimeArchives) : {}),
            ...versions,
            // Only the selected engines' drivers, so no run leans on a driver it did not ask for.
            ...(sqlite
              ? { 'better-sqlite3': checkoutManifest.devDependencies['better-sqlite3'] }
              : {}),
            ...(pgSettings ? { pg: checkoutManifest.devDependencies['pg'] } : {}),
          },
        },
        null,
        2
      ) + '\n'
    )
    await writeFile(
      join(appDir, 'pnpm-workspace.yaml'),
      JSON.stringify(
        {
          allowBuilds: sqlite ? { 'better-sqlite3': true } : {},
          ...(suite ? { overrides: suiteOverrides(runtimeArchives) } : {}),
        },
        null,
        2
      ) + '\n'
    )

    // No overrides: an unmet peer between the selected versions fails the install, as it would
    // warn a consumer. Floor versions are exact, so cached metadata is enough for them.
    const installArgs = ['install', '--no-frozen-lockfile', '--strict-peer-dependencies']
    if (selected === 'floor') installArgs.push('--prefer-offline')
    if (options.offline) installArgs.push('--offline')
    const installOutput = await run('pnpm', installArgs, appDir)
    if (/unmet peer|issues with peer dependencies|ERR_PNPM_PEER_DEP/i.test(installOutput)) {
      throw new Error(`Consumer installation reported peer dependency issues:\n${installOutput}`)
    }
    if (suite)
      for (const archive of runtimeArchives)
        await verifyInstalledArchive(archive, join(appDir, 'node_modules', archive.name))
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

    await run('node', ['--input-type=module', '--eval', exportsProbe], appDir)
    console.log(`[consumer] PASS ${selected} packed exports`)

    for (const engine of options.databases) {
      const schema = `consumer_${selected}_${randomUUID().replaceAll('-', '')}`
      const env =
        engine === 'pg'
          ? {
              ...process.env,
              DB_CLIENT: 'pg',
              DB_SCHEMA: schema,
              DB_HOST: pgSettings!.host,
              DB_PORT: String(pgSettings!.port),
              DB_USER: pgSettings!.user,
              DB_PASSWORD: pgSettings!.password,
              DB_DATABASE: pgSettings!.database,
            }
          : {
              ...process.env,
              DB_CLIENT: 'better-sqlite3',
              SQLITE_FILENAME: join(appDir, 'tmp', 'db.sqlite3'),
            }
      await rm(join(appDir, 'database'), { recursive: true, force: true })
      await mkdir(join(appDir, 'tmp'), { recursive: true })
      let failure: unknown
      try {
        if (engine === 'pg') {
          const [{ server_version_num: version }] = await postgres('show server_version_num')
          if (Math.floor(Number(version) / 10_000) !== 16)
            throw new Error(`The consumer check needs PostgreSQL 16, found ${version}`)
          // Created inside the try, so a lost reply after the server committed is dropped too.
          await postgres(`create schema "${schema}"`)
        }
        await run('node', ['--input-type=module', '--eval', databaseProbe], appDir, env)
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
      if (suite)
        await writeFile(
          suite.evidencePath,
          JSON.stringify(
            {
              name: suite.candidate.name,
              version: suite.candidate.version,
              sha256: createHash('sha256')
                .update(await readFile(tarballPath))
                .digest('hex'),
              profile: selected,
              database: engine,
              archives: Object.fromEntries(
                runtimeArchives.map(({ name, sha256 }) => [name, sha256])
              ),
            },
            null,
            2
          ) + '\n'
        )
      console.log(`[consumer] PASS ${selected}/${engine} packed migrations and admission service`)
    }
  }
} catch (error) {
  // Report here rather than as an uncaught error, so an interrupted run keeps its signal's code.
  console.error(error)
  process.exitCode = failureExitCode(interruptedBy)
} finally {
  await rm(workdir, { recursive: true, force: true })
}
