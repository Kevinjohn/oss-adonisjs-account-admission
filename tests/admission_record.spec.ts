import { RuntimeException } from '@adonisjs/core/exceptions'
import type { Database } from '@adonisjs/lucid/database'
import { test } from '@japa/runner'
import { withInvitationEvidence } from '../src/hooks.ts'
import { AccountAdmission } from '../src/service.ts'
import type { AdmissionRecord } from '../src/types.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser, makeUsersAdapter } from './helpers/fakes.ts'
import { invitationHelpers } from './helpers/invitations.ts'
import { testClient } from './helpers/test_connection.ts'

const invitationOnly = { invitation: { required: true as const } }

test.group('admission record', (group) => {
  const kit = useAdmissionApp(group)
  const { createActor, issue } = invitationHelpers(kit)

  test('is null for an unknown user and for a user with no admission row', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, invitationOnly)
    const person = await insertUser(kit)
    assert.isNull(await admission.record(999_999))
    assert.isNull(await admission.record(person.id))
    await writeAdmissionRow(kit, person.id, { invited: true })
    const record = await admission.record(person.id)
    assert.equal(record?.userId, person.id)
  })

  test('returns the role an operator granted', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, invitationOnly)
    const person = await insertUser(kit)
    await admission.operator.grantInvitation({ email: person.email, role: 'admin' })
    const record = await admission.record(person.id)
    assert.equal(record?.email, person.email)
    assert.equal(record?.invitation?.role, 'admin')
    assert.equal(record?.invitation?.source, 'operator')
  })

  test('reads the invitation role inside the acceptance transaction', async ({ assert }) => {
    const seen: Array<AdmissionRecord | null> = []
    const setup = await makeAdmission(kit, invitationOnly, {
      onInvitationAccepted: withInvitationEvidence(async (user, _invitation, trx) => {
        seen.push(await setup.admission.record(user.id, trx))
      }),
    })
    const actor = await createActor()
    const { invitation, token } = await issue(
      setup.account,
      setup.recorder,
      actor.id,
      'new@example.test',
      'editor'
    )
    const user = await setup.account.invitations.accept({ token, password: 'password123' })

    assert.lengthOf(seen, 1)
    assert.equal(seen[0]?.invitation?.role, 'editor')
    assert.equal(seen[0]?.invitation?.invitationId, invitation.id)
    const committed = await setup.admission.record(user.id)
    assert.equal(committed?.invitation?.role, 'editor')
  })

  test('treats ids like isAdmitted does', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, invitationOnly)
    const outcome = async (read: () => Promise<unknown>) => {
      try {
        const value = await read()
        return { value: value === null ? false : value }
      } catch (error) {
        return { error: (error as Error).constructor.name }
      }
    }
    for (const id of [999_999, '999999', 'not-an-id', 0, -1]) {
      assert.deepEqual(
        await outcome(() => admission.record(id as never)),
        await outcome(() => admission.isAdmitted(id as never)),
        `id ${JSON.stringify(id)}`
      )
    }
  })

  test('reads without a trx from the primary', async ({ assert }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    const userReads: boolean[] = []
    const { account, admissionConfig } = await makeAdmission(kit, invitationOnly, {
      users: {
        ...users,
        findById: async (id, trx) => {
          userReads.push(trx?.isTransaction === true)
          return users.findById(id, trx)
        },
      },
    })
    const modes: unknown[] = []
    const db = new Proxy(kit.db, {
      get(target, key) {
        if (key === 'connection')
          return (...args: Parameters<Database['connection']>) => {
            modes.push(args[1]?.mode)
            return target.connection(...args)
          }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const admission = new AccountAdmission({ kit: account, db, config: admissionConfig })
    const person = await insertUser(kit)
    await writeAdmissionRow(kit, person.id, { invited: true })

    assert.isTrue(await admission.isAdmitted(person.id))
    const record = await admission.record(person.id)
    assert.equal(record?.userId, person.id)
    if (testClient() === 'better-sqlite3') {
      // SQLite has one writer connection: both reads run in a package transaction on it.
      assert.deepEqual(userReads, [true, true])
    } else {
      assert.deepEqual(modes, ['write', 'write'])
      assert.deepEqual(userReads, [false, false])
    }
  })

  test('reads without a trx through a Lucid global transaction', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, invitationOnly)
    await kit.db.beginGlobalTransaction()
    try {
      const person = await insertUser(kit)
      await writeAdmissionRow(kit, person.id, { invited: true })
      assert.isTrue(await admission.isAdmitted(person.id))
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      assert.equal((await admission.record(person.id))?.userId, person.id)
    } finally {
      await kit.db.rollbackGlobalTransaction()
    }
  })
})

test.group('admission lookups inside an admission transaction', (group) => {
  const kit = useAdmissionApp(group, { sqlitePoolMax: 1 })

  test('refuse at once on SQLite without the trx and read with it', async ({ assert }) => {
    const outcomes: Record<string, unknown> = {}
    const settle = (read: Promise<unknown>) =>
      read.then(
        (value) => value,
        (error: unknown) => error
      )
    const setup = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          ...allowDecisions,
          decide: async (_actor, userId, context) => {
            outcomes.isAdmittedInTrx = await setup.admission.isAdmitted(userId, context?.trx)
            outcomes.recordInTrx = await setup.admission.record(userId, context?.trx)
            outcomes.isAdmitted = await settle(setup.admission.isAdmitted(userId))
            outcomes.record = await settle(setup.admission.record(userId))
            return true
          },
        },
      },
    })
    const actor = await insertUser(kit, { email: 'actor@example.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const person = await insertUser(kit)
    await setup.admission.approve({ actorId: actor.id, userId: person.id, credential: 'trusted' })

    assert.isFalse(outcomes.isAdmittedInTrx)
    assert.isNull(outcomes.recordInTrx)
    if (testClient() === 'better-sqlite3') {
      for (const outcome of [outcomes.isAdmitted, outcomes.record]) {
        assert.instanceOf(outcome, RuntimeException)
        assert.match((outcome as Error).message, /cannot be nested/)
      }
    } else {
      assert.isFalse(outcomes.isAdmitted)
      assert.isNull(outcomes.record)
    }
  }).timeout(5_000)
})
