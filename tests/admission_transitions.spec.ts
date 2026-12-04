import { test } from '@japa/runner'
import type { UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { DateTime } from 'luxon'
import { E_ADMISSION_CONFLICT, E_ADMISSION_INVALID_TRANSITION } from '../src/errors.ts'
import { resolveNextApprovalStatus, type AdmissionTransition } from '../src/decisions.ts'
import { withInvitationEvidence } from '../src/hooks.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { dbTime } from './helpers/db_time.ts'
import { insertUser } from './helpers/fakes.ts'

type Status = 'approved' | 'rejected' | 'revoked'

function thrownBy(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  return undefined
}

const approvalOnly = { approval: { required: true as const, authorize: allowDecisions } }
const authentication = { strategy: 'session' as const, guard: 'web' }

test.group('admission transitions', () => {
  test('follow the transition table and refuse every other cell', ({ assert }) => {
    const table: Record<string, Record<AdmissionTransition, Status | null>> = {
      none: { approve: 'approved', reject: 'rejected', revoke: null },
      approved: { approve: null, reject: null, revoke: 'revoked' },
      rejected: { approve: 'approved', reject: null, revoke: null },
      revoked: { approve: 'approved', reject: null, revoke: null },
    }
    for (const [from, row] of Object.entries(table))
      for (const [transition, expected] of Object.entries(row) as [
        AdmissionTransition,
        Status | null,
      ][]) {
        const start = from === 'none' ? null : (from as Status)
        if (expected) assert.equal(resolveNextApprovalStatus(start, transition), expected)
        else {
          const error = thrownBy(() => resolveNextApprovalStatus(start, transition))
          assert.instanceOf(error, E_ADMISSION_INVALID_TRANSITION)
          assert.instanceOf(error, E_ADMISSION_CONFLICT)
          assert.propertyVal(error, 'code', 'E_ADMISSION_INVALID_TRANSITION')
          assert.propertyVal(error, 'status', 409)
          assert.propertyVal(error, 'reason', 'invalid_transition')
        }
      }
  })
})

test.group('admission transitions on incomplete stored decisions', (group) => {
  // An application-reconciled table without the generated checks can hold a status with no valid
  // actor. Every reader must treat that row as undecided, as the gate does.
  const kit = useAdmissionApp(group, {}, async (app) => {
    await app.db.connection().schema.createTable('account_admissions', (table) => {
      table.increments('id')
      table.integer('user_id').nullable().unique()
      table.string('bootstrap_email', 254).nullable().unique()
      table.timestamp('requested_at', { useTz: true, precision: 3 }).nullable()
      table.integer('invitation_id').nullable()
      table.string('invited_email', 254).nullable()
      table.string('invited_role', 64).nullable()
      table.string('invitation_source', 16).nullable()
      table.timestamp('invitation_recorded_at', { useTz: true, precision: 3 }).nullable()
      table.string('approval_status', 16).nullable()
      table.string('approval_actor_kind', 8).nullable()
      table.integer('approval_actor_id').nullable()
      table.timestamp('approval_decided_at', { useTz: true, precision: 3 }).nullable()
      table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      table.timestamp('updated_at', { useTz: true, precision: 3 }).notNullable()
    })
  })

  async function writeIncomplete(
    userId: UserId,
    status: 'approved' | 'rejected' | 'revoked',
    columns: Record<string, unknown> = {}
  ) {
    await writeAdmissionRow(kit, userId, { approval: status })
    await kit.db
      .from('account_admissions')
      .where('user_id', userId)
      .update({ approval_actor_kind: null, ...columns })
  }

  test('an operator approves an incomplete approval and the gate admits', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly)
    const person = await insertUser(kit)
    await writeIncomplete(person.id, 'approved')
    assert.isFalse(await admission.isAdmitted(person.id))
    const record = await admission.operator.approve({ email: person.email })
    assert.equal(record.approval?.status, 'approved')
    assert.equal(record.approval?.actorKind, 'operator')
    assert.isTrue(await admission.isAdmitted(person.id))
  })

  test('list status filters agree with the gate', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, { authentication })
    const actor = await insertUser(kit, { email: 'actor@example.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const kindless = await insertUser(kit, { email: 'kindless@example.test' })
    await writeIncomplete(kindless.id, 'approved', { requested_at: dbTime(kit) })
    const operatorWithId = await insertUser(kit, { email: 'operator-id@example.test' })
    await writeIncomplete(operatorWithId.id, 'rejected', {
      requested_at: dbTime(kit),
      approval_actor_kind: 'operator',
      approval_actor_id: actor.id,
    })
    const undated = await insertUser(kit, { email: 'undated@example.test' })
    await writeAdmissionRow(kit, undated.id, { requested: true, approval: 'revoked' })
    await kit.db
      .from('account_admissions')
      .where('user_id', undated.id)
      .update({ approval_decided_at: null })

    const emails = async (status: 'pending' | 'approved' | 'rejected' | 'revoked') =>
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      (await admission.list({ credential: 'trusted', actorId: actor.id, status })).items.map(
        (item) => item.email
      )
    assert.deepEqual(await emails('pending'), [kindless.email, operatorWithId.email, undated.email])
    assert.deepEqual(await emails('approved'), [actor.email])
    assert.deepEqual(await emails('rejected'), [])
    assert.deepEqual(await emails('revoked'), [])
    for (const person of [kindless, operatorWithId, undated]) {
      const { decision } = await admission.current({ userId: person.id, revision: null })
      assert.deepInclude(decision.requirements.approval!, { status: 'pending', requested: true })
    }
  })

  test('request records the request on an incomplete decision', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, { authentication })
    const person = await insertUser(kit)
    await writeIncomplete(person.id, 'rejected')
    const record = await admission.request({ userId: person.id, revision: null })
    assert.isNotNull(record.requestedAt)
    assert.isNull(record.approval)
  })

  test('invitation approval leaves an incomplete revocation unapproved', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly)
    const actor = await insertUser(kit, { email: 'actor@example.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const person = await insertUser(kit)
    await writeIncomplete(person.id, 'revoked')
    const now = DateTime.utc()
    const invitation = {
      id: 1,
      email: person.email,
      role: 'member',
      scope: null,
      inviterId: actor.id,
      expiresAt: now.plus({ days: 1 }),
      createdAt: now,
      updatedAt: now,
    }
    await kit.db.transaction((trx) =>
      withInvitationEvidence({ approve: true })(person, invitation, trx)
    )
    const row = await kit.db.from('account_admissions').where('user_id', person.id).first()
    assert.equal(row.approval_status, 'revoked')
    assert.isNull(row.approval_actor_kind)
    assert.isFalse(await admission.isAdmitted(person.id))
  })
})
