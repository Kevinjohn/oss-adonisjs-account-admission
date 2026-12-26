import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { test } from '@japa/runner'
import {
  E_ADMISSION_FORBIDDEN,
  E_ADMISSION_INVALID_INPUT,
  E_ADMISSION_INVALID_TRANSITION,
  E_ADMISSION_POST_COMMIT,
  E_ADMISSION_REQUIRED,
  E_ADMISSION_UNKNOWN_ACTOR,
  E_ADMISSION_USER_NOT_FOUND,
} from '../src/errors.ts'
import type { AdmissionActorInput, AdmissionNotification } from '../src/types.ts'
import { createHash } from 'node:crypto'
import type {
  AccountUser,
  CurrentAccountInput,
  Trx,
  UserId,
} from '@kevinjohn/adonisjs-account-kit/types'
import { accessTokenDefaults } from './helpers/access_tokens.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { issueEmailChange } from './helpers/credentials.ts'
import { locksRows } from './helpers/dialect.ts'
import { insertUser, makeNotify, makeUsersAdapter, tokenFrom } from './helpers/fakes.ts'
import { startWithBackendId, waitForDatabaseLockWait } from './helpers/lock_coordination.ts'
import { clientChallenge, provider } from './helpers/social_identity.ts'

const approvalOnly = { approval: { required: true as const, authorize: allowDecisions } }
const transitions = ['approve', 'reject', 'revoke'] as const

