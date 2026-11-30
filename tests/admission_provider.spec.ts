import { RuntimeException } from '@adonisjs/core/exceptions'
import { AccountKit, defineConfig as defineKitConfig } from '@kevinjohn/adonisjs-account-kit'
import { test } from '@japa/runner'
import { defineConfig } from '../src/config.ts'
import { AccountAdmission } from '../src/service.ts'
import { fakeAdmission } from '../src/testing/main.ts'
import { allowDecisions } from './helpers/admission.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { bootTestApp } from './helpers/app.ts'
import { insertUser, makeConfig, makeUsersAdapter } from './helpers/fakes.ts'

test.group('admission provider', (group) => {
  const kit = useAdmissionApp(group, { admissionProvider: true })

  test('binds one admission service after boot and resolves application-owned rules lazily', async ({
    assert,
  }) => {
    let constructed = 0
    const decisions: number[] = []
    class Rules {
      async decide() {
        decisions.push(1)
        return true
      }

      async list() {
        decisions.push(2)
        return true
      }
    }
    kit.app.config.set(
      'account_kit',
      defineKitConfig(makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) }))
    )
    kit.app.container.bindValue(Rules, new Rules())
    kit.app.config.set(
      'admission',
      defineConfig(async (app) => {
        assert.strictEqual(app, kit.app)
        constructed++
        const rules = await app.container.make(Rules)
        return {
          approval: {
            required: true,
            authorize: {
              decide: () => rules.decide(),
              list: () => rules.list(),
            },
          },
        }
      })
    )
    assert.equal(constructed, 0)
    const first = await kit.app.container.make(AccountAdmission)
    assert.instanceOf(first, AccountAdmission)
    assert.strictEqual(await kit.app.container.make(AccountAdmission), first)
    assert.strictEqual(await kit.app.container.make('admission'), first)
    const singleton = await import('../services/main.ts')
    assert.strictEqual(singleton.default, first)
    assert.strictEqual(first.kit, await kit.app.container.make(AccountKit))
    assert.equal(constructed, 1)
    const actor = await insertUser(kit, { email: 'approver@example.test' })
    const user = await insertUser(kit)
    await first.operator.approve({ email: actor.email })
    await first.approve({ actorId: actor.id, userId: user.id })
    await first.list({ actorId: actor.id })
    assert.deepEqual(decisions, [1, 2])

    assert.isTrue(await singleton.default.isAdmitted(user.id))
    {
      using fake = await fakeAdmission(kit.app, { isAdmitted: async () => false })
      assert.isFunction(fake.restore)
      assert.isFalse(await singleton.default.isAdmitted(user.id))
      assert.isFalse(await first.isAdmitted(user.id))
      assert.isNotNull(await singleton.default.record(user.id))
    }
    assert.isTrue(await singleton.default.isAdmitted(user.id))
  })

  test('refuses a missing or unwrapped config', async ({ assert }) => {
    for (const config of [undefined, { approval: { required: true, authorize: allowDecisions } }]) {
      const fixture = await bootTestApp({ admissionProvider: true })
      try {
        if (config) fixture.app.config.set('admission', config)
        await assert.rejects(
          () => fixture.app.container.make(AccountAdmission),
          RuntimeException,
          /config\/admission\.ts/
        )
      } finally {
        await fixture.close()
      }
    }
  })
})
