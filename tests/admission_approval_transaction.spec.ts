import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { test } from '@japa/runner'
import {
  E_ADMISSION_FORBIDDEN,
  E_ADMISSION_INVALID_TRANSITION,
  E_ADMISSION_USER_NOT_FOUND,
} from '../src/errors.ts'
import { withInvitationEvidence } from '../src/hooks.ts'
import type { AdmissionDecidedContext, AdmissionNotification } from '../src/types.ts'
import { createAdmissionTable } from './helpers/admission_migration.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { locksRows } from './helpers/dialect.ts'
import { insertUser, tokenFrom } from './helpers/fakes.ts'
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
  const grantInScope = ({ trx, actor, subject, scope }: AdmissionDecidedContext) =>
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
    let seen: AdmissionDecidedContext | undefined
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
    // The callback cannot change what is returned and notified.
    assert.isFrozen(seen?.record)
    assert.isFrozen(seen?.record.approval)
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
    let hidden: unknown

    const error = await admission
      .approve({
        credential: 'trusted',
        actorId: actor.id,
        userId: subject.id,
        onApprovedTransaction: async ({ trx }) => {
          await trx
            .table('team_members')
            .insert({ team_id: null, user_id: subject.id })
            .catch((caught: unknown) => {
              hidden = caught
            })
        },
      })
      .then(
        () => null,
        (caught: unknown) => caught
      )

    assert.instanceOf(hidden, Error)
    // 25P02: PostgreSQL refuses every statement after a failed one. SQLite undoes only that
    // statement and keeps the approval.
    if (locksRows) assert.propertyVal(error, 'code', '25P02')
    else assert.isNull(error)
    assert.equal(await admission.isAdmitted(subject.id), !locksRows)
    assert.lengthOf(events, locksRows ? 0 : 1)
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

    const record = await admission.approve({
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
    assert.deepEqual(await admission.record(subject.id), record)
    assert.deepEqual(await members(), [subject.id])
    assert.lengthOf(events, 1)
    assert.include(events[0], { userId: subject.id, decidedAt: record.approval?.decidedAt })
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

  for (const [actorIndex, subjectIndex] of [
    [8, 9],
    [9, 8],
  ])
    test(`account ${actorIndex + 1} approving account ${subjectIndex + 1} does not deadlock with a membership change`, async ({
      assert,
    }) => {
      const { admission } = await makeAdmission(kit, approvalOnly)
      const accounts: AccountUser[] = []
      for (let index = 0; index < 10; index++)
        accounts.push(await approver(`account-${index}@example.test`))
      const actor = accounts[actorIndex]
      const subject = accounts[subjectIndex]
      // Ids 9 and 10 sort differently as numbers and as strings.
      assert.sameMembers([actor.id, subject.id], [9, 10])
      await writeAdmissionRow(kit, subject.id, {})
      const transactions = new TransactionManager(kit.db)
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()

      // Holds the first account of the documented order, then takes the second and the team.
      const change = startWithBackendId(kit, () =>
        transactions.run(async (trx) => {
          await transactions.lockRow(trx, 'users', 10)
          entered.resolve()
          await resume.promise
          await grantMembership(trx, { userIds: [9, 10], teamId: 'team-a', memberId: actor.id })
        })
      )
      let approval: ReturnType<typeof startWithBackendId<unknown>> | undefined
      try {
        const changeId = await change.backendId
        await Promise.race([entered.promise, change.operation])
        approval = startWithBackendId(kit, () =>
          admission.approve({
            credential: 'trusted',
            actorId: actor.id,
            userId: subject.id,
            scope: 'team-a',
            onApprovedTransaction: grantInScope,
          })
        )
        await waitForDatabaseLockWait(kit, assert, await approval.backendId, changeId)
        resume.resolve()
        await Promise.all([change.operation, approval.operation])
      } finally {
        resume.resolve()
        await Promise.allSettled([change.operation, approval?.operation])
      }
      assert.sameMembers(await members(), [actor.id, subject.id])
    })
      .skip(!locksRows, 'SQLite serializes writers')
      .timeout(10_000)

  test('accepting several invitations does not deadlock with an approval in one of their scopes', async ({
    assert,
  }) => {
    await kit.db.table('teams').insert({ id: 'team-b' })
    const transactions = new TransactionManager(kit.db)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const { account, recorder, admission } = await makeAdmission(kit, approvalOnly, {
      onInvitationAccepted: withInvitationEvidence(
        async (user, { scope }, trx) => {
          await transactions.lockRow(trx, 'teams', scope!)
          await trx.table('team_members').insert({ team_id: scope, user_id: user.id })
          if (scope !== 'team-a') return
          entered.resolve()
          await resume.promise
        },
        { approve: true }
      ),
    })
    // The first inviter cannot approve, so the second invitation needs its own inviter's lock
    // while the acceptance already holds the first team.
    const outsider = await insertUser(kit, { email: 'outsider@example.test' })
    const owner = await approver()
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    const invite = { email: 'new@example.test', role: 'member' }
    await account.invitations.send({ ...invite, actorId: outsider.id, scope: 'team-a' })
    await account.invitations.send({ ...invite, actorId: owner.id, scope: 'team-b' })
    const token = tokenFrom(recorder.calls.at(-1)!.args[1])

    const acceptance = startWithBackendId(kit, () =>
      account.invitations.accept({ token, password: 'password123' })
    )
    let approval: ReturnType<typeof startWithBackendId<unknown>> | undefined
    try {
      const acceptanceId = await acceptance.backendId
      await Promise.race([entered.promise, acceptance.operation])
      approval = startWithBackendId(kit, () =>
        admission.approve({
          credential: 'trusted',
          actorId: owner.id,
          userId: subject.id,
          scope: 'team-a',
          onApprovedTransaction: grantInScope,
        })
      )
      await waitForDatabaseLockWait(kit, assert, await approval.backendId, acceptanceId)
      resume.resolve()
      await Promise.all([acceptance.operation, approval.operation])
    } finally {
      resume.resolve()
      await Promise.allSettled([acceptance.operation, approval?.operation])
    }
    const user = await acceptance.operation
    assert.sameMembers(await members(), [subject.id, user.id, user.id])
    const record = await admission.record(user.id)
    assert.include(record?.approval, { status: 'approved', actorId: owner.id })
  })
    .skip(!locksRows, 'SQLite serializes writers')
    .timeout(10_000)
})
