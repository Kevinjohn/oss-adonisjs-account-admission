import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import { withInvitationEvidence } from '../src/hooks.ts'
import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, Invitation, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { invitationHelpers } from './helpers/invitations.ts'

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
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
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

  for (const next of [undefined, null]) {
    test(`approve also applies when next is passed as ${next}`, async ({ assert }) => {
      const { account, recorder, admission } = await makeAdmission(
        kit,
        { ...invitationOnly, approval: { required: true, authorize: allowDecisions } },
        // null reaches the hook from untyped callers.
        { onInvitationAccepted: withInvitationEvidence(next as undefined, { approve: true }) }
      )
      const actor = await createActor()
      await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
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
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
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
      await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
      const decider = await createActor('decider@example.test')
      const { invitation, token } = await issue(account, recorder, actor.id, 'new@example.test')
      const user = await account.invitations.accept({ token, password: 'password123' })
      await kit.db
        .from('account_admissions')
        .where('user_id', user.id)
        .update({
          approval_status: decision,
          approval_actor_id: decider.id,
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
})
