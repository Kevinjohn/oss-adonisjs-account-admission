import { E_ACCOUNT_KIT_POST_COMMIT } from '@kevinjohn/adonisjs-account-kit/errors'
import { test } from '@japa/runner'
import type { AdmissionNotification } from '../src/types.ts'
import { E_ADMISSION_POST_COMMIT } from '../src/errors.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allRequirements, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser } from './helpers/fakes.ts'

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
      ['approved@example.test', 'approved'],
      ['rejected@example.test', 'rejected'],
    ] as const) {
      const person = await insertUser(kit, { email })
      await writeAdmissionRow(kit, person.id, { invited: true, approval })
      const record = await admission.request({ userId: person.id, revision: null })
      assert.isNotNull(record.requestedAt)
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
    await admission.approve({ actorId: actor.id, userId: person.id })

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
    const { admission } = await makeAdmission(
      kit,
      {
        ...allRequirements,
        onEvent: async () => {
          throw new Error('hook down')
        },
      },
      { authentication: { strategy: 'session', guard: 'web' } }
    )
    const person = await insertUser(kit)
    await assert.rejects(
      () => admission.request({ userId: person.id, revision: null }),
      E_ADMISSION_POST_COMMIT
    )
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

  test('an onEvent observer can see a committed change even after a Kit commit listener throws', async ({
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
          const row = await kit.db.from('account_admissions').where('user_id', event.userId).first()
          assert.isNotNull(row?.requested_at)
          events.push(event)
          throw eventFault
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
    const person = await insertUser(kit)
    const error = await admission
      .request({ userId: person.id, revision: null })
      .catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ADMISSION_POST_COMMIT)
    const fault = error as InstanceType<typeof E_ADMISSION_POST_COMMIT>
    assert.isTrue(fault.committed)
    assert.deepEqual(fault.cause, [commitFault, eventFault])
    assert.lengthOf(events, 1)
  })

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
})
