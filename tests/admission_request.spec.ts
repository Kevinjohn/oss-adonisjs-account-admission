import { test } from '@japa/runner'
import type { AdmissionNotification } from '../src/types.ts'
import {
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from '@kevinjohn/adonisjs-account-kit/errors'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser } from './helpers/fakes.ts'

const authentication = { strategy: 'session' as const, guard: 'web' }

test.group('admission request', (group) => {
  const kit = useAdmissionApp(group)

  test('records the request once and emits one event', async ({ assert }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(
      kit,
      {
        approval: { required: true, authorize: allowDecisions },
        onEvent: async (event) => void events.push(event),
      },
      { authentication }
    )
    const person = await insertUser(kit)
    const input = { userId: person.id, revision: null }
    const first = await admission.request(input)
    assert.isNotNull(first.requestedAt)
    assert.isNull(first.approval)
    const second = await admission.request(input)
    assert.equal(second.requestedAt, first.requestedAt)
    assert.lengthOf(await kit.db.from('account_admissions'), 1)
    assert.deepEqual(
      events.map((event) => [event.type, event.userId]),
      [['admission.requested', person.id]]
    )
    const { decision } = await admission.current(input)
    assert.deepEqual(decision.requirements.approval, {
      met: false,
      status: 'pending',
      requested: true,
    })
  })

  for (const status of ['approved', 'rejected', 'revoked'] as const) {
    test(`request leaves the ${status} row untouched`, async ({ assert }) => {
      const events: AdmissionNotification[] = []
      const { admission } = await makeAdmission(
        kit,
        {
          approval: { required: true, authorize: allowDecisions },
          onEvent: async (event) => void events.push(event),
        },
        { authentication }
      )
      const person = await insertUser(kit, { email: 'diana.prince@example.test' })
      await writeAdmissionRow(kit, person.id, { approval: status })
      const before = await admission.record(person.id)
      assert.exists(before)
      const record = await admission.request({ userId: person.id, revision: null })
      assert.isNull(record.requestedAt)
      assert.deepEqual(record, before)
      assert.deepEqual(await admission.record(person.id), before)
      assert.deepEqual(events, [])
    })
  }

  test('refuses an unconfirmed account and an invalid credential without writing', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(
      kit,
      { approval: { required: true, authorize: allowDecisions } },
      { authentication }
    )
    const person = await insertUser(kit, { verified: false })
    await assert.rejects(
      () => admission.request({ userId: person.id, revision: null }),
      E_ACCOUNT_KIT_UNVERIFIED_EMAIL
    )
    await assert.rejects(
      () => admission.request({ userId: person.id }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    assert.lengthOf(await kit.db.from('account_admissions'), 0)
  })
})
