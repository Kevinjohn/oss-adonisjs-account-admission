import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import type { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import { E_ACCOUNT_KIT_INVALID_SESSION } from '@kevinjohn/adonisjs-account-kit/errors'
import type { CurrentAccountInput, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { E_ADMISSION_FORBIDDEN } from '../src/errors.ts'
import type { AdmissionActorInput, AdmissionNotification } from '../src/types.ts'
import { makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { dbTime } from './helpers/db_time.ts'
import { insertUser } from './helpers/insert_user.ts'
import { createBarrier } from './helpers/lock_coordination.ts'

test.group('Admission revalidates the live Account Kit credential', (group) => {
  const kit = useAdmissionApp(group, { sqlitePoolMax: 1 })

  async function login(account: AccountKit, email: string): Promise<CurrentAccountInput> {
    let input: CurrentAccountInput | undefined
    await account.authentication.login(
      { email, password: 'password123', clientKey: 'admission-route' },
      {
        strategy: 'session',
        name: 'web',
        establish: async (userId, revision, sessionHandle) => {
          input = { userId, revision, sessionHandle }
        },
        terminate: async () => {},
      }
    )
    if (!input?.sessionHandle) throw new Error('Expected the guard to receive a tracked session')
    return input
  }

  function liveActor(
    account: AccountKit,
    currentInput: CurrentAccountInput
  ): Extract<AdmissionActorInput, { credential: 'live' }> {
    return {
      actorId: currentInput.userId,
      credential: 'live',
      current: async ({ trx }) => {
        const current = await account.authentication.currentInTransaction(currentInput, trx)
        return current.id
      },
    }
  }

  function trackAdmissionQueries() {
    const client = kit.db.connection().getWriteClient()
    const queries: string[] = []
    const capture = ({ sql }: { sql: string }) => {
      if (/\baccount_admissions\b/.test(sql)) queries.push(sql)
    }
    client.on('query', capture)
    return { queries, stop: () => client.off('query', capture) }
  }

  async function seed(allow = true) {
    const actor = await insertUser(kit, { email: 'approver@example.test' })
    const subject = await insertUser(kit, { email: 'pending@example.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    await writeAdmissionRow(kit, subject.id, { requested: true })
    const authorizations: (Trx | undefined)[] = []
    const events: AdmissionNotification[] = []
    const service = await makeAdmission(
      kit,
      {
        approval: {
          required: true,
          authorize: {
            list: async (_actor, context) => {
              authorizations.push(context?.trx)
              return allow
            },
            decide: async (_actor, _userId, context) => {
              authorizations.push(context?.trx)
              return allow
            },
          },
        },
        onEvent: async (event) => {
          events.push(event)
        },
      },
      {
        enabled: ['sessionManagement'],
        authentication: { strategy: 'session', guard: 'web' },
        sessionManagement: { idleExpiry: '1h', absoluteExpiry: '2h' },
        minRequestMs: 0,
      }
    )
    const input = await login(service.account, actor.email)
    // The host guard supplies this input only after authenticating the request.
    await service.account.authentication.current(input)
    return { ...service, actor, subject, input, authorizations, events }
  }

  test('lists and approves through the same transaction used for authorization', async ({
    assert,
  }) => {
    const { account, admission, subject, input, authorizations, events } = await seed()
    const live = liveActor(account, input)
    const verifications: Trx[] = []
    const actor = {
      ...live,
      current: async (context: Parameters<typeof live.current>[0]) => {
        verifications.push(context.trx)
        return live.current(context)
      },
    }

    const { queries, stop } = trackAdmissionQueries()
    try {
      const page = await admission.list({ ...actor, status: 'pending' })
      assert.deepEqual(
        page.items.map(({ userId }) => userId),
        [subject.id]
      )
      assert.isNotEmpty(queries)
    } finally {
      stop()
    }
    const approved = await admission.approve({ ...actor, userId: subject.id })
    assert.equal(approved.approval?.status, 'approved')
    assert.lengthOf(verifications, 2)
    assert.lengthOf(authorizations, 2)
    assert.strictEqual(verifications[0], authorizations[0])
    assert.strictEqual(verifications[1], authorizations[1])
    assert.deepEqual(
      events.map(({ type }) => type),
      ['admission.approved']
    )
  }).timeout(5_000)

  test('refuses a session changed after guard verification and before the route starts')
    .with(['revoked', 'revised', 'idle expiry', 'absolute expiry'] as const)
    .run(async ({ assert }, change) => {
      const { account, admission, actor, subject, input, authorizations, events } = await seed()
      const beforeAdmission = createBarrier('captured guard credential')
      const continueRoute = Promise.withResolvers<void>()
      const attempt = async () => {
        beforeAdmission.signal()
        await continueRoute.promise
        const live = liveActor(account, input)
        let verifierFailure: unknown
        const observed = {
          ...live,
          current: (context: Parameters<typeof live.current>[0]) =>
            live.current(context).catch((error: unknown) => {
              verifierFailure = error
              throw error
            }),
        }

        const { queries, stop } = trackAdmissionQueries()
        try {
          for (const operation of [
            () => admission.list({ ...observed, status: 'pending' }),
            () => admission.approve({ ...observed, userId: subject.id }),
          ]) {
            verifierFailure = undefined
            const error = await operation().catch((caught: unknown) => caught)
            assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_SESSION)
            assert.strictEqual(error, verifierFailure)
          }
          assert.isEmpty(queries)
        } finally {
          stop()
        }
      }

      const route = attempt()
      beforeAdmission.observe(route)
      try {
        await beforeAdmission.promise
        const now = DateTime.utc()
        if (change === 'revoked') {
          await account.authentication.sessions.revokeAll({ current: input })
        } else if (change === 'revised') {
          await kit.db
            .from('users')
            .where('id', actor.id)
            .update({ credentials_changed_at: dbTime(kit, now) })
        } else {
          await kit.db
            .from('account_sessions')
            .where('user_id', actor.id)
            .update(
              change === 'idle expiry'
                ? { expires_at: dbTime(kit, now.minus({ minutes: 1 })) }
                : { created_at: dbTime(kit, now.minus({ hours: 3 })) }
            )
        }
      } finally {
        continueRoute.resolve()
        await route
      }

      assert.isEmpty(authorizations)
      assert.isEmpty(events)
      const pending = await admission.record(subject.id)
      assert.isNull(pending?.approval)
    })
    .timeout(5_000)

  test('propagates a failure after credential verification and allows a caller retry', async ({
    assert,
  }) => {
    const { account, admission, actor, subject, input, authorizations, events } = await seed()
    const session = (client: Pick<Trx, 'from'>) =>
      client.from('account_sessions').where('user_id', actor.id)
    await session(kit.db).update({
      last_seen_at: dbTime(kit, DateTime.utc().minus({ minutes: 6 })),
    })
    const before = await session(kit.db).first()
    const live = liveActor(account, input)
    const verified = createBarrier('verified Admission credential')
    const finish = Promise.withResolvers<void>()
    const failure = new Error('Route verification callback failed')
    const approval = admission.approve({
      ...live,
      userId: subject.id,
      current: async (context) => {
        await live.current(context)
        const touched = await session(context.trx).first()
        assert.notDeepEqual(touched.last_seen_at, before.last_seen_at)
        verified.signal()
        await finish.promise
        throw failure
      },
    })
    verified.observe(approval)
    const outcome = approval.catch((error: unknown) => error)
    try {
      await verified.promise
      assert.isEmpty(authorizations)
      assert.isEmpty(events)
    } finally {
      finish.resolve()
      await outcome
    }
    assert.strictEqual(await outcome, failure)
    const rolledBack = await session(kit.db).first()
    assert.deepEqual(rolledBack.last_seen_at, before.last_seen_at)
    const pending = await admission.record(subject.id)
    assert.isNull(pending?.approval)

    const approved = await admission.approve({ ...live, userId: subject.id })
    assert.equal(approved.approval?.status, 'approved')
    assert.lengthOf(authorizations, 1)
    assert.deepEqual(
      events.map(({ type }) => type),
      ['admission.approved']
    )
  }).timeout(5_000)

  test('keeps the Admission forbidden error after successful credential verification', async ({
    assert,
  }) => {
    const { account, admission, subject, input, authorizations, events } = await seed(false)
    const live = liveActor(account, input)
    await assert.rejects(() => admission.list(live), E_ADMISSION_FORBIDDEN)
    await assert.rejects(
      () => admission.approve({ ...live, userId: subject.id }),
      E_ADMISSION_FORBIDDEN
    )
    assert.lengthOf(authorizations, 2)
    assert.isEmpty(events)
  }).timeout(5_000)
})
