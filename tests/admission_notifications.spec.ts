import { RuntimeException } from '@adonisjs/core/exceptions'
import { E_ACCOUNT_KIT_POST_COMMIT } from '@kevinjohn/adonisjs-account-kit/errors'
import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import { test } from '@japa/runner'
import type { AdmissionNotification } from '../src/types.ts'
import { E_ADMISSION_POST_COMMIT } from '../src/errors.ts'
import { withAdmissionNotification } from '../src/notifications.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allRequirements, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser } from './helpers/fakes.ts'
import { locksRows } from './helpers/dialect.ts'

test.group('admission events', (group) => {
  const kit = useAdmissionApp(group)

  test('a request from an account with a decision emits nothing', async ({ assert }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(
      kit,
      { ...allRequirements, onEvent: async (event) => void events.push(event) },
      { authentication: { strategy: 'session', guard: 'web' } }
    )
    for (const [email, approval] of [
      ['ted.kord@example.test', 'approved'],
      ['jaime.reyes@example.test', 'rejected'],
    ] as const) {
      const person = await insertUser(kit, { email })
      await writeAdmissionRow(kit, person.id, { invited: true, approval })
      const record = await admission.request({ userId: person.id, revision: null })
      assert.isNull(record.requestedAt)
    }
    assert.deepEqual(events, [])
  })

  test('carry ids only, a fresh operation id each, after commit', async ({ assert }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(
      kit,
      {
        ...allRequirements,
        onEvent: async (event) => {
          // After commit: the change is visible outside the operation's transaction.
          const row = await kit.db.from('account_admissions').where('user_id', event.userId).first()
          assert.isNotNull(row)
          events.push(event)
        },
      },
      { authentication: { strategy: 'session', guard: 'web' } }
    )
    const actor = await insertUser(kit, { email: 'actor@example.test' })
    await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
    const person = await insertUser(kit)
    await admission.request({ userId: person.id, revision: null })
    await admission.operator.grantInvitation({ email: person.email })
    await admission.approve({ credential: 'trusted', actorId: actor.id, userId: person.id })

    assert.deepEqual(
      events.map((event) => event.type),
      ['admission.requested', 'admission.invitation_granted', 'admission.approved']
    )
    const allowed = ['type', 'userId', 'actorId', 'operationId', 'source']
    for (const event of events) {
      assert.includeMembers(allowed, Object.keys(event))
      assert.match(event.operationId, /^[0-9a-f-]{36}$/)
    }
    assert.lengthOf(new Set(events.map((event) => event.operationId)), 3)
  })

  test('a failing hook leaves each change committed', async ({ assert }) => {
    const observer = new Error('hook down')
    const { admission } = await makeAdmission(
      kit,
      {
        ...allRequirements,
        onEvent: async () => {
          throw observer
        },
      },
      { authentication: { strategy: 'session', guard: 'web' } }
    )
    const person = await insertUser(kit, { email: 'matt.murdock@example.test' })
    const error = await admission
      .request({ userId: person.id, revision: null })
      .catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ADMISSION_POST_COMMIT)
    const fault = error as InstanceType<typeof E_ADMISSION_POST_COMMIT>
    assert.deepEqual(fault.cause, { kind: 'observer', observer })
    await assert.rejects(
      () => admission.operator.grantInvitation({ email: person.email }),
      E_ADMISSION_POST_COMMIT
    )
    const row = await kit.db.from('account_admissions').where('user_id', person.id).first()
    assert.isNotNull(row.requested_at)
    assert.isNotNull(row.invitation_recorded_at)
    // A repeat request changes nothing and emits nothing, so the hook cannot fail it.
    const repeat = await admission.request({ userId: person.id, revision: null })
    assert.isNotNull(repeat.requestedAt)
  })

  for (const failObserver of [false, true]) {
    test(`delivers once after a Kit commit listener throws (${failObserver ? 'observer fails' : 'observer succeeds'})`, async ({
      assert,
    }) => {
      const commitFault = new Error('commit listener failed')
      const eventFault = new Error('event observer failed')
      const events: AdmissionNotification[] = []
      const { admission } = await makeAdmission(
        kit,
        {
          ...allRequirements,
          onEvent: async (event) => {
            const row = await kit.db
              .from('account_admissions')
              .where('user_id', event.userId)
              .first()
            assert.isNotNull(row?.requested_at)
            events.push(event)
            if (failObserver) throw eventFault
          },
        },
        {
          authentication: {
            strategy: 'session',
            guard: 'web',
            canAccess: async (_user, trx) => {
              trx!.on('commit', () => {
                throw commitFault
              })
              return true
            },
          },
        }
      )
      const person = await insertUser(kit, { email: 'kate.bishop@example.test' })
      const error = await admission
        .request({ userId: person.id, revision: null })
        .catch((caught: unknown) => caught)
      assert.instanceOf(error, E_ADMISSION_POST_COMMIT)
      const fault = error as InstanceType<typeof E_ADMISSION_POST_COMMIT>
      assert.isTrue(fault.committed)
      assert.deepEqual(
        fault.cause,
        failObserver
          ? { kind: 'transaction_and_observer', transaction: commitFault, observer: eventFault }
          : { kind: 'transaction', transaction: commitFault }
      )
      assert.lengthOf(events, 1)
    })
  }

  test('a second capture aborts the transaction and delivers no notification', async ({
    assert,
  }) => {
    const events: AdmissionNotification[] = []
    const { admissionConfig } = await makeAdmission(kit, {
      ...allRequirements,
      onEvent: async (event) => void events.push(event),
    })
    const person = await insertUser(kit, { email: 'miles.morales@example.test' })
    const operationId = 'miles-admission-request'

    await assert.rejects(
      () =>
        withAdmissionNotification(
          admissionConfig,
          (capture) =>
            new TransactionManager(kit.db).run(async (trx) => {
              await trx
                .from('users')
                .where('id', person.id)
                .update({ email: 'spider.man@example.test' })
              capture(trx, 'first')
              return capture(trx, 'second')
            }),
          () => ({ type: 'admission.requested', userId: person.id, operationId })
        ),
      RuntimeException,
      /can only capture one result/
    )

    const row = await kit.db.from('users').where('id', person.id).first()
    assert.equal(row?.email, person.email)
    assert.deepEqual(events, [])
  })

  test('a SQLite retry can capture its result after the prior attempt rolls back', async ({
    assert,
  }) => {
    const events: AdmissionNotification[] = []
    const { admissionConfig } = await makeAdmission(kit, {
      ...allRequirements,
      onEvent: async (event) => void events.push(event),
    })
    const person = await insertUser(kit, { email: 'sam.wilson@example.test' })
    const busy = Object.assign(new Error('retry transaction'), { code: 'SQLITE_BUSY' })
    let attempts = 0

    const result = await withAdmissionNotification(
      admissionConfig,
      (capture) =>
        new TransactionManager(kit.db).run(async (trx) => {
          const value = capture(trx, ++attempts)
          if (value === 1) throw busy
          return value
        }),
      (value) => ({
        type: 'admission.requested',
        userId: person.id,
        operationId: `attempt-${value}`,
      })
    )

    assert.equal(result, 2)
    assert.deepEqual(
      events.map((event) => event.operationId),
      ['attempt-2']
    )
  }).skip(locksRows, 'Account Kit retries SQLite busy errors')

  test('an authorization callback throwing a Kit post-commit exception rolls back normally', async ({
    assert,
  }) => {
    const unexpected = new E_ACCOUNT_KIT_POST_COMMIT('raised before commit')
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(
      kit,
      {
        ...allRequirements,
        onEvent: async (event) => void events.push(event),
      },
      {
        authentication: {
          strategy: 'session',
          guard: 'web',
          canAccess: async () => {
            throw unexpected
          },
        },
      }
    )
    const person = await insertUser(kit)
    const error = await admission
      .request({ userId: person.id, revision: null })
      .catch((caught: unknown) => caught)
    assert.strictEqual(error, unexpected)
    assert.lengthOf(events, 0)
    assert.lengthOf(await kit.db.from('account_admissions'), 0)
  })

  test('a Kit post-commit exception thrown after capture does not notify on rollback', async ({
    assert,
  }) => {
    const unexpected = new E_ACCOUNT_KIT_POST_COMMIT('raised before commit')
    const events: AdmissionNotification[] = []
    const { admissionConfig } = await makeAdmission(kit, {
      ...allRequirements,
      onEvent: async (event) => void events.push(event),
    })
    const person = await insertUser(kit, { email: 'jennifer.walters@example.test' })

    const error = await withAdmissionNotification(
      admissionConfig,
      (capture) =>
        new TransactionManager(kit.db).run(async (trx) => {
          capture(trx, person.id)
          throw unexpected
        }),
      () => ({
        type: 'admission.requested',
        userId: person.id,
        operationId: 'jen-admission-request',
      })
    ).catch((caught: unknown) => caught)

    assert.strictEqual(error, unexpected)
    assert.deepEqual(events, [])
  })
})
