import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { test } from '@japa/runner'
import {
  E_ADMISSION_APPROVAL_DISABLED,
  E_ADMISSION_CONFLICT,
  E_ADMISSION_INVITATION_DISABLED,
  E_ADMISSION_INVALID_TRANSITION,
  E_ADMISSION_INVITATION_ALREADY_RECORDED,
  E_ADMISSION_USER_NOT_FOUND,
} from '../src/errors.ts'
import type { AdmissionNotification } from '../src/types.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allRequirements, makeAdmission } from './helpers/admission.ts'
import { insertUser } from './helpers/fakes.ts'

test.group('admission operator', (group) => {
  const kit = useAdmissionApp(group)

  test('approves and revokes by email with no actor, through the same transitions', async ({
    assert,
  }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      ...allRequirements,
      onEvent: async (event) => void events.push(event),
    })
    const person = await insertUser(kit, { email: 'boss@example.test' })
    const approved = await admission.operator.approve({ email: ' Boss@Example.TEST ' })
    assert.deepEqual(approved.approval?.actorId, null)
    assert.equal(approved.approval?.status, 'approved')
    await assert.rejects(
      () => admission.operator.approve({ email: person.email }),
      E_ADMISSION_INVALID_TRANSITION
    )
    const revoked = await admission.operator.revoke({ email: person.email })
    assert.equal(revoked.approval?.status, 'revoked')
    await assert.rejects(
      () => admission.operator.revoke({ email: person.email }),
      E_ADMISSION_INVALID_TRANSITION
    )
    assert.deepEqual(events, [
      {
        type: 'admission.approved',
        userId: person.id,
        actorId: null,
        decidedAt: approved.approval?.decidedAt,
        operationId: (events[0] as { operationId: string }).operationId,
        source: 'operator',
      },
      {
        type: 'admission.revoked',
        userId: person.id,
        actorId: null,
        decidedAt: revoked.approval?.decidedAt,
        operationId: (events[1] as { operationId: string }).operationId,
        source: 'operator',
      },
    ])
  })

  test('refuses a stale email lookup after locking the account', async ({ assert }) => {
    const person = await insertUser(kit)
    const { account, admission } = await makeAdmission(kit)
    const lock = account.users.lock
    account.users.lock = async (trx, id) => {
      assert.equal(id, person.id)
      await lock(trx, id)
      // Model an email change between the lookup and the lock inside this fixture transaction.
      await trx.from('users').where('id', id).update({ email: 'changed@example.test' })
    }
    const error = await admission.operator
      .approve({ email: person.email })
      .catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ADMISSION_USER_NOT_FOUND)
    assert.propertyVal(error, 'message', 'User not found')
    assert.isNull(await admission.record(person.id))
  })

  test('grants invitation evidence once, storing a role that grants nothing', async ({
    assert,
  }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      ...allRequirements,
      onEvent: async (event) => void events.push(event),
    })
    const person = await insertUser(kit)
    const record = await admission.operator.grantInvitation({ email: person.email, role: 'owner' })
    assert.deepEqual(
      { ...record.invitation, recordedAt: undefined },
      {
        invitationId: null,
        email: person.email,
        role: 'owner',
        recordedAt: undefined,
        source: 'operator',
      }
    )
    await assert.rejects(
      () => admission.operator.grantInvitation({ email: person.email }),
      E_ADMISSION_INVITATION_ALREADY_RECORDED
    )
    assert.deepEqual(
      events.map((event) => [event.type, event.userId, 'source' in event ? event.source : null]),
      [['admission.invitation_granted', person.id, 'operator']]
    )
    const other = await insertUser(kit, { email: 'other@example.test' })
    assert.isNull(
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      (await admission.operator.grantInvitation({ email: other.email })).invitation!.role
    )
  })

  test('reports unknown and malformed addresses, bad roles and disabled requirements', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(kit)
    await assert.rejects(
      () => admission.operator.approve({ email: 'missing@example.test' }),
      E_ADMISSION_USER_NOT_FOUND
    )
    await assert.rejects(
      () => admission.operator.approve({ email: 'not-an-email' }),
      InvalidArgumentsException
    )
    const person = await insertUser(kit)
    for (const role of ['', 'x'.repeat(65), 7])
      await assert.rejects(
        () => admission.operator.grantInvitation({ email: person.email, role: role as never }),
        InvalidArgumentsException
      )
    const { admission: noInvitation } = await makeAdmission(kit, {
      domains: { allowed: ['example.test'] },
    })
    await assert.rejects(
      () => noInvitation.operator.grantInvitation({ email: person.email }),
      /does not use invitation evidence.*admission:approve/
    )
  })

  test('grants optional invitation evidence when invitation.required is false', async ({
    assert,
  }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      domains: { allowed: ['example.test'] },
      invitation: { required: false },
      onEvent: async (event) => void events.push(event),
    })
    const person = await insertUser(kit)
    assert.isTrue(await admission.isAdmitted(person.id))
    const record = await admission.operator.grantInvitation({ email: person.email, role: 'member' })
    assert.equal(record.invitation?.source, 'operator')
    assert.equal(record.invitation?.role, 'member')
    const stored = await admission.record(person.id)
    assert.equal(stored?.invitation?.role, 'member')
    assert.deepEqual(
      events.map((event) => [event.type, event.userId, 'source' in event ? event.source : null]),
      [['admission.invitation_granted', person.id, 'operator']]
    )
    const duplicate = await admission.operator
      .grantInvitation({ email: person.email })
      .catch((error: unknown) => error)
    assert.instanceOf(duplicate, E_ADMISSION_INVITATION_ALREADY_RECORDED)
    assert.instanceOf(duplicate, E_ADMISSION_CONFLICT)
    assert.propertyVal(duplicate, 'code', 'E_ADMISSION_INVITATION_ALREADY_RECORDED')
    assert.propertyVal(duplicate, 'status', 409)
    assert.propertyVal(duplicate, 'reason', 'invitation_already_recorded')
  })

  test('refusals arrive as rejected promises, not synchronous throws', async ({ assert }) => {
    const person = await insertUser(kit)
    const { admission } = await makeAdmission(kit, { domains: { allowed: ['example.test'] } })
    const { admission: invited } = await makeAdmission(kit)
    // Calling without awaiting must not throw: callers chain `.catch()` on the returned promise.
    const refusals = [
      [() => admission.operator.approve({ email: person.email }), E_ADMISSION_APPROVAL_DISABLED],
      [() => admission.operator.revoke({ email: person.email }), E_ADMISSION_APPROVAL_DISABLED],
      [
        () => admission.operator.grantInvitation({ email: person.email }),
        E_ADMISSION_INVITATION_DISABLED,
      ],
      [() => invited.operator.grantInvitation({ email: person.email, role: '' }), /Invalid role/],
    ] as const
    for (const [call, expected] of refusals) {
      let pending: Promise<unknown> | undefined
      assert.doesNotThrow(() => {
        pending = call()
      })
      await assert.rejects(() => pending!, expected)
    }
    assert.isNull(await admission.record(person.id))
  })
})
