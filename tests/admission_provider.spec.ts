import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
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
  const decisions: number[] = []
  let constructed = 0
  let configuredApp: ApplicationService | undefined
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
  const kit = useAdmissionApp(group, {
    admission: {
      config: defineConfig(async (app) => {
        configuredApp = app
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
      }),
    },
  })

  test('validates application-owned rules at boot and binds one admission service', async ({
    assert,
  }) => {
    assert.strictEqual(configuredApp, kit.app)
    assert.equal(constructed, 1)
    kit.app.config.set(
      'account_kit',
      defineKitConfig(makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) }))
    )
    const first = await kit.app.container.make(AccountAdmission)
    assert.instanceOf(first, AccountAdmission)
    assert.strictEqual(await kit.app.container.make(AccountAdmission), first)
    assert.strictEqual(await kit.app.container.make('admission'), first)
    const singleton = await import('../services/main.ts')
    assert.strictEqual(singleton.default, first)
    assert.strictEqual(first.kit, await kit.app.container.make(AccountKit))
    assert.equal(constructed, 1)
    const actor = await insertUser(kit, { email: 'jessica.drew@example.test' })
    const user = await insertUser(kit, { email: 'gwen.stacy@example.test' })
    await first.operator.approve({ email: actor.email })
    await first.approve({ credential: 'trusted', actorId: actor.id, userId: user.id })
    await first.list({ credential: 'trusted', actorId: actor.id })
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

  test('refuses a missing or unwrapped config during boot', async ({ assert }) => {
    for (const config of [undefined, { approval: { required: true, authorize: allowDecisions } }]) {
      await assert.rejects(
        async () => {
          const fixture = await bootTestApp({ admission: { config } })
          await fixture.close()
        },
        RuntimeException,
        /config\/admission\.ts/
      )
    }
  })

  test('refuses invalid rules during boot even without resolving the admission service', async ({
    assert,
  }) => {
    await assert.rejects(
      async () => {
        const fixture = await bootTestApp({ admission: { config: defineConfig({}) } })
        await fixture.close()
      },
      InvalidArgumentsException,
      /needs at least one requirement/
    )
  })
})
