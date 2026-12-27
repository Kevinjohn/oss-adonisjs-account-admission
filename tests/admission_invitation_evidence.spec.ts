import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import { E_ADMISSION_REQUIRED } from '../src/errors.ts'
import { withInvitationEvidence } from '../src/hooks.ts'
import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Invitation, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { dbTime } from './helpers/db_time.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { tokenFrom } from './helpers/fakes.ts'
import { invitationHelpers } from './helpers/invitations.ts'
import { locksRows } from './helpers/dialect.ts'
import {
  startWithBackendId,
  waitForBlockedBy,
  waitForDatabaseLockWait,
} from './helpers/lock_coordination.ts'

const invitationOnly = { invitation: { required: true as const } }

test.group('admission invitation evidence', (group) => {
  const kit = useAdmissionApp(group)
  const { createActor, issue } = invitationHelpers(kit)

  test('records evidence in the acceptance transaction, before the next callback', async ({
    assert,
  }) => {
    const seen: Array<{ role: string | null; source: string | null }> = []
    const { account, recorder, admission } = await makeAdmission(
      kit,
      { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
      {
        authentication: { strategy: 'session', guard: 'web' },
        onInvitationAccepted: withInvitationEvidence(async (user, _invitation, trx) => {
          const row = await trx.from('account_admissions').where('user_id', user.id).first()
          seen.push({ role: row?.invited_role ?? null, source: row?.invitation_source ?? null })
        }),
      }
    )
    const actor = await createActor()
    const { invitation, token } = await issue(
      account,
      recorder,
      actor.id,
      'new@example.test',
      'editor'
    )
    const user = await account.invitations.accept({ token, password: 'password123' })
    assert.deepEqual(seen, [{ role: 'editor', source: 'invitation' }])

    const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
    assert.equal(row.invitation_id, invitation.id)
    assert.equal(row.invited_email, 'new@example.test')
    assert.isNull(row.approval_status)
    const result = await kit.db.transaction((trx) => admission.decide(user, trx))
    const denied = await admission
      .require({ userId: user.id, revision: null })
      .catch((error) => error)
    assert.instanceOf(denied, E_ADMISSION_REQUIRED)
    assert.equal(denied.status, 403)
    assert.equal(denied.code, 'E_ADMISSION_REQUIRED')
    assert.deepEqual(denied.decision, result)
    assert.deepEqual(await kit.db.from('account_admissions').where('user_id', user.id).first(), row)
    assert.deepEqual(result.requirements, {
      invitation: { met: true },
      approval: { met: false, status: 'pending', requested: false },
    })
  })

  test('a throwing next callback rolls back the evidence and the account', async ({ assert }) => {
    const { account, recorder } = await makeAdmission(kit, invitationOnly, {
      onInvitationAccepted: withInvitationEvidence(async () => {
        throw new Error('role grant failed')
      }),
    })
    const actor = await createActor()
    const { token } = await issue(account, recorder, actor.id, 'new@example.test')
    await assert.rejects(
      () => account.invitations.accept({ token, password: 'password123' }),
      'role grant failed'
    )
    assert.isNull(await kit.db.from('users').where('email', 'new@example.test').first())
    assert.lengthOf(await kit.db.from('account_admissions'), 0)
    assert.lengthOf(await kit.db.from('account_invitations'), 1)
  })

  test('evidence survives pruning and is not replaced by a later invitation', async ({
    assert,
  }) => {
    const { account, recorder, admission } = await makeAdmission(kit, invitationOnly, {
      onInvitationAccepted: withInvitationEvidence(),
    })
    const actor = await createActor()
    const { invitation, token } = await issue(account, recorder, actor.id, 'new@example.test')
    const user = await account.invitations.accept({ token, password: 'password123' })
    await account.maintenance.prune()
    assert.isTrue(await admission.isAdmitted(user.id))

    const later: Invitation = {
      ...invitation,
      id: invitation.id + 100,
      role: 'owner',
      expiresAt: DateTime.utc(),
      createdAt: DateTime.utc(),
      updatedAt: DateTime.utc(),
    }
    await new TransactionManager(kit.db).run((trx: Trx) =>
      withInvitationEvidence()(user as AccountUser, later, trx)
    )
    const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
    assert.equal(row.invitation_id, invitation.id)
    assert.equal(row.invited_role, 'admin')
    assert.lengthOf(await kit.db.from('account_admissions'), 1)
  })

  test('approve admits the account on acceptance with the inviter as approver', async ({
    assert,
  }) => {
    const seen: Array<string | null> = []
    const { account, recorder, admission } = await makeAdmission(
      kit,
      { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
      {
        onInvitationAccepted: withInvitationEvidence(
          async (user, _invitation, trx) => {
            const row = await trx.from('account_admissions').where('user_id', user.id).first()
            seen.push(row?.approval_status ?? null)
          },
          { approve: true }
        ),
      }
    )
    const actor = await createActor()
    await writeAdmissionRow(kit, actor.id, { approval: 'approved', invited: true })
    const { token } = await issue(account, recorder, actor.id, 'new@example.test')
    const user = await account.invitations.accept({ token, password: 'password123' })
    assert.deepEqual(seen, ['approved'])
    assert.isTrue(await admission.isAdmitted(user.id))
    const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
    assert.equal(row.approval_status, 'approved')
    assert.equal(String(row.approval_actor_id), String(actor.id))
    assert.isNotNull(row.approval_decided_at)
    assert.equal(row.invitation_source, 'invitation')
  })

  test('checks every admission rule on the locked inviter before approving', async ({ assert }) => {
    const actor = await createActor('pamela.isley@outside.test')
    const events: string[] = []
    const { account, recorder, admission } = await makeAdmission(
      kit,
      {
        domains: { allowed: ['example.test'] },
        ...invitationOnly,
        approval: { required: true, authorize: allowDecisions },
        onEvent: async (event) => void events.push(event.type),
      },
      { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
    )
    await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
    const { token } = await issue(account, recorder, actor.id, 'harleen.quinzel@example.test')
    const user = await account.invitations.accept({ token, password: 'password123' })
    const record = await admission.record(user.id)
    assert.isNull(record?.approval)
    assert.deepEqual(events, [])
  })

  test('keeps only invitation evidence when approval policy denies the inviter', async ({
    assert,
  }) => {
    const actor = await createActor('kate.kane@example.test')
    const { account, recorder, admission } = await makeAdmission(
      kit,
      {
        ...invitationOnly,
        approval: { required: true, authorize: { ...allowDecisions, decide: async () => false } },
      },
      { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
    )
    await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
    const { token } = await issue(account, recorder, actor.id, 'renee.montoya@example.test')
    const user = await account.invitations.accept({ token, password: 'password123' })
    const record = await admission.record(user.id)
    assert.isNotNull(record?.invitation)
    assert.isNull(record?.approval)
  })

  test('keeps only invitation evidence when approval is disabled', async ({ assert }) => {
    const actor = await createActor('jefferson.pierce@example.test')
    const { account, recorder, admission } = await makeAdmission(kit, invitationOnly, {
      onInvitationAccepted: withInvitationEvidence({ approve: true }),
    })
    await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
    const { token } = await issue(account, recorder, actor.id, 'anissa.pierce@example.test')
    const user = await account.invitations.accept({ token, password: 'password123' })
    const record = await admission.record(user.id)
    assert.isNotNull(record?.invitation)
    assert.isNull(record?.approval)
  })

  if (locksRows) {
    for (const operation of ['resend', 'revoke'] as const)
      test(`accepting an invitation during its ${operation} approves without a deadlock`, async ({
        assert,
      }) => {
        const evidence = withInvitationEvidence({ approve: true })
        const entered = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        const { account, recorder, admission } = await makeAdmission(
          kit,
          { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
          {
            onInvitationAccepted: async (...accepted) => {
              entered.resolve()
              await resume.promise
              await evidence(...accepted)
            },
          }
        )
        const actor = await createActor()
        await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
        const { invitation, token } = await issue(account, recorder, actor.id, 'new@example.test')
        const acceptance = startWithBackendId(kit, () =>
          account.invitations.accept({ token, password: 'password123' })
        )
        let change: ReturnType<typeof startWithBackendId<unknown>> | undefined
        try {
          const acceptanceId = await acceptance.backendId
          await Promise.race([entered.promise, acceptance.operation])
          // Holds the inviter and waits for the invitation the acceptance has consumed.
          change = startWithBackendId<unknown>(kit, () =>
            account.invitations[operation]({ actorId: actor.id, invitationId: invitation.id })
          )
          await waitForDatabaseLockWait(kit, assert, await change.backendId, acceptanceId)
          resume.resolve()
          const [accepted, changed] = await Promise.allSettled([
            acceptance.operation,
            change.operation,
          ])
          assert.equal(accepted.status, 'fulfilled')
          assert.propertyVal(
            (changed as PromiseRejectedResult).reason,
            'code',
            'E_ACCOUNT_KIT_INVITATION_NOT_FOUND'
          )
        } finally {
          resume.resolve()
          await Promise.allSettled([acceptance.operation, change?.operation])
        }
        const user = await acceptance.operation
        const record = await admission.record(user.id)
        assert.include(record?.approval, { status: 'approved', actorId: actor.id })
      }).timeout(10_000)

    test('a delayed inviter approval keeps a decision made after the acceptance', async ({
      assert,
    }) => {
      const { account, recorder, admission } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
      )
      const actor = await createActor()
      await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
      const { token } = await issue(account, recorder, actor.id, 'new@example.test')
      const decision = await kit.db.transaction()
      let acceptance: Promise<AccountUser> | undefined
      try {
        await account.users.lock(decision, actor.id)
        const blocker = await decision.rawQuery('select pg_backend_pid() as id').exec()
        acceptance = account.invitations.accept({ token, password: 'password123' })
        void acceptance.catch(() => {})
        await waitForBlockedBy(kit, assert, String(blocker.rows[0].id))
        const accepted = await account.users.findByEmail('new@example.test')
        assert.isNotNull(accepted, 'the acceptance commits without waiting for the inviter')
        await decision
          .from('account_admissions')
          .where('user_id', accepted!.id)
          .update({
            approval_status: 'rejected',
            approval_actor_kind: 'user',
            approval_actor_id: actor.id,
            approval_decided_at: dbTime(kit),
          })
        await decision.commit()
        const user = await acceptance
        const record = await admission.record(user.id)
        assert.equal(record?.approval?.status, 'rejected')
      } finally {
        if (!decision.isCompleted) await decision.rollback()
        await acceptance?.catch(() => {})
      }
    }).timeout(10_000)

    test('the inviter lock leaves the transaction lock timeout as it was', async ({ assert }) => {
      const timeouts: string[] = []
      const read = async (trx: Trx) => {
        const { rows } = await trx
          .rawQuery("select current_setting('lock_timeout') as value")
          .exec()
        timeouts.push(rows[0].value)
      }
      const evidence = withInvitationEvidence((_user, _invitation, trx) => read(trx), {
        approve: true,
      })
      const { account, recorder } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        {
          onInvitationAccepted: async (user, invitation, trx) => {
            await trx.rawQuery("set local lock_timeout = '7s'").exec()
            await evidence(user, invitation, trx)
          },
        }
      )
      const actor = await createActor()
      const { token } = await issue(account, recorder, actor.id, 'new@example.test')
      await account.invitations.accept({ token, password: 'password123' })
      assert.deepEqual(timeouts, ['7s'])
    })

    test('a waiting acceptance reads the inviter after an in-flight revocation commits', async ({
      assert,
    }) => {
      const actor = await createActor('jennifer.pierce@example.test')
      const { account, recorder, admission } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
      )
      await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
      const { token } = await issue(account, recorder, actor.id, 'tatsu.yamashiro@example.test')
      const revocation = await kit.db.transaction()
      let acceptance: Promise<AccountUser> | undefined
      try {
        await account.users.lock(revocation, actor.id)
        await revocation.from('account_admissions').where('user_id', actor.id).update({
          approval_status: 'revoked',
        })
        const blocker = await revocation.rawQuery('select pg_backend_pid() as id').exec()
        const tracked = startWithBackendId(kit, () =>
          account.invitations.accept({ token, password: 'password123' })
        )
        acceptance = tracked.operation
        await waitForDatabaseLockWait(
          kit,
          assert,
          await tracked.backendId,
          String(blocker.rows[0].id)
        )
        await revocation.commit()
        const user = await acceptance
        const record = await admission.record(user.id)
        assert.isNotNull(record?.invitation)
        assert.isNull(record?.approval)
      } finally {
        if (!revocation.isCompleted) await revocation.rollback()
        await acceptance?.catch(() => {})
      }
    }).timeout(10_000)

    test('acceptance locks the inviter before sweeping waiting bootstrap approvals', async ({
      assert,
    }) => {
      const actor = await createActor('kara.danvers@example.test')
      const { account, recorder, admission } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
      )
      await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
      const { token } = await issue(account, recorder, actor.id, 'linda.lee@example.test')
      // A stale waiting bootstrap approval: its invitation no longer exists.
      await kit.db.table('account_admissions').insert({
        user_id: null,
        bootstrap_email: 'gone@example.test',
        invitation_id: 9001,
        approval_status: 'approved',
        approval_actor_kind: 'operator',
        approval_decided_at: dbTime(kit),
        created_at: dbTime(kit),
        updated_at: dbTime(kit),
      })
      // An operator decision on the inviter: it locks its subject, then sweeps.
      const decision = await kit.db.transaction()
      let acceptance: Promise<AccountUser> | undefined
      try {
        await account.users.lock(decision, actor.id)
        const blocker = await decision.rawQuery('select pg_backend_pid() as id').exec()
        const tracked = startWithBackendId(kit, () =>
          account.invitations.accept({ token, password: 'password123' })
        )
        acceptance = tracked.operation
        void acceptance.catch(() => {})
        await waitForDatabaseLockWait(
          kit,
          assert,
          await tracked.backendId,
          String(blocker.rows[0].id)
        )
        await decision.from('account_admissions').whereNull('user_id').delete()
        await decision.commit()
        const user = await acceptance
        assert.isTrue(await admission.isAdmitted(user.id))
      } finally {
        if (!decision.isCompleted) await decision.rollback()
        await acceptance?.catch(() => {})
      }
    }).timeout(10_000)
  }

  test('rolls back invitation approval with the rest of the acceptance transaction', async ({
    assert,
  }) => {
    const actor = await createActor('dinah.lance@example.test')
    const events: string[] = []
    let shouldRollBack = true
    let stagedApproval: unknown
    const { account, recorder, admission } = await makeAdmission(
      kit,
      {
        ...invitationOnly,
        approval: { required: true, authorize: allowDecisions },
        onEvent: async (event) => void events.push(event.type),
      },
      {
        onInvitationAccepted: withInvitationEvidence(
          async (user, _invitation, trx) => {
            const stagedRecord = await admission.record(user.id, trx)
            stagedApproval = stagedRecord?.approval
            if (shouldRollBack) throw new Error('role grant failed')
          },
          { approve: true }
        ),
      }
    )
    await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
    const email = 'helena.bertinelli@example.test'
    const { token } = await issue(account, recorder, actor.id, email)
    await assert.rejects(
      () => account.invitations.accept({ token, password: 'password123' }),
      'role grant failed'
    )
    assert.include(stagedApproval, { status: 'approved', actorKind: 'user', actorId: actor.id })
    assert.isNull(await account.users.findByEmail(email))
    assert.lengthOf(await kit.db.from('account_admissions'), 1)
    shouldRollBack = false
    const user = await account.invitations.accept({ token, password: 'password123' })
    const record = await admission.record(user.id)
    assert.include(record?.approval, {
      status: 'approved',
      actorKind: 'user',
      actorId: actor.id,
    })
    assert.deepEqual(events, [])
  })

  for (const next of [undefined, null]) {
    test(`approve also applies when next is passed as ${next}`, async ({ assert }) => {
      const { account, recorder, admission } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        // null reaches the hook from untyped callers.
        { onInvitationAccepted: withInvitationEvidence(next as undefined, { approve: true }) }
      )
      const actor = await createActor()
      await writeAdmissionRow(kit, actor.id, { approval: 'approved', invited: true })
      const { token } = await issue(account, recorder, actor.id, 'new@example.test')
      const user = await account.invitations.accept({ token, password: 'password123' })
      assert.isTrue(await admission.isAdmitted(user.id))
    })
  }

  for (const inviter of ['revoked', 'undecided'] as const) {
    test(`approve leaves the account waiting when the inviter is ${inviter}`, async ({
      assert,
    }) => {
      const { account, recorder, admission } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
      )
      const actor = await createActor()
      if (inviter === 'revoked') await writeAdmissionRow(kit, actor.id, { approval: 'revoked' })
      const { token } = await issue(account, recorder, actor.id, 'new@example.test')
      const user = await account.invitations.accept({ token, password: 'password123' })
      const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
      assert.isNull(row.approval_status)
      assert.equal(row.invitation_source, 'invitation')
      assert.isFalse(await admission.isAdmitted(user.id))
    })
  }

  test('approve leaves the account waiting when the invitation has no inviter', async ({
    assert,
  }) => {
    const { account, recorder, admission } = await makeAdmission(
      kit,
      { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
      { onInvitationAccepted: withInvitationEvidence() }
    )
    const actor = await createActor()
    await writeAdmissionRow(kit, actor.id, { approval: 'approved', invited: true })
    const { invitation, token } = await issue(account, recorder, actor.id, 'new@example.test')
    const user = await account.invitations.accept({ token, password: 'password123' })
    await new TransactionManager(kit.db).run((trx: Trx) =>
      withInvitationEvidence({ approve: true })(
        user as AccountUser,
        { ...invitation, inviterId: null },
        trx
      )
    )
    const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
    assert.isNull(row.approval_status)
    assert.isFalse(await admission.isAdmitted(user.id))
  })

  for (const decision of ['rejected', 'revoked', 'approved'] as const) {
    test(`approve keeps an existing ${decision} decision and its approver`, async ({ assert }) => {
      const { account, recorder, admission } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        { onInvitationAccepted: withInvitationEvidence() }
      )
      const actor = await createActor()
      // An approved inviter, so only the existing decision can stop the approval.
      await writeAdmissionRow(kit, actor.id, { approval: 'approved', invited: true })
      const decider = await createActor('decider@example.test')
      const { invitation, token } = await issue(account, recorder, actor.id, 'new@example.test')
      const user = await account.invitations.accept({ token, password: 'password123' })
      await kit.db
        .from('account_admissions')
        .where('user_id', user.id)
        .update({
          approval_status: decision,
          approval_actor_id: decider.id,
          approval_actor_kind: 'user',
          approval_decided_at: kit.db.raw('CURRENT_TIMESTAMP'),
        })
      const before = await kit.db.from('account_admissions').where('user_id', user.id).first()

      await new TransactionManager(kit.db).run((trx: Trx) =>
        withInvitationEvidence({ approve: true })(user as AccountUser, invitation, trx)
      )
      const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
      assert.equal(row.approval_status, decision)
      assert.equal(String(row.approval_actor_id), String(decider.id))
      assert.deepEqual(row.approval_decided_at, before.approval_decided_at)
      assert.equal(await admission.isAdmitted(user.id), decision === 'approved')
    })
  }

  test('approve forwards invitation.scope to authorize.decide', async ({ assert }) => {
    const seenScopes: Array<string | null | undefined> = []
    const { account, recorder, admission } = await makeAdmission(
      kit,
      {
        ...invitationOnly,
        approval: {
          required: true,
          authorize: {
            list: async () => true,
            decide: async (_actor, _userId, context) => {
              seenScopes.push(context?.scope)
              return context?.scope === 'team-a'
            },
          },
        },
      },
      { onInvitationAccepted: withInvitationEvidence({ approve: true }) }
    )
    const actor = await createActor()
    await writeAdmissionRow(kit, actor.id, { approval: 'approved', invited: true })

    await account.invitations.send({
      actorId: actor.id,
      email: 'scoped@example.test',
      role: 'member',
      scope: 'team-a',
    })
    const scopedToken = tokenFrom(recorder.calls.at(-1)!.args[1])
    const scopedUser = await account.invitations.accept({
      token: scopedToken,
      password: 'password123',
    })
    assert.isTrue(await admission.isAdmitted(scopedUser.id))

    await account.invitations.send({
      actorId: actor.id,
      email: 'unscoped@example.test',
      role: 'member',
    })
    const unscopedToken = tokenFrom(recorder.calls.at(-1)!.args[1])
    const unscopedUser = await account.invitations.accept({
      token: unscopedToken,
      password: 'password123',
    })
    assert.isFalse(await admission.isAdmitted(unscopedUser.id))
    assert.deepEqual(seenScopes, ['team-a', null])
  })
})
