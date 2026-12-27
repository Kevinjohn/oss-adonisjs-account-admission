import { access, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { AccountKit, defineConfig as defineKitConfig } from '@kevinjohn/adonisjs-account-kit'
import type { Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import type * as Root from '@kevinjohn/adonisjs-account-admission'
import type { AdmissionCommandName } from '@kevinjohn/adonisjs-account-admission/commands'
import type * as DefineCommands from '@kevinjohn/adonisjs-account-admission/define_commands'
import type * as Errors from '@kevinjohn/adonisjs-account-admission/errors'
import type * as Testing from '@kevinjohn/adonisjs-account-admission/testing'
import type * as Types from '@kevinjohn/adonisjs-account-admission/types'
import { bootTestApp } from './helpers/app.ts'
import { makeConfig, makeUsersAdapter } from './helpers/fakes.ts'

if (process.env.TEST_BUILT_EXPORTS === '1')
  test('build excludes tests and tooling directories', async ({ assert }) => {
    const entries = await readdir(new URL('../build/', import.meta.url))
    for (const directory of ['tests', 'bin']) assert.notInclude(entries, directory)
  })

if (process.env.TEST_BUILT_EXPORTS === '1')
  test('loads the built ESM entry points and shares the provider service with the container', async ({
    assert,
    expectTypeOf,
  }) => {
    const root = await import('@kevinjohn/adonisjs-account-admission')
    const types = await import('@kevinjohn/adonisjs-account-admission/types')
    const errors = await import('@kevinjohn/adonisjs-account-admission/errors')
    const kitErrors = await import('@kevinjohn/adonisjs-account-kit/errors')
    const provider = await import('@kevinjohn/adonisjs-account-admission/admission_provider')
    const middleware = await import('@kevinjohn/adonisjs-account-admission/middleware/admission')
    const testing = await import('@kevinjohn/adonisjs-account-admission/testing')
    const commands = await import('@kevinjohn/adonisjs-account-admission/commands')
    assert.isFunction(root.configure)
    assert.isFunction(root.defineConfig)
    assert.isFunction(root.createAdmissionMiddleware)
    assert.isFunction(root.withInvitationEvidence)
    assert.isFunction(root.withAdmissionCleanup)
    assert.isFunction(testing.fakeAdmission)
    assert.deepEqual(Object.keys(types), [])
    assert.instanceOf(root.createAdmissionMiddleware(), middleware.default)
    for (const ErrorClass of [
      errors.E_ADMISSION_REQUIRED,
      errors.E_ADMISSION_CONFLICT,
      errors.E_ADMISSION_INVALID_TRANSITION,
      errors.E_ADMISSION_INVITATION_ALREADY_RECORDED,
      errors.E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED,
      errors.E_ADMISSION_FORBIDDEN,
      errors.E_ADMISSION_USER_NOT_FOUND,
      errors.E_ADMISSION_UNKNOWN_ACTOR,
      errors.E_ADMISSION_INVALID_LIST_QUERY,
      errors.E_ADMISSION_POST_COMMIT,
    ]) {
      assert.instanceOf(ErrorClass.prototype, errors.E_ADMISSION)
      assert.equal(root.errors[ErrorClass.code as keyof typeof root.errors], ErrorClass)
    }
    for (const ConflictClass of [
      errors.E_ADMISSION_INVALID_TRANSITION,
      errors.E_ADMISSION_INVITATION_ALREADY_RECORDED,
      errors.E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED,
    ]) {
      assert.instanceOf(ConflictClass.prototype, errors.E_ADMISSION_CONFLICT)
      assert.notEqual(ConflictClass.code, errors.E_ADMISSION_CONFLICT.code)
      assert.equal(ConflictClass.status, 409)
    }
    assert.equal(
      root.errors.E_ADMISSION_INVITATION_DISABLED,
      errors.E_ADMISSION_INVITATION_DISABLED
    )
    for (const [ErrorClass, KitClass] of [
      [errors.E_ADMISSION_INVALID_SESSION, kitErrors.E_ACCOUNT_KIT_INVALID_SESSION],
      [errors.E_ADMISSION_UNVERIFIED_EMAIL, kitErrors.E_ACCOUNT_KIT_UNVERIFIED_EMAIL],
    ] as const) {
      assert.instanceOf(ErrorClass.prototype, KitClass)
      assert.equal(ErrorClass.code, KitClass.code)
      assert.equal(ErrorClass.status, KitClass.status)
    }
    assert.equal(root.errors.E_ADMISSION_INVALID_SESSION, errors.E_ADMISSION_INVALID_SESSION)
    assert.equal(root.errors.E_ADMISSION_UNVERIFIED_EMAIL, errors.E_ADMISSION_UNVERIFIED_EMAIL)
    assert.propertyVal(
      new errors.E_ADMISSION_INVITATION_DISABLED(),
      'code',
      'E_ADMISSION_INVITATION_DISABLED'
    )
    expectTypeOf<
      ConstructorParameters<typeof errors.E_ADMISSION_INVITATION_DISABLED>
    >().toEqualTypeOf<[]>()
    assert.equal(root.errors.E_ADMISSION_APPROVAL_DISABLED, errors.E_ADMISSION_APPROVAL_DISABLED)
    assert.instanceOf(errors.E_ADMISSION_APPROVAL_DISABLED.prototype, InvalidArgumentsException)
    assert.propertyVal(
      new errors.E_ADMISSION_APPROVAL_DISABLED(),
      'code',
      'E_INVALID_ARGUMENTS_EXCEPTION'
    )
    expectTypeOf<Root.AdmissionConfig>().toEqualTypeOf<Types.AdmissionConfig>()
    expectTypeOf<Types.AdmissionPostCommitCause>().toEqualTypeOf<Errors.AdmissionPostCommitCause>()
    expectTypeOf<Root.AdmissionDecision>().toEqualTypeOf<Types.AdmissionDecision>()
    expectTypeOf<Root.AdmissionActorInput>().toEqualTypeOf<Types.AdmissionActorInput>()
    expectTypeOf<Root.AdmissionInvitationEvidenceOptions>().toEqualTypeOf<Types.AdmissionInvitationEvidenceOptions>()
    expectTypeOf<Types.AdmissionAuthorizeCallbacks['decide']>().parameter(1).toEqualTypeOf<UserId>()
    expectTypeOf<NonNullable<Types.AdmissionActorInput['current']>>()
      .parameter(0)
      .toEqualTypeOf<{ actorId: UserId; trx: Trx }>()
    expectTypeOf<{ actorId: UserId }>().not.toMatchTypeOf<Types.AdmissionActorInput>()
    expectTypeOf<{
      actorId: UserId
      credential: 'live'
    }>().not.toMatchTypeOf<Types.AdmissionActorInput>()
    expectTypeOf<{
      actorId: UserId
      credential: 'trusted'
      current: NonNullable<Types.AdmissionActorInput['current']>
    }>().not.toMatchTypeOf<Types.AdmissionActorInput>()
    type ApproveInput = Parameters<Root.AccountAdmission['approve']>[0]
    expectTypeOf<NonNullable<ApproveInput['onApprovedTransaction']>>()
      .parameter(0)
      .toEqualTypeOf<Types.AdmissionDecidedContext>()
    expectTypeOf<Types.AdmissionDecidedContext['trx']>().toEqualTypeOf<Trx>()
    // The callback receives frozen objects, so assigning to them must not compile.
    type Decided = Types.AdmissionDecidedContext
    const assignToFrozen = (context: Decided, subject: Decided['subject']) => {
      // @ts-expect-error The context is frozen.
      context.subject = subject
      // @ts-expect-error The record is frozen.
      context.record.email = ''
      // @ts-expect-error The approval in it is frozen too.
      context.record.approval!.status = 'rejected'
    }
    expectTypeOf(assignToFrozen).toBeFunction()
    expectTypeOf<Parameters<Root.AccountAdmission['reject']>[0]>().not.toHaveProperty(
      'onApprovedTransaction'
    )
    expectTypeOf<Types.AdmissionCommandName>().toEqualTypeOf<AdmissionCommandName>()
    expectTypeOf<DefineCommands.AdmissionCommandName>().toEqualTypeOf<AdmissionCommandName>()
    expectTypeOf<Parameters<typeof DefineCommands.defineCommands>[0]>().toEqualTypeOf<
      { exclude?: readonly AdmissionCommandName[] } | undefined
    >()
    expectTypeOf<Testing.AdmissionFake>().toEqualTypeOf<Types.AdmissionFake>()
    expectTypeOf<Testing.AdmissionOverrides>().toEqualTypeOf<Types.AdmissionOverrides>()
    expectTypeOf<Root.AccountAdmission['record']>().returns.toEqualTypeOf<
      Promise<Types.AdmissionRecord | null>
    >()
    await access(join(root.stubsRoot, 'config/admission.stub'))
    await access(join(root.stubsRoot, 'make/migration/create_account_admissions.stub'))

    const metadata = await commands.getMetaData()
    assert.sameMembers(
      metadata.map((entry) => entry.commandName),
      ['admission:approve', 'admission:bootstrap', 'admission:grant-invitation', 'admission:revoke']
    )
    for (const entry of metadata) {
      const command = await commands.getCommand(entry)
      assert.equal(command?.commandName, entry.commandName)
    }

    const app = await bootTestApp()
    try {
      app.app.config.set(
        'account_kit',
        defineKitConfig(makeConfig({ users: makeUsersAdapter(app.db, app.hash) }))
      )
      app.app.config.set('admission', root.defineConfig({ invitation: { required: true } }))
      new provider.default(app.app).register()
      const service = await app.app.container.make(root.AccountAdmission)
      const singleton = await import('@kevinjohn/adonisjs-account-admission/services/main')
      assert.instanceOf(service, root.AccountAdmission)
      assert.strictEqual(await app.app.container.make('admission'), service)
      assert.strictEqual(singleton.default, service)
      assert.strictEqual(service.kit, await app.app.container.make(AccountKit))

      assert.isTrue(service.eligibleDomain('sam@example.test'))
      {
        using fake = await testing.fakeAdmission(app.app, { eligibleDomain: () => false })
        assert.isFunction(fake.restore)
        assert.isFalse(service.eligibleDomain('sam@example.test'))
        assert.isFalse(singleton.default.eligibleDomain('sam@example.test'))
      }
      assert.isTrue(service.eligibleDomain('sam@example.test'))
    } finally {
      await app.close()
    }
  })
