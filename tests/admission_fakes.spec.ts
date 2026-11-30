import { RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import { defineConfig as defineKitConfig } from '@kevinjohn/adonisjs-account-kit'
import { test } from '@japa/runner'
import { defineConfig } from '../src/config.ts'
import { E_ADMISSION_REQUIRED } from '../src/errors.ts'
import AdmissionMiddleware from '../src/middleware.ts'
import { AccountAdmission } from '../src/service.ts'
import { fakeAdmission } from '../src/testing/main.ts'
import type { AdmissionDecision, AdmissionGuard } from '../src/types.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { bootTestApp } from './helpers/app.ts'
import { insertUser, makeConfig, makeUsersAdapter } from './helpers/fakes.ts'

function configureDomainApp(
  fixture: Awaited<ReturnType<typeof bootTestApp>>,
  guard?: AdmissionGuard
) {
  fixture.app.config.set(
    'account_kit',
    defineKitConfig(
      makeConfig({
        users: makeUsersAdapter(fixture.db, fixture.hash),
        authentication: { strategy: 'session', guard: 'web' },
      })
    )
  )
  fixture.app.config.set(
    'admission',
    defineConfig({
      domains: { allowed: ['example.test'] },
      ...(guard ? { guard: () => guard } : {}),
    })
  )
}

test.group('admission test fakes', (group) => {
  const kit = useAdmissionApp(group, { admissionProvider: true })

  test('applies scoped overrides across container bindings and middleware while delegating other members', async ({
    assert,
  }) => {
    const person = await insertUser(kit, { email: 'sam@example.test' })
    const guard: AdmissionGuard = {
      name: 'web',
      strategy: 'session',
      current: async () => ({ userId: person.id, revision: null }),
    }
    configureDomainApp(kit, guard)

    const containerService = await kit.app.container.make('admission')
    const byClass = await kit.app.container.make(AccountAdmission)
    assert.strictEqual(byClass, containerService)
    assert.isTrue(await containerService.isAdmitted(person.id))

    const middleware = new AdmissionMiddleware()
    const context = { containerResolver: kit.app.container.createResolver() } as HttpContext
    assert.equal(await middleware.handle(context, async () => 'allowed'), 'allowed')

    const deniedDecision: AdmissionDecision = {
      admitted: false,
      requirements: { domain: { met: false, reason: 'not_allowed' } },
    }

    {
      using fake = await fakeAdmission(kit.app, {
        isAdmitted: async () => false,
        require: async () => {
          throw new E_ADMISSION_REQUIRED(deniedDecision)
        },
      })
      assert.isFunction(fake.restore)

      assert.isFalse(await containerService.isAdmitted(person.id))
      assert.isFalse(await byClass.isAdmitted(person.id))

      // Unoverridden methods and getters continue to work through private #deps on the real service.
      assert.isTrue(containerService.eligibleDomain('sam@example.test'))
      assert.isFalse(containerService.eligibleDomain('sam@other.test'))
      assert.strictEqual(containerService.guard, guard)
      assert.isNull(await containerService.record(person.id))

      await assert.rejects(
        () => middleware.handle(context, async () => 'allowed'),
        E_ADMISSION_REQUIRED
      )
    }

    // Restored automatically when the `using` scope exits.
    assert.isTrue(await containerService.isAdmitted(person.id))
    assert.isTrue(await byClass.isAdmitted(person.id))
    assert.equal(await middleware.handle(context, async () => 'allowed'), 'allowed')
  })

  test('restores when a scoped block throws and supports idempotent early restore', async ({
    assert,
  }) => {
    const person = await insertUser(kit, { email: 'sam@example.test' })
    configureDomainApp(kit)
    const admission = await kit.app.container.make('admission')

    await assert.rejects(async () => {
      using fake = await fakeAdmission(kit.app, { isAdmitted: async () => false })
      assert.isFunction(fake.restore)
      assert.isFalse(await admission.isAdmitted(person.id))
      throw new RuntimeException('boom')
    }, /boom/)

    assert.isTrue(await admission.isAdmitted(person.id))

    let secondFakeActive = false
    {
      using first = await fakeAdmission(kit.app, { isAdmitted: async () => false })
      assert.isFalse(await admission.isAdmitted(person.id))
      first.restore()
      assert.isTrue(await admission.isAdmitted(person.id))

      // Re-installing after early restore works, and disposing `first` again must not clear `second`.
      using second = await fakeAdmission(kit.app, {
        isAdmitted: async () => {
          secondFakeActive = true
          return false
        },
      })
      assert.isFunction(second.restore)
      first.restore()
      assert.isFalse(await admission.isAdmitted(person.id))
      assert.isTrue(secondFakeActive)
    }

    assert.isTrue(await admission.isAdmitted(person.id))
  })

  test('rejects nested fakes on the same application and snapshots the overrides object', async ({
    assert,
  }) => {
    const person = await insertUser(kit, { email: 'sam@example.test' })
    configureDomainApp(kit)
    const admission = await kit.app.container.make('admission')

    const overrides: { isAdmitted?: () => Promise<boolean> } = {
      isAdmitted: async () => false,
    }

    using fake = await fakeAdmission(kit.app, overrides)
    assert.isFunction(fake.restore)
    overrides.isAdmitted = async () => true
    assert.isFalse(await admission.isAdmitted(person.id))

    await assert.rejects(
      () => fakeAdmission(kit.app, { isAdmitted: async () => true }),
      RuntimeException,
      /already has an active test fake/
    )
  })

  test('rejects when the admission provider is not registered', async ({ assert }) => {
    const fixture = await bootTestApp({ admissionProvider: false })
    try {
      await assert.rejects(
        () => fakeAdmission(fixture.app, { isAdmitted: async () => false }),
        RuntimeException,
        /Register the Account Admission provider/
      )
    } finally {
      await fixture.close()
    }
  })

  test('isolates active fakes across separate applications', async ({ assert }) => {
    const appA = await bootTestApp({ admissionProvider: true })
    const appB = await bootTestApp({ admissionProvider: true })
    try {
      configureDomainApp(appA)
      configureDomainApp(appB)

      const admissionA = await appA.app.container.make(AccountAdmission)
      const admissionB = await appB.app.container.make(AccountAdmission)

      assert.isTrue(admissionA.eligibleDomain('sam@example.test'))
      assert.isTrue(admissionB.eligibleDomain('sam@example.test'))

      using fakeA = await fakeAdmission(appA.app, {
        eligibleDomain: () => false,
      })
      assert.isFunction(fakeA.restore)

      assert.isFalse(admissionA.eligibleDomain('sam@example.test'))
      assert.isTrue(admissionB.eligibleDomain('sam@example.test'))
    } finally {
      await appA.close()
      await appB.close()
    }
  })
})