test.group('admission decisions', (group) => {
  const kit = useAdmissionApp(group)

  async function owner(email = 'owner@example.test'): Promise<AccountUser> {
    const user = await insertUser(kit, { email })
    await writeAdmissionRow(kit, user.id, { approval: 'approved' })
    return user
  }
  const status = async (user: AccountUser) =>
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    (await kit.db.from('account_admissions').where('user_id', user.id).first())?.approval_status ??
    null

  test('an admitted approver applies each allowed transition and records who decided', async ({
    assert,
  }) => {
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(
      kit,
      { ...approvalOnly, onEvent: async (event) => void events.push(event) },
      {}
    )
    const actor = await owner()
    const subject = await insertUser(kit, { email: 'subject@example.test' })

    const input = { credential: 'trusted', actorId: actor.id, userId: subject.id } as const
    const approved = await admission.approve(input)
    assert.equal(approved.approval?.status, 'approved')
    assert.equal(approved.approval?.actorId, actor.id)
    assert.equal(approved.email, 'subject@example.test')
    await assert.rejects(() => admission.approve(input), E_ADMISSION_INVALID_TRANSITION)
    await assert.rejects(() => admission.reject(input), E_ADMISSION_INVALID_TRANSITION)
    const revoked = await admission.revoke(input)
    assert.equal(revoked.approval?.status, 'revoked')
    await assert.rejects(() => admission.revoke(input), E_ADMISSION_INVALID_TRANSITION)
    const restored = await admission.approve(input)
    assert.equal(restored.approval?.status, 'approved')

    const fresh = await insertUser(kit, { email: 'fresh@example.test' })
    const freshInput = { ...input, userId: fresh.id }
    await assert.rejects(() => admission.revoke(freshInput), E_ADMISSION_INVALID_TRANSITION)
    const rejected = await admission.reject(freshInput)
    assert.equal(rejected.approval?.status, 'rejected')
    assert.deepEqual(
      events.map((event) => [event.type, event.userId, 'actorId' in event ? event.actorId : null]),
      [
        ['admission.approved', subject.id, actor.id],
        ['admission.revoked', subject.id, actor.id],
        ['admission.approved', subject.id, actor.id],
        ['admission.rejected', fresh.id, actor.id],
      ]
    )
  })

  test('refuses self-decision, a non-admitted actor and a denying authorize', async ({
    assert,
  }) => {
    const actor = await owner()
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    const { admission } = await makeAdmission(kit, approvalOnly)
    await assert.rejects(
      () => admission.approve({ credential: 'trusted', actorId: actor.id, userId: actor.id }),
      E_ADMISSION_FORBIDDEN
    )

    const pending = await insertUser(kit, { email: 'pending@example.test' })
    await assert.rejects(
      () => admission.approve({ credential: 'trusted', actorId: pending.id, userId: subject.id }),
      E_ADMISSION_FORBIDDEN
    )
    await writeAdmissionRow(kit, actor.id, { approval: 'revoked' })
    await assert.rejects(
      () => admission.approve({ credential: 'trusted', actorId: actor.id, userId: subject.id }),
      E_ADMISSION_FORBIDDEN
    )
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })

    const seen: unknown[] = []
    const { admission: denying } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          decide: async (decider, userId, context) => {
            seen.push([decider.id, userId, Boolean(context?.trx)])
            return 'yes' as never
          },
          list: async () => true,
        },
      },
    })
    await assert.rejects(
      () => denying.approve({ credential: 'trusted', actorId: actor.id, userId: subject.id }),
      E_ADMISSION_FORBIDDEN
    )
    assert.deepEqual(seen, [[actor.id, subject.id, true]])
    assert.isNull(await status(subject))
  })

  test('keeps denial independent of subject existence for every transition', async ({ assert }) => {
    const actor = await owner()
    const pending = await insertUser(kit, { email: 'pending@example.test' })
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    const missingId = 999_999
    let allowed = false
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: { ...allowDecisions, decide: async () => allowed },
      },
    })

    for (const transition of transitions) {
      for (const actorId of [actor.id, pending.id]) {
        for (const userId of [subject.id, missingId]) {
          const error = await admission[transition]({
            credential: 'trusted',
            actorId,
            userId,
          }).catch((caught) => caught)
          assert.instanceOf(error, E_ADMISSION_FORBIDDEN)
          assert.include(error, {
            status: 403,
            code: 'E_ADMISSION_FORBIDDEN',
            message: 'Access denied',
          })
        }
      }
    }

    allowed = true
    for (const transition of transitions) {
      await assert.rejects(
        () =>
          admission[transition]({ credential: 'trusted', actorId: actor.id, userId: missingId }),
        'User not found'
      )
      await assert.rejects(
        () =>
          admission[transition]({
            credential: 'trusted',
            actorId: actor.id,
            userId: String(actor.id),
          }),
        E_ADMISSION_FORBIDDEN
      )
    }
  })

  test('locks an exact self-decision once before policy and still blocks aliased self-decisions', async ({
    assert,
  }) => {
    const actor = await owner('kori.anders@example.test')
    const users = makeUsersAdapter(kit.db, kit.hash)
    const consulted: UserId[] = []
    const { admission, account } = await makeAdmission(
      kit,
      {
        approval: {
          required: true,
          authorize: {
            ...allowDecisions,
            decide: async (_decider, userId) => {
              consulted.push(userId)
              return true
            },
          },
        },
      },
      {
        users: {
          ...users,
          findById: (id, trx) => users.findById(id === 'starfire' ? actor.id : id, trx),
        },
      }
    )
    const acquired: UserId[] = []
    const lock = account.users.lock
    account.users.lock = async (trx, id) => {
      acquired.push(id)
      await lock(trx, id === 'starfire' ? actor.id : id)
    }
    await assert.rejects(
      () =>
        admission.approve({
          credential: 'trusted',
          actorId: actor.id,
          userId: String(actor.id),
        }),
      E_ADMISSION_FORBIDDEN
    )
    assert.deepEqual(acquired, [actor.id])
    assert.deepEqual(consulted, [])

    acquired.length = 0
    await assert.rejects(
      () => admission.revoke({ credential: 'trusted', actorId: actor.id, userId: 'starfire' }),
      E_ADMISSION_FORBIDDEN
    )
    assert.deepEqual(consulted, ['starfire'])
    assert.equal(await status(actor), 'approved')
  })

  test('revalidates the live credential in the decision and listing transactions', async ({
    assert,
  }) => {
    const actor = await owner()
    const person = await insertUser(kit, { email: 'subject@example.test' })
    const other = await owner('other@example.test')
    await writeAdmissionRow(kit, person.id, { requested: true })
    let credentialTransaction: Trx | undefined
    let authorizations = 0
    const { account, admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          decide: async (_actor, _userId, context) => {
            authorizations++
            assert.strictEqual(context?.trx, credentialTransaction)
            return true
          },
          list: async (_actor, context) => {
            authorizations++
            assert.strictEqual(context?.trx, credentialTransaction)
            return true
          },
        },
      },
    })
    const lockedByTransaction = new WeakMap<Trx, UserId[]>()
    const lock = account.users.lock
    account.users.lock = async (trx, id) => {
      await lock(trx, id)
      lockedByTransaction.set(trx, [...(lockedByTransaction.get(trx) ?? []), id])
    }
    await kit.db.table('auth_access_tokens').multiInsert([
      { ...accessTokenDefaults, hash: 'actor-token', tokenable_id: actor.id },
      { ...accessTokenDefaults, hash: 'other-token', tokenable_id: other.id },
    ])
    let token = 'actor-token'
    let expectedLocks = [actor.id]
    const current: AdmissionActorInput['current'] = async ({ actorId, trx }) => {
      assert.equal(actorId, actor.id)
      assert.isTrue(trx.isTransaction)
      assert.sameMembers(lockedByTransaction.get(trx) ?? [], expectedLocks)
      credentialTransaction = trx
      const query = trx.from('auth_access_tokens').where('hash', token)
      if (locksRows) query.forUpdate()
      const row = await query.first()
      return row?.tokenable_id ?? null
    }
    const list = () => {
      expectedLocks = [actor.id]
      return admission.list({ credential: 'live', actorId: actor.id, current, status: 'pending' })
    }
    const page = await list()
    assert.deepEqual(
      page.items.map(({ userId }) => userId),
      [person.id]
    )
    const input = { credential: 'live', actorId: actor.id, current, userId: person.id } as const
    expectedLocks = [actor.id, person.id]
    const approved = await admission.approve(input)
    assert.equal(approved.approval?.status, 'approved')
    const revoked = await admission.revoke(input)
    assert.equal(revoked.approval?.status, 'revoked')

    token = 'other-token'
    await assert.rejects(list, E_ADMISSION_FORBIDDEN)
    expectedLocks = [actor.id, person.id]
    for (const transition of transitions)
      await assert.rejects(() => admission[transition](input), E_ADMISSION_FORBIDDEN)

    token = 'actor-token'
    await kit.db.from('auth_access_tokens').where('hash', token).delete()
    await assert.rejects(list, E_ADMISSION_FORBIDDEN)
    expectedLocks = [actor.id, person.id]
    for (const transition of transitions)
      await assert.rejects(() => admission[transition](input), E_ADMISSION_FORBIDDEN)

    assert.equal(authorizations, 3)
    assert.equal(await status(person), 'revoked')
  })

  test('refuses actor inputs that do not match a credential mode before authorizing or writing', async ({
    assert,
  }) => {
    const actor = await owner('storm@xmen.test')
    const subject = await insertUser(kit, { email: 'rogue@xmen.test' })
    await writeAdmissionRow(kit, subject.id, { requested: true })
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          decide: async () => assert.fail('an invalid credential reached the decision policy'),
          list: async () => assert.fail('an invalid credential reached the listing policy'),
        },
      },
    })
    for (const credential of [
      {},
      { credential: 'live' },
      { credential: 'trusted', current: async () => actor.id },
    ]) {
      const input = {
        actorId: actor.id,
        userId: subject.id,
        ...credential,
      } as AdmissionActorInput & { userId: UserId }
      await assert.rejects(() => admission.list(input), E_ADMISSION_FORBIDDEN)
      await assert.rejects(() => admission.approve(input), E_ADMISSION_FORBIDDEN)
    }
    assert.isNull(await status(subject))
  })

  test('reads live credentials from class accessors and methods', async ({ assert }) => {
    const actor = await owner('storm@xmen.test')
    const subject = await insertUser(kit, { email: 'iceman@xmen.test' })
    await writeAdmissionRow(kit, subject.id, { requested: true })
    const { admission } = await makeAdmission(kit, approvalOnly)
    let actorIdReads = 0
    class ApproverInput {
      credential = 'live' as const
      userId = subject.id
      status = 'pending' as const

      get actorId() {
        actorIdReads++
        return actor.id
      }

      async current() {
        assert.equal(actorIdReads, 1)
        return this.actorId
      }
    }

    const input = new ApproverInput()
    const page = await admission.list(input)
    assert.deepEqual(
      page.items.map(({ userId }) => userId),
      [subject.id]
    )
    assert.equal(actorIdReads, 2)
    actorIdReads = 0
    const record = await admission.approve(input)
    assert.equal(record.approval?.status, 'approved')
    assert.equal(actorIdReads, 2)
  })

  test('a decision keeps the actor and subject it locked at entry', async ({ assert }) => {
    const actor = await owner()
    const otherActor = await owner('other-owner@example.test')
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    const otherSubject = await insertUser(kit, { email: 'other-subject@example.test' })
    const events: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          ...allowDecisions,
          async decide(decider, userId) {
            assert.equal(decider.id, actor.id)
            assert.equal(userId, subject.id)
            return true
          },
        },
      },
      onEvent: async (event) => void events.push(event),
    })
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const input = {
      credential: 'live' as const,
      actorId: actor.id,
      userId: subject.id,
      async current() {
        entered.resolve()
        await resume.promise
        return actor.id
      },
    }
    const result = admission.approve(input)
    await entered.promise
    input.actorId = otherActor.id
    input.userId = otherSubject.id
    resume.resolve()

    const record = await result
    assert.equal(record.userId, subject.id)
    assert.equal(record.approval?.actorId, actor.id)
    assert.isNull(await status(otherSubject))
    assert.include(events[0], { actorId: actor.id, userId: subject.id })
  })

  test('listing keeps the actor and status filter it captured at entry', async ({ assert }) => {
    const actor = await owner()
    const otherActor = await owner('other-owner@example.test')
    const subject = await owner('approved-subject@example.test')
    const revoked = await insertUser(kit, { email: 'revoked-subject@example.test' })
    await writeAdmissionRow(kit, revoked.id, { approval: 'revoked' })
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          ...allowDecisions,
          async list(decider) {
            assert.equal(decider.id, actor.id)
            return true
          },
        },
      },
    })
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const input = {
      credential: 'live' as const,
      actorId: actor.id,
      status: 'approved' as 'approved' | 'revoked',
      async current() {
        entered.resolve()
        await resume.promise
        return actor.id
      },
    }
    const result = admission.list(input)
    await entered.promise
    input.actorId = otherActor.id
    input.status = 'revoked'
    resume.resolve()

    const page = await result
    const listed = page.items.map(({ userId }) => userId)
    assert.include(listed, subject.id)
    assert.notInclude(listed, revoked.id)
  })

  test('reports unknown actors and subjects, and a disabled approval requirement', async ({
    assert,
  }) => {
    const actor = await owner()
    const { admission } = await makeAdmission(kit, approvalOnly)
    await assert.rejects(
      () => admission.approve({ credential: 'trusted', actorId: actor.id, userId: 999_999 }),
      E_ADMISSION_USER_NOT_FOUND
    )
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    await assert.rejects(
      () => admission.approve({ credential: 'trusted', actorId: 999_999, userId: subject.id }),
      E_ADMISSION_UNKNOWN_ACTOR
    )
    const { admission: noApproval } = await makeAdmission(kit, { invitation: { required: true } })
    for (const run of [
      () => noApproval.approve({ credential: 'trusted', actorId: actor.id, userId: subject.id }),
      () => noApproval.reject({ credential: 'trusted', actorId: actor.id, userId: subject.id }),
      () => noApproval.revoke({ credential: 'trusted', actorId: actor.id, userId: subject.id }),
      () => noApproval.list({ credential: 'trusted', actorId: actor.id }),
      () => noApproval.request({ userId: subject.id, revision: null }),
      () => noApproval.operator.approve({ email: subject.email }),
      () => noApproval.operator.revoke({ email: subject.email }),
    ])
      await assert.rejects(run, InvalidArgumentsException)
  })

  test('a failing event hook is a E_ADMISSION_POST_COMMIT with the decision committed', async ({
    assert,
  }) => {
    const actor = await owner()
    const subject = await insertUser(kit, { email: 'subject@example.test' })
    const observer = new Error('audit log down')
    const received: AdmissionNotification[] = []
    const { admission } = await makeAdmission(kit, {
      ...approvalOnly,
      onEvent: async (event) => {
        received.push(event)
        throw observer
      },
    })
    const error = await admission
      .approve({ credential: 'trusted', actorId: actor.id, userId: subject.id })
      .catch((caught) => caught)
    assert.instanceOf(error, E_ADMISSION_POST_COMMIT)
    assert.equal(await status(subject), 'approved')
    // A retried decision is refused as a conflict, so the error carries the undelivered payload.
    assert.equal(received[0].type, 'admission.approved')
    assert.deepEqual(error.cause, { kind: 'observer', observer, notification: received[0] })
  })

  test('concurrent decisions on one subject apply in some serial order', async ({ assert }) => {
    const first = await owner('first@example.test')
    const second = await owner('second@example.test')
    const { admission } = await makeAdmission(kit, approvalOnly)
    for (const [left, right] of [
      ['approve', 'approve'],
      ['reject', 'reject'],
      ['approve', 'reject'],
    ] as const) {
      const subject = await insertUser(kit, { email: `${left}-${right}@example.test` })
      const results = await Promise.allSettled([
        admission[left]({ credential: 'trusted', actorId: first.id, userId: subject.id }),
        admission[right]({ credential: 'trusted', actorId: second.id, userId: subject.id }),
      ])
      const won = results.filter((result) => result.status === 'fulfilled')
      for (const result of results)
        if (result.status === 'rejected')
          assert.instanceOf(result.reason, E_ADMISSION_INVALID_TRANSITION)
      assert.lengthOf(await kit.db.from('account_admissions').where('user_id', subject.id), 1)
      const final = await status(subject)
      if (left === right) {
        assert.lengthOf(won, 1)
        assert.equal(final, left === 'approve' ? 'approved' : 'rejected')
      } else {
        // Approve then reject refuses the reject; reject then approve applies both.
        assert.equal(final, 'approved')
        assert.include([1, 2], won.length)
      }
    }
  })

  if (!locksRows) {
    test('SQLite global writer serialization allows one reciprocal revocation', async ({
      assert,
    }) => {
      const first = await owner('first@example.test')
      const second = await owner('second@example.test')
      const { admission } = await makeAdmission(kit, approvalOnly)
      const results = await Promise.allSettled([
        admission.revoke({ credential: 'trusted', actorId: first.id, userId: second.id }),
        admission.revoke({ credential: 'trusted', actorId: second.id, userId: first.id }),
      ])
      assert.lengthOf(
        results.filter((result) => result.status === 'fulfilled'),
        1
      )
      const refused = results.find((result) => result.status === 'rejected')
      assert.instanceOf((refused as PromiseRejectedResult).reason, E_ADMISSION_FORBIDDEN)
      assert.include(['approved', 'revoked'], await status(first))
      assert.include(['approved', 'revoked'], await status(second))
      assert.notEqual(await status(first), await status(second))
    })
  }

  if (locksRows) {
    test('reciprocal decisions wait on the shared sorted user locks', async ({ assert }) => {
      const first = await owner('first@example.test')
      const second = await owner('second@example.test')
      let authorizeReady!: () => void
      let releaseAuthorize!: () => void
      const ready = new Promise<void>((resolve) => {
        authorizeReady = resolve
      })
      const hold = new Promise<void>((resolve) => {
        releaseAuthorize = resolve
      })
      const { admission } = await makeAdmission(kit, {
        approval: {
          required: true,
          authorize: {
            decide: async () => {
              authorizeReady()
              await hold
              return true
            },
            list: async () => true,
          },
        },
      })

      let firstOperation: Promise<unknown> | undefined
      let secondOperation: Promise<unknown> | undefined
      const firstTracked = startWithBackendId(kit, () =>
        admission.revoke({ credential: 'trusted', actorId: first.id, userId: second.id })
      )
      firstOperation = firstTracked.operation
      try {
        const firstBackendId = await firstTracked.backendId
        const firstOutcome = firstTracked.operation.then(
          () => ({ kind: 'completed' as const }),
          (error: unknown) => ({ kind: 'failed' as const, error })
        )
        const firstStage = await Promise.race([ready.then(() => null), firstOutcome])
        if (firstStage) {
          if (firstStage.kind === 'failed') throw firstStage.error
          throw new Error('First reciprocal decision completed before authorization was held')
        }

        const secondTracked = startWithBackendId(kit, () =>
          admission.revoke({ credential: 'trusted', actorId: second.id, userId: first.id })
        )
        secondOperation = secondTracked.operation
        const secondBackendId = await secondTracked.backendId
        const secondOutcome = secondTracked.operation.then(
          () => ({ kind: 'completed' as const }),
          (error: unknown) => ({ kind: 'failed' as const, error })
        )
        const lockWait = waitForDatabaseLockWait(kit, assert, secondBackendId, firstBackendId).then(
          () => ({ kind: 'waiting' as const }),
          (error: unknown) => ({ kind: 'wait-failed' as const, error })
        )
        const secondStage = await Promise.race([lockWait, secondOutcome])
        if (secondStage.kind === 'failed' || secondStage.kind === 'wait-failed')
          throw secondStage.error
        if (secondStage.kind === 'completed')
          throw new Error('Opposite decision completed before a database lock wait was observed')

        releaseAuthorize()
        const results = await Promise.allSettled([firstTracked.operation, secondTracked.operation])
        assert.equal(results[0].status, 'fulfilled')
        assert.equal(results[1].status, 'rejected')
        assert.instanceOf((results[1] as PromiseRejectedResult).reason, E_ADMISSION_FORBIDDEN)
        assert.equal(await status(first), 'approved')
        assert.equal(await status(second), 'revoked')
      } finally {
        releaseAuthorize()
        await firstOperation?.catch(() => {})
        await secondOperation?.catch(() => {})
      }
    }).timeout(10_000)
  }

  test('a reset invalidates the magic-link session without lifting rejection on the new login', async ({
    assert,
  }) => {
    const { account, admission, recorder } = await makeAdmission(kit, approvalOnly, {
      enabled: ['magicLinkLogin', 'passwordReset'],
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    const actor = await owner()
    const person = await insertUser(kit, { email: 'person@example.test' })
    await admission.reject({ credential: 'trusted', actorId: actor.id, userId: person.id })
    const credentials: CurrentAccountInput[] = []
    const guard = {
      strategy: 'session' as const,
      name: 'web',
      establish: async (userId: UserId, revision: string | null) => {
        credentials.push({ userId, revision })
      },
      terminate: async () => {},
    }
    const verifier = 'v'.repeat(43)
    const request = { email: person.email, clientKey: 'client' }
    await account.magicLink.request({
      ...request,
      clientChallenge: createHash('sha256').update(verifier).digest('base64url'),
    })
    const link = recorder.calls.find((call) => call.method === 'magicLinkProvision')
    await account.magicLink.complete({ token: tokenFrom(link?.args[1]), verifier }, guard)
    const expectRejected = async (input: CurrentAccountInput) => {
      const error = await admission.require(input).catch((caught) => caught)
      assert.instanceOf(error, E_ADMISSION_REQUIRED)
      assert.equal(error.status, 403)
      assert.equal(error.code, 'E_ADMISSION_REQUIRED')
      assert.equal(error.decision.requirements.approval.status, 'rejected')
    }
    assert.lengthOf(credentials, 1)
    await expectRejected(credentials[0])

    await account.passwordReset.request(request)
    const reset = recorder.calls.find((call) => call.method === 'passwordResetProvision')
    const password = 'new-password123'
    await account.passwordReset.reset({ token: tokenFrom(reset?.args[1]), password })
    const stale = await admission.require(credentials[0]).catch((caught) => caught)
    assert.equal(stale.code, 'E_ACCOUNT_KIT_INVALID_SESSION')
    assert.equal(stale.status, 401)
    await account.authentication.login({ ...request, password }, guard)
    assert.lengthOf(credentials, 2)
    await expectRejected(credentials[1])
    assert.equal(await status(person), 'rejected')
  })

  test('a rejection survives login, verification, magic link, social login and email change', async ({
    assert,
  }) => {
    const recorder = makeNotify()
    const adapters = { google: provider('subject-9', 'social@example.test', true) }
    const { admission, account } = await makeAdmission(kit, approvalOnly, {
      enabled: [
        'passwordReset',
        'emailVerification',
        'emailPasswordManagement',
        'magicLinkLogin',
        'socialAuthentication',
      ],
      authentication: { strategy: 'session', guard: 'web' },
      socialAuthentication: { providers: adapters },
      notify: recorder.notify,
      minRequestMs: 0,
    })
    const guard = {
      strategy: 'session' as const,
      name: 'web',
      establish: async (_id: unknown, revision: string | null) => revision,
      terminate: async () => {},
    }
    const lastToken = () =>
      tokenFrom(
        recorder.calls
          .at(-1)!
          .args.find((arg) => typeof arg === 'string' && arg.startsWith('https://'))
      )
    const actor = await owner()
    const person = await insertUser(kit, {
      email: 'person@example.test',
      password: 'oldPassword123',
      verified: false,
    })
    await admission.reject({ credential: 'trusted', actorId: actor.id, userId: person.id })

    await account.emailVerification.send({ userId: person.id })
    await account.emailVerification.complete({ token: lastToken(), password: 'oldPassword123' })
    await account.authentication.login(
      { email: person.email, password: 'oldPassword123', clientKey: 'client' },
      guard
    )
    const verifier = 'v'.repeat(43)
    await account.magicLink.request({
      email: person.email,
      clientKey: 'client',
      clientChallenge: createHash('sha256').update(verifier).digest('base64url'),
    })
    await account.magicLink.complete({ token: lastToken(), verifier }, guard)
    const changed = await issueEmailChange(account, person, recorder, 'person2@example.test')
    await account.emailPasswordManagement.completeEmailChange({ token: changed })
    assert.equal(await status(person), 'rejected')

    const start = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    const created = await account.socialAuthentication.callback({
      state: start.state,
      callback: {},
    })
    if (created.status !== 'new' || !('userId' in created)) throw new Error('Expected new account')
    const social = created.userId
    await admission.reject({ credential: 'trusted', actorId: actor.id, userId: social })
    const again = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    const linked = await account.socialAuthentication.callback({ state: again.state, callback: {} })
    assert.equal(linked.status, 'linked')
    assert.equal(
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      (await kit.db.from('account_admissions').where('user_id', social).first()).approval_status,
      'rejected'
    )
    assert.isFalse(await admission.isAdmitted(person.id))
  })

  test('forwards optional scope to authorize.decide and rejects invalid scopes before touching the database', async ({
    assert,
  }) => {
    const actor = await owner()
    const person = await insertUser(kit, { email: 'scoped-subject@example.test' })
    const seen: Array<{ userId: UserId; scope: string | null | undefined; hasTrx: boolean }> = []
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          list: async () => true,
          decide: async (_actor, userId, context) => {
            seen.push({ userId, scope: context?.scope, hasTrx: Boolean(context?.trx) })
            return context?.scope !== 'denied'
          },
        },
      },
    })

    for (const transition of transitions)
      for (const badScope of ['', 'x'.repeat(256), 42 as unknown as string]) {
        const failure = await admission[transition]({
          credential: 'trusted',
          actorId: actor.id,
          userId: person.id,
          scope: badScope,
        }).catch((error: unknown) => error)
        assert.instanceOf(failure, E_ADMISSION_INVALID_INPUT)
        assert.include(failure as InstanceType<typeof E_ADMISSION_INVALID_INPUT>, {
          code: 'E_ADMISSION_INVALID_INPUT',
          status: 422,
        })
      }
    assert.isEmpty(seen)

    await assert.rejects(
      () =>
        admission.approve({
          credential: 'trusted',
          actorId: actor.id,
          userId: person.id,
          scope: 'denied',
        }),
      E_ADMISSION_FORBIDDEN
    )
    await admission.reject({
      credential: 'trusted',
      actorId: actor.id,
      userId: person.id,
      scope: 'team-a',
    })
    await admission.approve({
      credential: 'trusted',
      actorId: actor.id,
      userId: person.id,
      scope: null,
    })
    await admission.revoke({
      credential: 'trusted',
      actorId: actor.id,
      userId: person.id,
    })

    assert.deepEqual(seen, [
      { userId: person.id, scope: 'denied', hasTrx: true },
      { userId: person.id, scope: 'team-a', hasTrx: true },
      { userId: person.id, scope: null, hasTrx: true },
      { userId: person.id, scope: undefined, hasTrx: true },
    ])
    assert.equal(await status(person), 'revoked')
  })
})
