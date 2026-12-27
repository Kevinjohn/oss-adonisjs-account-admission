import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { test } from '@japa/runner'
import {
  E_ADMISSION_FORBIDDEN,
  E_ADMISSION_INVALID_TRANSITION,
  E_ADMISSION_USER_NOT_FOUND,
} from '../src/errors.ts'
import type { AdmissionApprovedContext, AdmissionNotification } from '../src/types.ts'
import { createAdmissionTable } from './helpers/admission_migration.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { locksRows } from './helpers/dialect.ts'
import { insertUser } from './helpers/fakes.ts'
import { startWithBackendId, waitForDatabaseLockWait } from './helpers/lock_coordination.ts'

const approvalOnly = { approval: { required: true as const, authorize: allowDecisions } }

test.group('approval transaction callback', (group) => {
  const kit = useAdmissionApp(group, {}, async (app) => {
    await createAdmissionTable(app)
    const connection = app.db.connection()
    await connection.schema.createTable('teams', (table) => {
      table.string('id').primary()
    })
    await connection.schema.createTable('team_members', (table) => {
      table.string('team_id').notNullable().references('id').inTable('teams')
      table.integer('user_id').notNullable()
      table.unique(['team_id', 'user_id'])
    })
  })
  group.each.setup(async () => {
    await kit.db.from('team_members').delete()
    await kit.db.from('teams').delete()
    await kit.db.table('teams').insert({ id: 'team-a' })
  })

  async function approver(email = 'owner@example.test'): Promise<AccountUser> {
    const user = await insertUser(kit, { email })
    await writeAdmissionRow(kit, user.id, { approval: 'approved' })
    return user
  }
  const members = async () => {
    const rows = await kit.db.from('team_members').select('user_id').orderBy('user_id')
    return rows.map((row) => row.user_id)
  }

  /**
   * A membership grant with Access Control's documented lock order: user rows ascending by the
   * string form of their ids, then the scope row.
   */
  async function grantMembership(
    trx: Trx,
    { userIds, teamId, memberId }: { userIds: UserId[]; teamId: string; memberId: UserId }
  ) {
    const transactions = new TransactionManager(kit.db)
    for (const id of userIds.toSorted((a, b) => (String(a) < String(b) ? -1 : 1)))
      await transactions.lockRow(trx, 'users', id)
    await transactions.lockRow(trx, 'teams', teamId)
    await trx.table('team_members').insert({ team_id: teamId, user_id: memberId })
  }
  const grantInScope = ({ trx, actor, subject, scope }: AdmissionApprovedContext) =>
    grantMembership(trx, {
      userIds: [actor.id, subject.id],
      teamId: scope!,
      memberId: subject.id,
    })

  test('commits application rows with the approval, before the notification', async ({
    assert,
  }) => {
    const order: string[] = []
    const actor = await approver()
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    let policyTrx: Trx | undefined
    let seen: AdmissionApprovedContext | undefined
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          ...allowDecisions,
          decide: async (_actor, _userId, context) => {
            order.push('authorize')
            policyTrx = context?.trx
            return true
          },
        },
      },
      onEvent: async () => {
        order.push('event')
        assert.deepEqual(await members(), [subject.id])
      },
    })

    const record = await admission.approve({
      credential: 'trusted',
      actorId: actor.id,
      userId: subject.id,
      scope: 'team-a',
      onApprovedTransaction: async (context) => {
        order.push('callback')
        seen = context
        assert.isTrue(await admission.isAdmitted(subject.id, context.trx))
        await grantInScope(context)
      },
    })

    assert.deepEqual(order, ['authorize', 'callback', 'event'])
    assert.strictEqual(seen?.trx, policyTrx)
    assert.isFrozen(seen)
    assert.equal(seen?.scope, 'team-a')
    assert.equal(seen?.actor.id, actor.id)
    assert.equal(seen?.subject.email, 'subject@example.test')
    assert.deepEqual(seen?.record, record)
    assert.deepEqual(await members(), [subject.id])
  })

  test('a throwing callback rolls back the approval and its own writes', async ({ assert }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      ...approvalOnly,
      onEvent: async (event) => void events.push(event),
    })
    const actor = await approver()
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    await writeAdmissionRow(kit, subject.id, { approval: 'rejected' })
    const failure = new Error('membership refused')

    const input = {
      credential: 'trusted',
      actorId: actor.id,
      userId: subject.id,
      scope: 'team-a',
    } as const
    const error = await admission
      .approve({
        ...input,
        onApprovedTransaction: async (context) => {
          await grantInScope(context)
          throw failure
        },
      })
      .catch((caught: unknown) => caught)

    assert.strictEqual(error, failure)
    const refused = await admission.record(subject.id)
    assert.equal(refused?.approval?.status, 'rejected')
    assert.deepEqual(await members(), [])
    assert.deepEqual(events, [])

    // Nothing was committed, so the same approval can be sent again.
    const approved = await admission.approve({ ...input, onApprovedTransaction: grantInScope })
    assert.equal(approved.approval?.status, 'approved')
    assert.deepEqual(await members(), [subject.id])
  })

  test('a callback that hides a failed statement does not report an approval that was not saved', async ({
    assert,
  }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      ...approvalOnly,
      onEvent: async (event) => void events.push(event),
    })
    const actor = await approver()
    const subject = await insertUser(kit, { email: 'subject@example.test' })

    const outcome = await admission
      .approve({
        credential: 'trusted',
        actorId: actor.id,
        userId: subject.id,
        onApprovedTransaction: async ({ trx }) => {
          await trx
            .table('team_members')
            .insert({ team_id: null, user_id: subject.id })
            .catch(() => {})
        },
      })
      .then(
        () => 'approved',
        () => 'failed'
      )

    // PostgreSQL turns the commit of a failed transaction into a rollback; SQLite keeps the approval.
    assert.equal(outcome, locksRows ? 'failed' : 'approved')
    assert.equal(await admission.isAdmitted(subject.id), outcome === 'approved')
    assert.lengthOf(events, outcome === 'approved' ? 1 : 0)
  })

  test('is not called when the approval is refused', async ({ assert }) => {
    let allowed = false
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: { ...allowDecisions, decide: async () => allowed },
      },
    })
    const actor = await approver()
    const approved = await approver('approved@example.test')
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    const approve = (userId: UserId) =>
      admission.approve({
        credential: 'trusted',
        actorId: actor.id,
        userId,
        onApprovedTransaction: async () => assert.fail('a refused approval reached the callback'),
      })

    await assert.rejects(() => approve(subject.id), E_ADMISSION_FORBIDDEN)
    allowed = true
    await assert.rejects(() => approve(999_999), E_ADMISSION_USER_NOT_FOUND)
    await assert.rejects(() => approve(approved.id), E_ADMISSION_INVALID_TRANSITION)
  })

  test('a SQLite retry runs the callback again and commits one attempt', async ({ assert }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      ...approvalOnly,
      onEvent: async (event) => void events.push(event),
    })
    const actor = await approver()
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    let attempts = 0

    await admission.approve({
      credential: 'trusted',
      actorId: actor.id,
      userId: subject.id,
      scope: 'team-a',
      onApprovedTransaction: async (context) => {
        await grantInScope(context)
        if (++attempts === 1)
          throw Object.assign(new Error('retry transaction'), { code: 'SQLITE_BUSY' })
      },
    })

    assert.equal(attempts, 2)
    assert.deepEqual(await members(), [subject.id])
    assert.lengthOf(events, 1)
  }).skip(locksRows, 'Account Kit retries SQLite busy errors')

  test('approvals and grants in one scope finish without a deadlock', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly)
    const first = await approver('first@example.test')
    const second = await approver('second@example.test')
    const subjects = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        insertUser(kit, { email: `subject-${index}@example.test` })
      )
    )

    await Promise.all(
      subjects.map((subject, index) =>
        admission.approve({
          credential: 'trusted',
          actorId: index % 2 ? first.id : second.id,
          userId: subject.id,
          scope: 'team-a',
          onApprovedTransaction: grantInScope,
        })
      )
    )

    assert.sameMembers(
      await members(),
      subjects.map(({ id }) => id)
    )
  })

  test('a membership change for the same accounts waits for the approval', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly)
    const actor = await approver()
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()

    const approval = startWithBackendId(kit, () =>
      admission.approve({
        credential: 'trusted',
        actorId: actor.id,
        userId: subject.id,
        scope: 'team-a',
        onApprovedTransaction: async (context) => {
          entered.resolve()
          await resume.promise
          await grantInScope(context)
        },
      })
    )
    let change: ReturnType<typeof startWithBackendId<void>> | undefined
    try {
      const approvalId = await approval.backendId
      await Promise.race([entered.promise, approval.operation])
      change = startWithBackendId(kit, () =>
        new TransactionManager(kit.db).run((trx) =>
          grantMembership(trx, {
            userIds: [subject.id, actor.id],
            teamId: 'team-a',
            memberId: actor.id,
          })
        )
      )
      // The rival holds no team row while it waits, so the approval can still take it.
      await waitForDatabaseLockWait(kit, assert, await change.backendId, approvalId)
      resume.resolve()
      await Promise.all([approval.operation, change.operation])
    } finally {
      resume.resolve()
      await Promise.allSettled([approval.operation, change?.operation])
    }
    assert.sameMembers(await members(), [actor.id, subject.id])
  })
    .skip(!locksRows, 'SQLite serializes writers')
    .timeout(10_000)
})
