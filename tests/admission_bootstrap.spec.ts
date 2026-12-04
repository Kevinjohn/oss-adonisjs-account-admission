import { DateTime, Settings } from 'luxon'
import { test } from '@japa/runner'
import { withInvitationEvidence } from '../src/hooks.ts'
import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import {
  E_ADMISSION_APPROVAL_DISABLED,
  E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED,
  E_ADMISSION_CONFLICT,
} from '../src/errors.ts'
import {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
} from '@kevinjohn/adonisjs-account-kit/errors'
import type { Invitation } from '@kevinjohn/adonisjs-account-kit/types'
import { locksRows } from './helpers/dialect.ts'
import { createBarrier, startWithBackendId, waitForBlockedBy } from './helpers/lock_coordination.ts'
import { dbTime } from './helpers/db_time.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allRequirements, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser, tokenFrom } from './helpers/fakes.ts'

test.group('admission bootstrap', (group) => {
  const kit = useAdmissionApp(group)

  const setup = () =>
    makeAdmission(kit, allRequirements, { onInvitationAccepted: withInvitationEvidence() })

  const waiting = () => kit.db.from('account_admissions').whereNull('user_id')

  const operatorInvitation = (email: string, inviterId: number | null, id = 99): Invitation => ({
    id,
    email,
    scope: null,
    role: 'owner',
    inviterId,
    expiresAt: DateTime.utc().plus({ days: 1 }),
    createdAt: DateTime.utc(),
    updatedAt: DateTime.utc(),
  })

  test('the accepted link lands the new account admitted', async ({ assert }) => {
    const { account, admission } = await setup()
    const result = await admission.operator.bootstrap({
      email: ' Boss@Example.TEST ',
      role: 'owner',
    })
    assert.equal(result.invitation.email, 'boss@example.test')
    assert.isNull(result.invitation.inviterId)
    assert.isString(result.url)
    const [pending] = await waiting()
    assert.equal(pending.bootstrap_email, 'boss@example.test')
    assert.equal(pending.approval_status, 'approved')
    assert.equal(pending.invitation_id, result.invitation.id)

    const user = await account.invitations.accept({
      token: tokenFrom(result.url),
      password: 'ownerPassword1',
    })
    assert.isTrue(await admission.isAdmitted(user.id))
    const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
    assert.deepEqual(
      [row.invitation_source, row.invited_role, row.approval_status, row.approval_actor_id],
      ['invitation', 'owner', 'approved', null]
    )
    assert.isNull(row.bootstrap_email)
    assert.equal(row.approval_actor_kind, 'operator')
    assert.deepEqual(row.approval_decided_at, pending.approval_decided_at)
    assert.lengthOf(await waiting(), 0)
    assert.lengthOf(await kit.db.from('account_admissions'), 1)
  })

  test('only the invitation the bootstrap issued attaches, matched at sign-in or not', async ({
    assert,
  }) => {
    const { admission } = await setup()
    const issued = await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    const evidence = withInvitationEvidence()

    const member = await insertUser(kit, { email: 'boss@example.test' })
    await new TransactionManager(kit.db).run((trx) =>
      evidence(member, operatorInvitation('boss@example.test', 7), trx)
    )
    assert.isFalse(await admission.isAdmitted(member.id))
    assert.lengthOf(await waiting(), 1)

    // A member invitation kept after its inviter was deleted has no inviter either.
    await kit.db.from('account_admissions').where('user_id', member.id).delete()
    await new TransactionManager(kit.db).run((trx) =>
      evidence(member, operatorInvitation('boss@example.test', null), trx)
    )
    assert.isFalse(await admission.isAdmitted(member.id))
    assert.lengthOf(await waiting(), 1)

    await kit.db.from('account_admissions').where('user_id', member.id).delete()
    await new TransactionManager(kit.db).run((trx) =>
      evidence(member, operatorInvitation('boss@example.test', null, issued.invitation.id), trx)
    )
    assert.isTrue(await admission.isAdmitted(member.id))
    assert.lengthOf(await waiting(), 0)
  })

  test('drops waiting approval after a different operator invitation supersedes it', async ({
    assert,
  }) => {
    const { account, admission } = await setup()
    const email = 'jessica.cruz@example.test'
    const initial = await admission.operator.bootstrap({ email, role: 'owner' })
    const replacement = await account.operator.invite({ email, role: 'member', deliver: 'print' })
    assert.notEqual(initial.invitation.id, replacement.invitation.id)
    const user = await account.invitations.accept({
      token: tokenFrom(replacement.url),
      password: 'ownerPassword1',
    })
    const record = await admission.record(user.id)
    assert.isNull(record?.approval)
    assert.lengthOf(await waiting(), 0)
  })

  test('drops expired waiting approval when a fresh scoped invitation is accepted', async ({
    assert,
  }) => {
    const { account, admission, recorder } = await setup()
    const email = 'guy.gardner@example.test'
    const inviter = await insertUser(kit, { email: 'john.stewart@example.test' })
    const issued = await admission.operator.bootstrap({ email, role: 'owner' })
    await kit.db
      .from('account_invitations')
      .where('id', issued.invitation.id)
      .update({
        expires_at: dbTime(kit, DateTime.utc().minus({ days: 1 })),
      })
    const scoped = await account.invitations.send({
      actorId: inviter.id,
      email,
      role: 'member',
      scope: 'corps',
    })
    const user = await account.invitations.accept({
      token: tokenFrom(recorder.calls.at(-1)!.args[1]),
      password: 'ownerPassword1',
    })
    const record = await admission.record(user.id)
    assert.equal(record?.invitation?.invitationId, scoped.id)
    assert.isNull(record?.approval)
    assert.lengthOf(await waiting(), 0)
  })

  const expire = (invitationId: number) =>
    kit.db
      .from('account_invitations')
      .where('id', invitationId)
      .update({ expires_at: dbTime(kit, DateTime.utc().minus({ days: 1 })) })
  // eslint-disable-next-line @unicorn/no-await-expression-member -- Read the column at the call site.
  const waitingEmails = async () => (await waiting()).map((row) => row.bootstrap_email).sort()

  test('a bootstrap drops waiting approvals whose invitation expired and keeps live ones', async ({
    assert,
  }) => {
    const { admission } = await setup()
    await admission.operator.bootstrap({ email: 'live@example.test', role: 'owner' })
    const stale = await admission.operator.bootstrap({ email: 'stale@example.test', role: 'owner' })
    await expire(stale.invitation.id)
    await admission.operator.bootstrap({ email: 'next@example.test', role: 'owner' })
    assert.deepEqual(await waitingEmails(), ['live@example.test', 'next@example.test'])
  })

  test('a bootstrap keeps a waiting approval whose invitation expired under a minute ago', async ({
    assert,
  }) => {
    const { admission } = await setup()
    const recent = await admission.operator.bootstrap({
      email: 'recent@example.test',
      role: 'owner',
    })
    await kit.db
      .from('account_invitations')
      .where('id', recent.invitation.id)
      .update({ expires_at: dbTime(kit, DateTime.utc().minus({ seconds: 30 })) })
    await admission.operator.bootstrap({ email: 'next@example.test', role: 'owner' })
    assert.deepEqual(await waitingEmails(), ['next@example.test', 'recent@example.test'])
  })

  test('accepting any invitation drops stale waiting approvals for other addresses', async ({
    assert,
  }) => {
    const { account, admission, recorder } = await setup()
    const inviter = await insertUser(kit, { email: 'kyle.rayner@example.test' })
    await admission.operator.bootstrap({ email: 'live@example.test', role: 'owner' })
    const stale = await admission.operator.bootstrap({ email: 'stale@example.test', role: 'owner' })
    await expire(stale.invitation.id)
    await account.invitations.send({
      actorId: inviter.id,
      email: 'member@example.test',
      role: 'member',
    })
    await account.invitations.accept({
      token: tokenFrom(recorder.calls.at(-1)!.args[1]),
      password: 'memberPassword1',
    })
    assert.deepEqual(await waitingEmails(), ['live@example.test'])
  })

  test('operator approval recovers a bootstrap accepted without the evidence hook', async ({
    assert,
  }) => {
    const { account, admission } = await makeAdmission(kit, allRequirements)
    await admission.operator.bootstrap({ email: 'live@example.test', role: 'owner' })
    const issued = await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    const user = await account.invitations.accept({
      token: tokenFrom(issued.url),
      password: 'ownerPassword1',
    })
    assert.isFalse(await admission.isAdmitted(user.id))
    assert.deepEqual(await waitingEmails(), ['boss@example.test', 'live@example.test'])

    const record = await admission.operator.approve({ email: 'boss@example.test' })
    assert.equal(record.approval?.status, 'approved')
    assert.deepEqual(await waitingEmails(), ['live@example.test'])
  })

  test('cancels only the waiting approval, leaving the replacement link usable', async ({
    assert,
  }) => {
    const { account, admission } = await setup()
    await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    const issued = await admission.operator.bootstrap({ email: 'boss@example.test', role: 'admin' })
    const [pending] = await waiting()
    assert.equal(pending.invitation_id, issued.invitation.id)
    assert.isTrue(await admission.operator.cancelBootstrap({ email: 'BOSS@example.test' }))
    assert.lengthOf(await waiting(), 0)
    assert.isFalse(await admission.operator.cancelBootstrap({ email: 'boss@example.test' }))
    const invitations = await kit.db.from('account_invitations').select('id')
    assert.deepEqual(invitations, [{ id: issued.invitation.id }])

    const user = await account.invitations.accept({
      token: tokenFrom(issued.url),
      password: 'ownerPassword1',
    })
    assert.equal(user.email, 'boss@example.test')
    const record = await admission.record(user.id)
    assert.equal(record?.invitation?.invitationId, issued.invitation.id)
    assert.isNull(record?.approval)
    assert.isFalse(await admission.isAdmitted(user.id))
  })

  test('verifies the committed approval through the writer', async ({ assert }) => {
    let sent = false
    const { admission } = await makeAdmission(kit, allRequirements, {
      onLifecycleNotification: async (event) => {
        if (event.type === 'invitation.sent') sent = true
      },
    })
    const connection = kit.db.connection.bind(kit.db)
    const modes: (string | undefined)[] = []
    kit.db.connection = (...args) => {
      if (sent) modes.push(args[1]?.mode)
      return connection(...args)
    }
    try {
      await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
      assert.deepEqual(modes, ['write'])
    } finally {
      kit.db.connection = connection
    }
  })

  test('cancellation requires enabled approval even when a waiting approval exists', async ({
    assert,
  }) => {
    const email = 'carol.danvers@example.test'
    const { admission: enabled } = await setup()
    const issued = await enabled.operator.bootstrap({ email, role: 'owner' })
    const { admission } = await makeAdmission(kit, { domains: { allowed: ['example.test'] } })

    const error = await admission.operator
      .cancelBootstrap({ email })
      .catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ADMISSION_APPROVAL_DISABLED)
    assert.instanceOf(error, InvalidArgumentsException)
    assert.propertyVal(error, 'code', 'E_INVALID_ARGUMENTS_EXCEPTION')
    assert.propertyVal(error, 'status', 500)
    assert.propertyVal(error, 'message', 'Admission approval is disabled')
    const pending = await waiting().first()
    assert.equal(pending?.invitation_id, issued.invitation.id)
  })

  test('cancellation during issue preserves the committed follow-up fault on the conflict', async ({
    assert,
  }) => {
    const email = 'barbara.gordon@example.test'
    const observer = new Error('private observer failure')
    let cancelled = false
    const { admission } = await makeAdmission(kit, allRequirements, {
      onLifecycleNotification: async (event) => {
        if (event.type !== 'invitation.sent') return
        cancelled = await admission.operator.cancelBootstrap({ email })
        throw observer
      },
    })

    const error = await admission.operator
      .bootstrap({ email, role: 'owner' })
      .catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED)
    assert.instanceOf(error, E_ADMISSION_CONFLICT)
    const conflict = error as InstanceType<typeof E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED>
    assert.equal(conflict.code, 'E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED')
    assert.equal(conflict.reason, 'bootstrap_approval_changed')
    assert.deepEqual(conflict.cause, {
      name: 'PostCommitException',
      message: 'Invitation committed but follow-ups failed',
    })
    assert.isTrue(cancelled)
    assert.lengthOf(await waiting(), 0)
    assert.lengthOf(await kit.db.from('account_invitations').where('email', email), 1)
  })

  test('a bootstrap whose approval vanished while inviting prints no link', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, allRequirements, {
      onInvitationAccepted: withInvitationEvidence(),
      // Stands in for a concurrent cancel or second bootstrap while the invitation is issued.
      onLifecycleNotification: async (event) => {
        if (event.type === 'invitation.sent')
          await kit.db.from('account_admissions').whereNull('user_id').delete()
      },
    })
    const error = await admission.operator
      .bootstrap({ email: 'boss@example.test', role: 'owner' })
      .catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED)
    assert.propertyVal(error, 'code', 'E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED')
    assert.propertyVal(error, 'reason', 'bootstrap_approval_changed')
  })

  test('list and decisions never see a waiting approval', async ({ assert }) => {
    const { admission } = await setup()
    // Listing needs an admitted actor; its row sorts last so it never hides the order under test.
    const actor = await insertUser(kit, { email: 'actor@example.test' })
    await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
    await kit.db
      .from('account_admissions')
      .where('user_id', actor.id)
      .update({ created_at: dbTime(kit, DateTime.utc().plus({ days: 1 })) })
    await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    const emails = (page: { items: Array<{ email: string }> }) => page.items.map((i) => i.email)
    assert.deepEqual(emails(await admission.list({ credential: 'trusted', actorId: actor.id })), [
      actor.email,
    ])
    assert.deepEqual(
      emails(
        await admission.list({ credential: 'trusted', actorId: actor.id, status: 'approved' })
      ),
      [actor.email]
    )
    // The waiting row is older than the account's row, yet the first page of one holds the account.
    const person = await insertUser(kit, { email: 'person@example.test' })
    await admission.operator.approve({ email: person.email })
    const page = await admission.list({ credential: 'trusted', actorId: actor.id, limit: 1 })
    assert.deepEqual(emails(page), [person.email])
    const next = await admission.list({
      credential: 'trusted',
      actorId: actor.id,
      limit: 1,
      cursor: page.nextCursor!,
    })
    assert.deepEqual(emails(next), [actor.email])
    assert.isNull(next.nextCursor)
  })

  test('an account that already has a record keeps it and leaves the waiting approval', async ({
    assert,
  }) => {
    const { admission } = await setup()
    await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    const user = await insertUser(kit, { email: 'boss@example.test' })
    await kit.db.table('account_admissions').insert({
      user_id: user.id,
      requested_at: dbTime(kit),
      created_at: dbTime(kit),
      updated_at: dbTime(kit),
    })
    await new TransactionManager(kit.db).run((trx) =>
      withInvitationEvidence()(user, operatorInvitation('boss@example.test', null), trx)
    )
    const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
    assert.equal(row.invitation_source, 'invitation')
    assert.isNull(row.approval_status)
    assert.lengthOf(await waiting(), 1)
  })

  const withRegistration = () =>
    makeAdmission(kit, allRequirements, {
      onInvitationAccepted: withInvitationEvidence(),
      enabled: ['registration', 'emailVerification', 'invitations'],
    })

  // Registers the address after its bootstrap, then activates it, consuming the issued invitation.
  async function activateAfter(
    service: Awaited<ReturnType<typeof withRegistration>>,
    email: string,
    beforeActivation: (userId: number) => Promise<void>
  ) {
    const { account, recorder } = service
    const user = await account.registration.register({ email, password: 'ownerPassword1' })
    await beforeActivation(user.id as number)
    const link = recorder.calls.findLast((call) => call.method === 'accountActivationProvision')
    await account.emailVerification.complete({
      token: tokenFrom(link!.args[1]),
      password: 'ownerPassword1',
    })
    return user
  }

  test('activation attaches the bootstrap approval to an existing row without a decision', async ({
    assert,
  }) => {
    const service = await withRegistration()
    const { admission } = service
    const email = 'diana.prince@example.test'
    const issued = await admission.operator.bootstrap({ email, role: 'owner' })
    const pending = await waiting().first()
    const user = await activateAfter(service, email, async () => {
      await admission.operator.grantInvitation({ email })
    })
    assert.lengthOf(await kit.db.from('account_invitations').where('id', issued.invitation.id), 0)
    const row = await kit.db.from('account_admissions').where('user_id', user.id).first()
    assert.deepEqual(
      [row.invitation_source, row.approval_status, row.approval_actor_kind, row.approval_actor_id],
      ['operator', 'approved', 'operator', null]
    )
    assert.deepEqual(row.approval_decided_at, pending.approval_decided_at)
    assert.isTrue(await admission.isAdmitted(user.id))
    assert.lengthOf(await waiting(), 0)
  })

  test('activation keeps an existing decision and discards the bootstrap approval', async ({
    assert,
  }) => {
    const service = await withRegistration()
    const { admission } = service
    const email = 'zatanna.zatara@example.test'
    await admission.operator.bootstrap({ email, role: 'owner' })
    const user = await activateAfter(service, email, async (userId) => {
      await admission.operator.grantInvitation({ email })
      await writeAdmissionRow(kit, userId, { invited: true, approval: 'rejected' })
    })
    const record = await admission.record(user.id)
    assert.equal(record?.approval?.status, 'rejected')
    assert.isFalse(await admission.isAdmitted(user.id))
    assert.lengthOf(await waiting(), 0)
  })

  test('refuses a registered address, a bad role or address, and writes nothing', async ({
    assert,
  }) => {
    const { admission } = await setup()
    await admission.operator.bootstrap({ email: 'taken@example.test', role: 'owner' })
    await insertUser(kit, { email: 'taken@example.test' })
    await assert.rejects(
      () => admission.operator.bootstrap({ email: 'taken@example.test', role: 'owner' }),
      E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED
    )
    for (const input of [
      { email: 'boss@example.test', role: '' },
      { email: 'boss@example.test', role: 'x'.repeat(65) },
      { email: 'not-an-email', role: 'owner' },
    ])
      await assert.rejects(() => admission.operator.bootstrap(input), InvalidArgumentsException)
    // The earlier waiting approval for the taken address is left as it was.
    assert.deepEqual(
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      (await kit.db.from('account_admissions')).map((row) => row.bootstrap_email),
      ['taken@example.test']
    )
    assert.lengthOf(await kit.db.from('account_invitations'), 1)
  })

  test('the sent observer sees the committed matching invitation and approval', async ({
    assert,
  }) => {
    let paired = false
    const { admission } = await makeAdmission(kit, allRequirements, {
      onLifecycleNotification: async (event) => {
        if (event.type !== 'invitation.sent') return
        const pending = await waiting().first()
        const invitation = await kit.db
          .from('account_invitations')
          .where('id', event.invitationId)
          .first()
        paired = Boolean(pending && invitation && pending.invitation_id === invitation.id)
      },
    })
    await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    assert.isTrue(paired)
  })

  test('overlapping bootstraps expose only the surviving committed pair', async ({ assert }) => {
    let enter!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let first = true
    let committedPairVisible = false
    const { admission, account } = await makeAdmission(kit, allRequirements, {
      onInvitationAccepted: withInvitationEvidence(),
      onLifecycleNotification: async (event) => {
        if (event.type !== 'invitation.sent' || !first) return
        first = false
        const pending = await waiting().first()
        const invitation = await kit.db
          .from('account_invitations')
          .where('id', event.invitationId)
          .first()
        committedPairVisible = Boolean(
          pending && invitation && pending.invitation_id === invitation.id
        )
        enter()
        await held
      },
    })
    const earlier = admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    const rejected = assert.rejects(() => earlier, /replaced or cancelled/)
    try {
      await entered
      assert.isTrue(committedPairVisible)
      const later = await admission.operator.bootstrap({
        email: 'boss@example.test',
        role: 'admin',
      })
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      assert.equal((await waiting().first()).invitation_id, later.invitation.id)
      release()
      await rejected
      const user = await account.invitations.accept({
        token: tokenFrom(later.url),
        password: 'ownerPassword1',
      })
      assert.isTrue(await admission.isAdmitted(user.id))
      assert.lengthOf(await kit.db.from('account_admissions'), 1)
    } finally {
      release()
    }
  })

  test('an approval database failure rolls back replacement and emits no event', async ({
    assert,
  }) => {
    const events: string[] = []
    const { admission, account, config } = await makeAdmission(kit, allRequirements, {
      onInvitationAccepted: withInvitationEvidence(),
      onLifecycleNotification: async (event) => {
        events.push(event.type)
      },
    })
    const original = await admission.operator.bootstrap({
      email: 'boss@example.test',
      role: 'owner',
    })
    const prior = await waiting().first()
    events.length = 0
    const find = config.users.findByEmail.bind(config.users)
    config.users.findByEmail = async (email, trx) => {
      const user = await find(email, trx)
      if (trx) {
        const table = trx.table.bind(trx)
        trx.table = ((name: string) => {
          const builder = table(name)
          if (name === 'account_admissions') {
            const insert = builder.insert.bind(builder)
            builder.insert = ((row: object) =>
              insert({ ...row, missing_approval_column: true })) as typeof builder.insert
          }
          return builder
        }) as typeof trx.table
      }
      return user
    }
    try {
      await assert.rejects(
        () => admission.operator.bootstrap({ email: 'boss@example.test', role: 'admin' }),
        /missing_approval_column/
      )
    } finally {
      config.users.findByEmail = find
    }
    assert.deepEqual(await waiting().first(), prior)
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.equal((await kit.db.from('account_invitations').first()).id, original.invitation.id)
    assert.deepEqual(events, [])
    const user = await account.invitations.accept({
      token: tokenFrom(original.url),
      password: 'ownerPassword1',
    })
    assert.isTrue(await admission.isAdmitted(user.id))
  })
  test('a committed observer failure returns the usable link and ordinary operator fault', async ({
    assert,
  }) => {
    const { admission, account } = await makeAdmission(kit, allRequirements, {
      onInvitationAccepted: withInvitationEvidence(),
      onLifecycleNotification: async (event) => {
        if (event.type === 'invitation.sent') throw new Error('observer unavailable')
      },
    })
    const issued = await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    assert.equal(issued.fault?.name, 'PostCommitException')
    const user = await account.invitations.accept({
      token: tokenFrom(issued.url),
      password: 'ownerPassword1',
    })
    assert.isTrue(await admission.isAdmitted(user.id))
  })

  test('the invitation capability gate prevents bootstrap writes', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, allRequirements, { enabled: [] })
    await assert.rejects(
      () => admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' }),
      E_ACCOUNT_KIT_CAPABILITY_DISABLED
    )
    assert.lengthOf(await waiting(), 0)
    assert.lengthOf(await kit.db.from('account_invitations'), 0)
  })

  test('an account registered after the precheck prevents replacement under the invitation lock', async ({
    assert,
  }) => {
    const { admission, config } = await setup()
    const issued = await admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
    const prior = await waiting().first()
    const find = config.users.findByEmail.bind(config.users)
    let registered = false
    config.users.findByEmail = async (email, trx) => {
      const found = await find(email, trx)
      if (!trx && !registered) {
        registered = true
        await insertUser(kit, { email })
      }
      return found
    }
    try {
      await assert.rejects(
        () => admission.operator.bootstrap({ email: 'boss@example.test', role: 'admin' }),
        E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED
      )
    } finally {
      config.users.findByEmail = find
    }
    assert.deepEqual(await waiting().first(), prior)
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.equal((await kit.db.from('account_invitations').first()).id, issued.invitation.id)
  })

  for (const existing of [false, true]) {
    test(`issues a fresh lifetime after the locked eligibility check for an ${existing ? 'existing' : 'absent'} key`, async ({
      assert,
    }) => {
      const { admission, account, config } = await makeAdmission(kit, allRequirements, {
        expiresIn: { invitation: 1 },
      })
      if (existing) await admission.operator.bootstrap({ email: 'boss@example.test', role: 'old' })
      const originalClock = Settings.now
      let clock = Math.floor(Date.now() / 1000) * 1000
      Settings.now = () => clock
      const find = config.users.findByEmail.bind(config.users)
      config.users.findByEmail = async (email, trx) => {
        const user = await find(email, trx)
        if (trx) clock += 2_000
        return user
      }
      try {
        const issued = await admission.operator.bootstrap({
          email: 'boss@example.test',
          role: 'owner',
        })
        assert.equal(issued.invitation.createdAt.toMillis(), Math.floor(clock / 1000) * 1000)
        assert.equal(
          issued.invitation.expiresAt.toMillis(),
          Math.floor(clock / 1000) * 1000 + 1_000
        )
        assert.isNotNull(await account.invitations.inspect({ token: tokenFrom(issued.url) }))
      } finally {
        Settings.now = originalClock
        config.users.findByEmail = find
      }
    })
  }

  if (locksRows) {
    test('a bootstrap sweeps in the same row order as a concurrent sweep', async ({ assert }) => {
      const { admission } = await setup()
      // Two stale waiting rows whose invitations are gone, the other address scanned first.
      const stale = async (email: string, invitationId: number) => {
        await kit.db.table('account_admissions').insert({
          user_id: null,
          bootstrap_email: email,
          invitation_id: invitationId,
          approval_status: 'approved',
          approval_actor_kind: 'operator',
          approval_decided_at: dbTime(kit),
          created_at: dbTime(kit),
          updated_at: dbTime(kit),
        })
        const row = await waiting().where('bootstrap_email', email).first()
        return row.id as number
      }
      const other = await stale('other@example.test', 9001)
      const own = await stale('boss@example.test', 9002)

      // A concurrent sweep that has locked the other row and next deletes this address's row.
      const sweep = await kit.db.transaction()
      let bootstrap: Promise<unknown> | undefined
      try {
        const { rows } = await sweep.rawQuery('select pg_backend_pid() as id').exec()
        await sweep.from('account_admissions').where('id', other).forUpdate().first()
        bootstrap = admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
        void bootstrap.catch(() => {})
        await waitForBlockedBy(kit, assert, String(rows[0].id))
        await sweep.from('account_admissions').where('id', own).delete()
        await sweep.commit()
      } catch (error) {
        if (!sweep.isCompleted) await sweep.rollback()
        throw error
      } finally {
        await bootstrap?.catch(() => {})
      }
      const issued = (await bootstrap) as Awaited<ReturnType<typeof admission.operator.bootstrap>>
      assert.deepEqual(
        // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
        (await waiting()).map((row) => [row.bootstrap_email, row.invitation_id]),
        [['boss@example.test', issued.invitation.id]]
      )
    })

    for (const existing of [false, true]) {
      test(`serializes overlapping writers for an ${existing ? 'existing' : 'absent'} invitation key`, async ({
        assert,
      }) => {
        const { admission, account, config } = await setup()
        if (existing)
          await admission.operator.bootstrap({ email: 'boss@example.test', role: 'old' })
        const reserved = createBarrier('first bootstrap reservation')
        let release!: () => void
        const hold = new Promise<void>((resolve) => {
          release = resolve
        })
        const find = config.users.findByEmail.bind(config.users)
        let first = true
        config.users.findByEmail = async (email, trx) => {
          if (trx && first) {
            first = false
            reserved.signal()
            await hold
          }
          return find(email, trx)
        }
        const earlier = startWithBackendId(kit, () =>
          admission.operator.bootstrap({ email: 'boss@example.test', role: 'owner' })
        )
        reserved.observe(earlier.operation)
        let later: Promise<Awaited<typeof earlier.operation>> | undefined
        try {
          await reserved.promise
          later = admission.operator.bootstrap({ email: 'boss@example.test', role: 'admin' })
          void later.catch(() => {})
          await waitForBlockedBy(kit, assert, await earlier.backendId)
          release()
          await earlier.operation
          const issued = await later
          // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
          assert.equal((await waiting().first()).invitation_id, issued.invitation.id)
          assert.lengthOf(await kit.db.from('account_invitations'), 1)
          const user = await account.invitations.accept({
            token: tokenFrom(issued.url),
            password: 'ownerPassword1',
          })
          assert.isTrue(await admission.isAdmitted(user.id))
        } finally {
          release()
          config.users.findByEmail = find
          await Promise.allSettled([earlier.operation, ...(later ? [later] : [])])
        }
      })
    }
  }
})
