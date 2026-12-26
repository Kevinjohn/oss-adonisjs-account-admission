import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import {
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from '@kevinjohn/adonisjs-account-kit/errors'
import { createManagedGuard } from '@kevinjohn/adonisjs-account-kit/http'
import { defineConfig } from '../src/config.ts'
import {
  E_ADMISSION_INVALID_SESSION,
  E_ADMISSION_REQUIRED,
  E_ADMISSION_UNVERIFIED_EMAIL,
} from '../src/errors.ts'
import AdmissionMiddleware, { createAdmissionMiddleware } from '../src/middleware.ts'
import { AccountAdmission } from '../src/service.ts'
import { createBarrier } from './helpers/lock_coordination.ts'
import { locksRows } from './helpers/dialect.ts'
import type {
  AuthenticationConfig,
  CurrentAccountInput,
  Trx,
  UserId,
} from '@kevinjohn/adonisjs-account-kit/types'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser, makeUsersAdapter, unwrapId } from './helpers/fakes.ts'
import type { TestApp } from './helpers/app.ts'
import { accessTokenDefaults } from './helpers/access_tokens.ts'

const approvalOnly = { approval: { required: true as const, authorize: allowDecisions } }

/** A signed-in credential for each strategy, and the input the guard would report for it. */
const strategies = {
  session: {
    authentication: { strategy: 'session', guard: 'web' } as AuthenticationConfig,
    signIn: async (_kit: TestApp, userId: UserId): Promise<CurrentAccountInput> => ({
      userId,
      revision: null,
    }),
  },
  access_tokens: {
    authentication: { strategy: 'access_tokens', guard: 'api' } as AuthenticationConfig,
    signIn: async (kit: TestApp, userId: UserId): Promise<CurrentAccountInput> => {
      const [tokenId] = await kit.db
        .table('auth_access_tokens')
        .insert({ tokenable_id: userId, ...accessTokenDefaults, hash: `token-${userId}` })
        .returning('id')
      return { userId, tokenId: unwrapId(tokenId) }
    },
  },
}

