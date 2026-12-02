import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { defineConfig as defineHashConfig, drivers as hashDrivers } from '@adonisjs/core/hash'
import { defineConfig as defineLimiterConfig, stores } from '@adonisjs/limiter'
import { defineConfig as defineDatabaseConfig } from '@adonisjs/lucid'
import type { Database } from '@adonisjs/lucid/database'
import type { ApplicationService } from '@adonisjs/core/types'
import { Hash } from '@adonisjs/core/hash'
import type { LimiterService } from '@adonisjs/limiter/types'
import { dropPostgresFixtureSchema, testClient, testConnection } from './test_connection.ts'

export interface TestApp {
  app: ApplicationService
  db: Database
  hash: Hash
  limiter: LimiterService
  migrationDirectory: string
  close(): Promise<void>
}

export interface BootOptions {
  sqlitePoolMax?: number
  admission?: { config?: unknown }
}

export async function bootTestApp(options: BootOptions = {}): Promise<TestApp> {
  const client = testClient()
  const sqliteDirectory =
    client === 'better-sqlite3' ? await mkdtemp(join(tmpdir(), 'account-admission-')) : null
  const sqliteFilename = sqliteDirectory ? join(sqliteDirectory, 'test.sqlite') : undefined
  const migrationDirectory = await mkdtemp(join(tmpdir(), 'account-admission-migrations-'))
  let postgresSchemaCreated = false

  const postgresSchema =
    client === 'pg' ? `account_schema_fixture_${randomUUID().replaceAll('-', '')}` : undefined
  const connection = testConnection(client, {
    migrationDirectory,
    sqliteFilename,
    sqlitePoolMax: options.sqlitePoolMax,
    postgresSchema,
    onPostgresSchemaCreated() {
      postgresSchemaCreated = true
    },
  })

  const factory = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: {
        providers: [
          () => import('@adonisjs/lucid/database_provider'),
          () => import('@adonisjs/limiter/limiter_provider'),
          () => import('@kevinjohn/adonisjs-account-kit/account_kit_provider'),
          ...(options.admission ? [() => import('../../providers/admission_provider.js')] : []),
        ],
      },
      config: {
        ...(options.admission?.config === undefined ? {} : { admission: options.admission.config }),
        database: defineDatabaseConfig({ connection: 'test', connections: { test: connection } }),
        limiter: defineLimiterConfig({ default: 'memory', stores: { memory: stores.memory({}) } }),
        // Tests hash many passwords; nothing checks hash strength.
        hash: defineHashConfig({
          default: 'scrypt',
          list: { scrypt: hashDrivers.scrypt({ cost: 2 }) },
        }),
      },
    })

  const ignitor = factory.create(new URL('../../', import.meta.url))
  const app = ignitor.createApp('console')

  try {
    await app.init()
    await app.boot()
    const db = await app.container.make('lucid.db')
    const hash = await app.container.make(Hash)
    const limiter = await app.container.make('limiter.manager')
    if (sqliteFilename) {
      await db.connection().rawQuery('PRAGMA journal_mode = WAL').exec()
    }

    return {
      app,
      db,
      hash,
      limiter,
      migrationDirectory,
      async close() {
        try {
          if (postgresSchema && postgresSchemaCreated) {
            await dropPostgresFixtureSchema(postgresSchema)
          }
        } finally {
          try {
            await ignitor.terminate()
          } finally {
            if (sqliteDirectory) await rm(sqliteDirectory, { recursive: true, force: true })
            await rm(migrationDirectory, { recursive: true, force: true })
          }
        }
      },
    }
  } catch (error) {
    let failure: unknown = error
    try {
      if (postgresSchema && postgresSchemaCreated) {
        await dropPostgresFixtureSchema(postgresSchema)
      }
    } catch (cleanupError) {
      failure = new AggregateError(
        [error, cleanupError],
        'Test app startup and fixture cleanup failed'
      )
    } finally {
      try {
        await ignitor.terminate()
      } catch (terminationError) {
        failure = new AggregateError(
          [failure, terminationError],
          'Test app startup and termination failed'
        )
      } finally {
        if (sqliteDirectory) await rm(sqliteDirectory, { recursive: true, force: true })
        await rm(migrationDirectory, { recursive: true, force: true })
      }
    }
    throw failure
  }
}
