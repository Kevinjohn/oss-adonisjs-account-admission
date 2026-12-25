import { configProvider } from '@adonisjs/core'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { test } from '@japa/runner'
import { defineConfig } from '../src/config.ts'
import type { AdmissionConfig, ResolvedAdmissionConfig } from '../src/types.ts'
import { allowDecisions } from './helpers/admission.ts'

const app = new IgnitorFactory().create(new URL('../', import.meta.url)).createApp('console')
const resolve = (input: unknown) =>
  configProvider.resolve<ResolvedAdmissionConfig>(app, defineConfig(input as AdmissionConfig))

const invitation = { required: true } as const

test.group('admission config', () => {
  test('requires a configuration object with at least one requirement', async ({ assert }) => {
    for (const config of [
      {},
      { onEvent: async () => {} },
      { invitation: { required: false } },
      null,
      [],
    ])
      await assert.rejects(() => resolve(config), InvalidArgumentsException)
  })

  test('rejects the legacy domain key even alongside valid requirements', async ({ assert }) => {
    const domain = { allowed: ['example.com'] }
    const approval = { required: true, authorize: allowDecisions }
    for (const config of [
      { domain },
      { domain, invitation },
      { domain, approval },
      { domain, domains: domain },
    ])
      await assert.rejects(() => resolve(config), /rename the legacy "domain".*"domains"/)
  })

  test('resolves each requirement independently and defaults to exact domain matches', async ({
    assert,
  }) => {
    assert.deepEqual(await resolve({ invitation }), {
      domain: null,
      invitation: { required: true },
      approval: null,
    })
    const allowed = ['example.com', 'mail.example.org']
    const resolved = await resolve({
      domains: { allowed, includeSubdomains: true },
      approval: { required: true, authorize: allowDecisions },
    })
    allowed.push('changed.example.org')
    assert.deepEqual(resolved!.domain, {
      allowed: ['example.com', 'mail.example.org'],
      includeSubdomains: true,
    })
    assert.isNull(resolved!.invitation)
    assert.deepEqual(resolved!.approval?.authorize, allowDecisions)
    assert.isTrue(Object.isFrozen(resolved!.approval?.authorize))
    const optionalInvitation = await resolve({
      invitation: { required: false },
      approval: { required: true, authorize: allowDecisions },
    })
    assert.deepEqual(optionalInvitation!.invitation, { required: false })
    const exact = await resolve({ domains: { allowed: ['example.com'] } })
    assert.isFalse(exact!.domain!.includeSubdomains)
  })

  test('accepts ASCII DNS labels at their length limit and rejects malformed domains', async ({
    assert,
  }) => {
    for (const entry of [
      'Example.com',
      'example',
      '.example.com',
      'example.com.',
      'user@example.com',
      '*.example.com',
      'exa mple.com',
      '-example.com',
      'example-.com',
      'example..com',
      'exämple.com',
      'a'.repeat(64) + '.com',
      Array.from({ length: 127 }, () => 'ab').join('.'),
      '',
      42,
    ])
      await assert.rejects(
        () => resolve({ domains: { allowed: [entry] } }),
        /domains\.allowed entry/
      )
    const allowed = ['a'.repeat(63) + '.co', 'x-1.example.com']
    assert.deepEqual((await resolve({ domains: { allowed } }))!.domain!.allowed, allowed)
    await assert.rejects(() => resolve({ domains: { allowed: [] } }), /non-empty array/)
    await assert.rejects(() => resolve({ domains: { allowed: 'example.com' } }), /non-empty array/)
    await assert.rejects(() => resolve({ domains: [] }), /domains must be an object/)
    await assert.rejects(
      () => resolve({ domains: { allowed, includeSubdomains: 'yes' } }),
      /includeSubdomains must be a boolean/
    )
  })

  test('requires an explicit required flag to enable invitation and approval', async ({
    assert,
  }) => {
    for (const invalid of [null, {}, { required: 'yes' }])
      await assert.rejects(() => resolve({ invitation: invalid }), /invitation must be/)
    for (const invalid of [null, {}, { required: false }])
      await assert.rejects(
        () => resolve({ approval: invalid }),
        /approval must have required: true/
      )
  })

  test('requires both approval callbacks and validates optional filterList', async ({ assert }) => {
    await assert.rejects(
      () => resolve({ approval: { required: true } }),
      /approval\.authorize must be an object/
    )
    for (const authorize of [{ list: allowDecisions.list }, { decide: allowDecisions.decide }])
      await assert.rejects(
        () => resolve({ approval: { required: true, authorize } }),
        /must both be functions/
      )
    await assert.rejects(
      () =>
        resolve({
          approval: {
            required: true,
            authorize: { ...allowDecisions, filterList: 'all' as never },
          },
        }),
      /approval\.authorize\.filterList must be a function/
    )
    const filterList = async (_actor: unknown, records: readonly unknown[]) => records
    const mutableAuthorize: Record<string, unknown> = {
      ...allowDecisions,
      filterList,
    }
    const resolved = await resolve({
      approval: {
        required: true,
        authorize: mutableAuthorize as never,
      },
    })
    assert.equal(resolved!.approval?.authorize.filterList, filterList)
    assert.isTrue(Object.isFrozen(resolved!.approval?.authorize))
    delete mutableAuthorize.filterList
    assert.equal(resolved!.approval?.authorize.filterList, filterList)
  })

  test('accepts an event hook only as a function', async ({ assert }) => {
    const onEvent = async () => {}
    assert.equal((await resolve({ invitation, onEvent }))!.onEvent, onEvent)
    await assert.rejects(
      () => resolve({ invitation, onEvent: 'log' }),
      /onEvent must be a function/
    )
  })

  test('resolves a guard factory with the application and validates its result', async ({
    assert,
  }) => {
    const guard = {
      name: 'web',
      strategy: 'session',
      current: async () => ({ userId: 1, revision: null }),
    }
    const config = await resolve({
      invitation,
      guard: (application: typeof app) => {
        assert.strictEqual(application, app)
        return guard
      },
    })
    assert.strictEqual(config!.guard, guard)
    await assert.rejects(() => resolve({ invitation, guard }), /guard must be a factory/)
    for (const invalid of [
      undefined,
      { ...guard, name: '' },
      { ...guard, name: 42 },
      { ...guard, strategy: 'unknown' },
      { ...guard, current: null },
    ]) {
      await assert.rejects(
        () => resolve({ invitation, guard: () => invalid }),
        /guard factory must return/
      )
    }
  })
})
