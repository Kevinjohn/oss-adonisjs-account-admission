import { test } from '@japa/runner'
import {
  effectiveFloor,
  failureExitCode,
  parseConsumerArgs,
  postgresSettings,
} from '../../bin/test_consumer_options.ts'

const postgres = {
  CONSUMER_PG_EXTERNAL: '1',
  DB_HOST: '127.0.0.1',
  DB_PORT: '5432',
  DB_USER: 'postgres',
  DB_PASSWORD: '',
  DB_DATABASE: 'package_test',
}

test.group('test:consumer arguments', () => {
  test('defaults to every profile and database', ({ assert }) => {
    assert.deepEqual(parseConsumerArgs([]), {
      profiles: ['floor', 'latest'],
      databases: ['sqlite', 'pg'],
      packagePath: undefined,
      offline: false,
    })
    assert.deepInclude(parseConsumerArgs(['--candidate-tarball=a.tgz', '--database=pg']), {
      databases: ['pg'],
      packagePath: 'a.tgz',
    })
  })

  test('rejects unknown, repeated and stray arguments', ({ assert }) => {
    assert.throws(() => parseConsumerArgs(['--databse=sqlite']), 'Unknown argument --databse')
    assert.throws(
      () => parseConsumerArgs(['--database=pg', '--database=sqlite']),
      'Pass --database once'
    )
    assert.throws(
      () => parseConsumerArgs(['--package=a.tgz', '--candidate-tarball=b.tgz']),
      'Pass --package once'
    )
    assert.throws(() => parseConsumerArgs(['pg']), 'Unexpected argument pg')
    assert.throws(() => parseConsumerArgs(['--profile=newest']), 'Unknown profile newest')
    assert.throws(() => parseConsumerArgs(['--database=mysql']), 'Unknown database mysql')
  })

  test('accepts --offline only for the floor profile', ({ assert }) => {
    assert.isTrue(parseConsumerArgs(['--profile=floor', '--offline']).offline)
    assert.throws(() => parseConsumerArgs(['--offline']), '--offline needs --profile=floor')
    assert.throws(
      () => parseConsumerArgs(['--profile=latest', '--offline']),
      '--offline needs --profile=floor'
    )
  })
})

test.group('test:consumer PostgreSQL settings', () => {
  test('passes every documented setting through, with an empty password', ({ assert }) => {
    assert.deepEqual(postgresSettings(postgres), {
      host: '127.0.0.1',
      port: 5432,
      user: 'postgres',
      password: '',
      database: 'package_test',
    })
  })

  test('refuses to fall back to ambient PG* settings', ({ assert }) => {
    const partial = { ...postgres, DB_DATABASE: undefined, DB_PASSWORD: undefined }
    assert.throws(
      () => postgresSettings({ ...partial, PGDATABASE: 'production' }),
      'Set DB_DATABASE, DB_PASSWORD for the PostgreSQL consumer run'
    )
    assert.throws(
      () => postgresSettings({ ...postgres, CONSUMER_PG_EXTERNAL: undefined }),
      /CONSUMER_PG_EXTERNAL=1 .*without PostgreSQL, pass --database=sqlite/
    )
    for (const port of ['', 'abc', '0', '65536', '5432x'])
      assert.throws(() => postgresSettings({ ...postgres, DB_PORT: port }), /DB_PORT/)
  })
})

test.group('test:consumer floor versions', () => {
  test('keeps the declared floor when every floor peer accepts it', ({ assert }) => {
    assert.deepEqual(
      effectiveFloor('^7.0.0', [
        { from: '@adonisjs/limiter@3.0.0', range: '^7.0.0-next.1 || ^7.0.0' },
      ]),
      { version: '7.0.0', raisedBy: [] }
    )
  })

  test('raises the floor to what another floor peer requires', ({ assert }) => {
    assert.deepEqual(
      effectiveFloor('^3.0.0', [{ from: '@adonisjs/lucid@22.4.2', range: '^3.4.4' }]),
      { version: '3.4.4', raisedBy: ['@adonisjs/lucid@22.4.2 (^3.4.4)'] }
    )
  })

  test('fails when a requirement leaves the declared range', ({ assert }) => {
    assert.throws(
      () => effectiveFloor('^3.0.0', [{ from: 'x@1.0.0', range: '^4.0.0' }]),
      'x@1.0.0 needs ^4.0.0, outside the declared range ^3.0.0'
    )
    assert.throws(() => effectiveFloor('>=3.0.0', []), /Only caret ranges/)
  })
})

test('test:consumer exits with the signal code when interrupted', ({ assert }) => {
  assert.equal(failureExitCode('SIGINT'), 130)
  assert.equal(failureExitCode('SIGTERM'), 143)
  assert.equal(failureExitCode(undefined), 1)
})