test.group('admission gate', (group) => {
  const kit = useAdmissionApp(group, { admission: { config: defineConfig(approvalOnly) } })

  const contextFor = (admission: AccountAdmission) => {
    kit.app.container.bindValue(AccountAdmission, admission)
    return { containerResolver: kit.app.container.createResolver() } as HttpContext
  }

  for (const [strategy, { authentication, signIn }] of Object.entries(strategies)) {
    test(`admits an approved account and refuses a pending one (${strategy})`, async ({
      assert,
    }) => {
      const { admission } = await makeAdmission(kit, approvalOnly, { authentication })
      const person = await insertUser(kit)
      const input = await signIn(kit, person.id)

      const pending = await admission.current(input)
      assert.equal(pending.account.id, person.id)
      assert.isFalse(pending.decision.admitted)
      const error = await admission.require(input).catch((caught) => caught)
      assert.instanceOf(error, E_ADMISSION_REQUIRED)
      assert.deepEqual(error.decision, pending.decision)

      await writeAdmissionRow(kit, person.id, { approval: 'approved' })
      const admitted = await admission.require(input)
      assert.isTrue(admitted.decision.admitted)
    })

    test(`checks the credential before admission (${strategy})`, async ({ assert }) => {
      const { admission, account } = await makeAdmission(kit, approvalOnly, { authentication })
      const person = await insertUser(kit)
      await writeAdmissionRow(kit, person.id, { approval: 'approved' })
      const input = await signIn(kit, person.id)
      await account.emailPasswordManagement.changePassword({
        actorId: person.id,
        currentPassword: 'password123',
        newPassword: 'new-password456',
      })
      // A pending account fails the credential check first, not the admission check.
      await writeAdmissionRow(kit, person.id, {})
      await assert.rejects(() => admission.require(input), E_ACCOUNT_KIT_INVALID_SESSION)
      const refused = await admission.current(input).catch((caught) => caught)
      assert.instanceOf(refused, E_ACCOUNT_KIT_INVALID_SESSION)
      // Kit's own refusal reaches the caller unchanged.
      assert.notInstanceOf(refused, E_ADMISSION_INVALID_SESSION)
    })
  }

  test(
    'a fixed-seed admission lifecycle gates an existing credential after each transition (seed {$self})'
  )
    .with([0x5eed_2026, 0x1bad_b002, 0xdec0_de01])
    .run(async ({ assert }, seed) => {
      const observed = new Set<string>()

      let state = seed
      const { admission } = await makeAdmission(kit, approvalOnly, {
        authentication: strategies.session.authentication,
      })
      const actor = await insertUser(kit, { email: `approver-${seed}@example.test` })
      await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
      const subjects = await Promise.all(
        ['first', 'second', 'third'].map(async (name) => {
          const person = await insertUser(kit, { email: `${name}-${seed}@example.test` })
          return {
            subject: { credential: 'trusted' as const, actorId: actor.id, userId: person.id },
            input: await strategies.session.signIn(kit, person.id),
            status: 'pending' as 'pending' | 'rejected' | 'approved' | 'revoked',
          }
        })
      )
      for (let step = 0; step < 15; step++) {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
        const target = subjects[(state >>> 16) % subjects.length]
        if (target.status === 'approved') {
          await admission.revoke(target.subject)
          target.status = 'revoked'
        } else if (target.status === 'pending' && (state & 1) === 1) {
          await admission.reject(target.subject)
          target.status = 'rejected'
        } else {
          await admission.approve(target.subject)
          target.status = 'approved'
        }
        for (const { input, status } of subjects) {
          const message = `seed ${seed}, step ${step}, user ${input.userId}`
          const current = await admission.current(input)
          observed.add(status)
          assert.equal(current.decision.requirements.approval?.status, status, message)
          if (status === 'approved') {
            const admitted = await admission.require(input)
            assert.equal(admitted.account.id, input.userId, message)
            assert.isTrue(admitted.decision.admitted, message)
          } else {
            const error = await admission.require(input).catch((caught) => caught)
            assert.instanceOf(error, E_ADMISSION_REQUIRED, message)
            assert.equal(error.code, 'E_ADMISSION_REQUIRED', message)
            assert.equal(error.status, 403, message)
            assert.deepEqual(error.decision, current.decision, message)
          }
        }
      }
      assert.sameMembers([...observed], ['pending', 'rejected', 'approved', 'revoked'])
    })

  test('refuses a credential whose account is gone with an Admission session error', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, {
      authentication: strategies.session.authentication,
    })
    const person = await insertUser(kit)
    await writeAdmissionRow(kit, person.id, { approval: 'approved' })
    // Kit validates the credential; Admission's own account read then finds nothing.
    admission.kit.users.findById = async () => null
    for (const call of [
      () => admission.current({ userId: person.id, revision: null }),
      () => admission.require({ userId: person.id, revision: null }),
    ]) {
      const error = await call().catch((caught) => caught)
      assert.instanceOf(error, E_ADMISSION_INVALID_SESSION)
      assert.instanceOf(error, E_ACCOUNT_KIT_INVALID_SESSION)
      assert.equal(error.code, 'E_ACCOUNT_KIT_INVALID_SESSION')
      assert.equal(error.status, 401)
    }
  })

  test('refuses an unconfirmed account first unless active is false', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, {
      authentication: strategies.session.authentication,
    })
    const person = await insertUser(kit, { verified: false })
    const input = { userId: person.id, revision: null }
    const unverified = await admission.require(input).catch((caught) => caught)
    assert.instanceOf(unverified, E_ADMISSION_UNVERIFIED_EMAIL)
    assert.instanceOf(unverified, E_ACCOUNT_KIT_UNVERIFIED_EMAIL)
    assert.equal(unverified.code, 'E_ACCOUNT_KIT_UNVERIFIED_EMAIL')
    assert.equal(unverified.status, 403)
    await assert.rejects(() => admission.require(input, { active: false }), E_ADMISSION_REQUIRED)
    await writeAdmissionRow(kit, person.id, { approval: 'approved' })
    await assert.rejects(() => admission.require(input), E_ACCOUNT_KIT_UNVERIFIED_EMAIL)
    const passed = await admission.require(input, { active: false })
    assert.isFalse(passed.account.active)
  })

  test('reads the account and its admission in one transaction', async ({ assert }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    const seen: Array<Trx | undefined> = []
    const admissionReads: Trx[] = []
    const restore: Array<() => void> = []
    const { admission } = await makeAdmission(kit, approvalOnly, {
      authentication: strategies.session.authentication,
      users: {
        ...users,
        findById: (id, trx) => {
          if (trx && !seen.includes(trx)) {
            const from = trx.from
            trx.from = function (...args: Parameters<typeof trx.from>) {
              if (args[0] === 'account_admissions') admissionReads.push(this)
              return from.apply(this, args)
            }
            restore.push(() => {
              trx.from = from
            })
          }
          seen.push(trx)
          return users.findById(id, trx)
        },
      },
    })
    try {
      const person = await insertUser(kit)
      await writeAdmissionRow(kit, person.id, { approval: 'approved' })
      await admission.require({ userId: person.id, revision: null })
      assert.isAtLeast(seen.length, 2)
      assert.isDefined(seen[0])
      assert.isTrue(seen.every((trx) => trx === seen[0]))
      assert.lengthOf(admissionReads, 1)
      assert.strictEqual(admissionReads[0], seen[0])
    } finally {
      for (const reset of restore.reverse()) reset()
    }
  })

  test('maps a refusal to 403 with the code, and keeps the decision on the error', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, {
      authentication: strategies.session.authentication,
    })
    const person = await insertUser(kit)
    await writeAdmissionRow(kit, person.id, { approval: 'revoked' })
    const error = await admission
      .require({ userId: person.id, revision: null })
      .catch((caught) => caught)
    assert.deepEqual(error.decision, {
      admitted: false,
      requirements: { approval: { met: false, status: 'revoked', requested: false } },
    })
    assert.equal(error.status, 403)
    assert.equal(error.code, 'E_ADMISSION_REQUIRED')
  })

  for (const [strategy, { authentication, signIn }] of Object.entries(strategies)) {
    test(`revocation after credential capture prevents a protected write (${strategy})`, async ({
      assert,
    }) => {
      const { admission } = await makeAdmission(kit, approvalOnly, { authentication })
      const actor = await insertUser(kit, { email: 'approver@example.test' })
      const person = await insertUser(kit)
      await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
      const subject = { credential: 'trusted' as const, actorId: actor.id, userId: person.id }
      await admission.approve(subject)
      const input = await signIn(kit, person.id)
      await admission.require(input)
      const captured = createBarrier('credential captured')
      const revoked = createBarrier('revocation committed')
      const handler = createAdmissionMiddleware({
        guard: {
          strategy: authentication.strategy,
          name: authentication.guard,
          current: async () => {
            captured.signal()
            await revoked.promise
            return input
          },
        },
      })
      const user = () => kit.db.from('users').where('id', person.id)
      const before = await user().first()
      const request = handler.handle(contextFor(admission), async () => {
        await user().update({ email: 'changed@example.test' })
      })
      captured.observe(request)
      const revoke = async () => {
        await captured.promise
        try {
          await admission.revoke(subject)
        } finally {
          revoked.signal()
        }
      }
      const [error] = await Promise.all([request.catch((caught) => caught), revoke()])
      if (!(error instanceof E_ADMISSION_REQUIRED))
        throw new Error('Expected an admission refusal', { cause: error })
      assert.equal(error.code, 'E_ADMISSION_REQUIRED')
      assert.equal(error.status, 403)
      assert.equal(error.decision.requirements.approval?.status, 'revoked')
      assert.deepEqual(await user().first(), before)
    })

    test(`middleware checks the guard and admission before next (${strategy})`, async ({
      assert,
    }) => {
      const { admission } = await makeAdmission(kit, approvalOnly, { authentication })
      const person = await insertUser(kit)
      const input = await signIn(kit, person.id)
      const guard = {
        strategy: authentication.strategy,
        name: authentication.guard,
        current: async () => input,
      }
      let reached = 0
      const ctx = contextFor(admission)
      const handler = createAdmissionMiddleware({ guard })
      await assert.rejects(() => handler.handle(ctx, async () => reached++), E_ADMISSION_REQUIRED)
      await writeAdmissionRow(kit, person.id, { approval: 'approved' })
      await handler.handle(ctx, async () => reached++)
      assert.equal(reached, 1)

      const wrongGuard = createAdmissionMiddleware({
        guard: {
          ...guard,
          name: 'other',
          current: async () => {
            throw new Error('A mismatched guard was used')
          },
        },
      })
      await assert.rejects(
        () => wrongGuard.handle(ctx, async () => reached++),
        RuntimeException,
        new RegExp(`expected ${authentication.guard} ${authentication.strategy} guard`)
      )
      assert.equal(reached, 1)
    })
  }

  test('named middleware uses the configured guard and passes route options through', async ({
    assert,
  }) => {
    const person = await insertUser(kit, { verified: false })
    const guard = {
      name: 'web',
      strategy: 'session' as const,
      current: async () => ({ userId: person.id, revision: null }),
    }
    const { admission } = await makeAdmission(
      kit,
      { ...approvalOnly, guard: () => guard },
      {
        authentication: strategies.session.authentication,
      }
    )
    contextFor(admission)
    const server = await kit.app.container.make('server')
    const router = await kit.app.container.make('router')
    const middleware = router.named({ admission: () => import('../src/middleware.ts') })
    router.get('/dashboard', () => 'dashboard').use(middleware.admission())
    router.get('/onboarding', () => 'onboarding').use(middleware.admission({ active: false }))
    router
      .get('/guard-override', () => 'override')
      .use(middleware.admission({ active: false, guard: { ...guard, name: 'wrong' } }))
    await server.boot()
    const listener = createServer(server.handle.bind(server))
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
    try {
      const pending = await fetch(`${origin}/onboarding`)
      await pending.body?.cancel()
      assert.equal(pending.status, 403)
      await writeAdmissionRow(kit, person.id, { approval: 'approved' })
      const inactive = await fetch(`${origin}/dashboard`)
      await inactive.body?.cancel()
      assert.equal(inactive.status, 403)
      const admitted = await fetch(`${origin}/onboarding`)
      assert.equal(admitted.status, 200)
      assert.equal(await admitted.text(), 'onboarding')
      const wrongGuard = await fetch(`${origin}/guard-override`)
      await wrongGuard.body?.cancel()
      assert.equal(wrongGuard.status, 500)
    } finally {
      await new Promise<void>((resolve, reject) =>
        listener.close((error) => (error ? reject(error) : resolve()))
      )
    }
  })

  test('the middleware rejects missing guards and honors programmatic defaults', async ({
    assert,
  }) => {
    const person = await insertUser(kit, { verified: false })
    const { admission } = await makeAdmission(kit, approvalOnly, {
      authentication: strategies.session.authentication,
    })
    const ctx = contextFor(admission)
    const guard = {
      name: 'web',
      strategy: 'session' as const,
      current: async () => ({ userId: person.id, revision: null }),
    }
    await assert.rejects(
      () => new AdmissionMiddleware().handle(ctx, async () => 'reached'),
      RuntimeException
    )
    await writeAdmissionRow(kit, person.id, { approval: 'approved' })
    const instance = createAdmissionMiddleware({ active: false, guard })
    assert.equal(await instance.handle(ctx, async () => 'reached'), 'reached')
    await assert.rejects(
      () => instance.handle(ctx, async () => 'reached', { active: true }),
      E_ACCOUNT_KIT_UNVERIFIED_EMAIL
    )
  })

  test('the Kit guard leaves ctx.auth.user available to the protected handler', async ({
    assert,
  }) => {
    const person = await insertUser(kit)
    const { tokenId } = await strategies.access_tokens.signIn(kit, person.id)
    const { admission } = await makeAdmission(kit, approvalOnly, {
      authentication: strategies.access_tokens.authentication,
    })
    await writeAdmissionRow(kit, person.id, { approval: 'approved' })
    const user = { id: person.id, currentAccessToken: { identifier: tokenId! } }
    const auth = {
      user: undefined as typeof user | undefined,
      async authenticateUsing(guards: string[]) {
        assert.deepEqual(guards, ['api'])
        this.user = user
        return user
      },
      use() {
        return { authenticate: async () => user }
      },
    }
    const guard = createManagedGuard({
      name: 'api',
      strategy: 'access_tokens',
      loadUser: async () => ({}) as never,
    })
    const ctx = Object.assign(contextFor(admission), { auth })
    await createAdmissionMiddleware({ guard }).handle(ctx, async () =>
      assert.strictEqual(auth.user, user)
    )
  })

  if (locksRows) {
    for (const operation of ['current', 'request'] as const) {
      test(`${operation} fails closed when the access token is deleted before the sign-in lock`, async ({
        assert,
      }) => {
        const canAccess = createBarrier('credential lookup')
        const deleted = Promise.withResolvers<void>()
        const { admission } = await makeAdmission(kit, approvalOnly, {
          authentication: {
            strategy: 'access_tokens',
            guard: 'api',
            canAccess: async () => {
              canAccess.signal()
              await deleted.promise
              return true
            },
          },
        })
        const person = await insertUser(kit)
        const input = await strategies.access_tokens.signIn(kit, person.id)
        const pending = admission[operation](input)
        canAccess.observe(pending)
        try {
          await canAccess.promise
          await kit.db.from('auth_access_tokens').where('id', input.tokenId!).delete()
        } finally {
          deleted.resolve()
          await assert.rejects(() => pending, E_ACCOUNT_KIT_INVALID_SESSION)
        }
        assert.lengthOf(await kit.db.from('account_admissions'), 0)
      })
    }
  }
})
