import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_INVALID_TOKEN,
} from '@kevinjohn/adonisjs-account-kit/errors'
import * as coreCommands from '../commands/main.ts'
import ApproveAdmission from '../commands/approve.ts'
import RevokeAdmission from '../commands/revoke.ts'
import GrantInvitationEvidence from '../commands/grant_invitation.ts'
import BootstrapAdmission from '../commands/bootstrap.ts'
import type { AdmissionConfig } from '../src/types.ts'
import {
  E_ADMISSION_APPROVAL_DISABLED,
  E_ADMISSION_INVALID_TRANSITION,
  E_ADMISSION_INVITATION_ALREADY_RECORDED,
  E_ADMISSION_INVITATION_DISABLED,
  E_ADMISSION_POST_COMMIT,
  E_ADMISSION_USER_NOT_FOUND,
} from '../src/errors.ts'
import { aceKernel } from './helpers/ace_kernel.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allRequirements, makeAdmission } from './helpers/admission.ts'
import { insertUser } from './helpers/fakes.ts'

test.group('admission runtime commands', (group) => {
  const kit = useAdmissionApp(group)

  async function kernelFor(config: AdmissionConfig = allRequirements) {
    const service = await makeAdmission(kit, config)
    kit.app.container.bindValue('admission', service.admission)
    const { kernel, logs } = aceKernel(kit, [
      ApproveAdmission,
      RevokeAdmission,
      GrantInvitationEvidence,
    ])
    const stdout = () => logs().filter((entry) => entry.stream === 'stdout')
    const stderr = () => logs().filter((entry) => entry.stream === 'stderr')
    return { kernel, stdout, stderr }
  }

  test('approve, grant-invitation and revoke write one JSON line each', async ({ assert }) => {
    const person = await insertUser(kit, { email: 'boss@example.test' })
    const { kernel, stdout, stderr } = await kernelFor()
    const approve = await kernel.exec('admission:approve', ['boss@example.test'])
    assert.equal(approve.exitCode ?? 0, 0)
    const grant = await kernel.exec('admission:grant-invitation', [
      'boss@example.test',
      '--role=owner',
    ])
    assert.equal(grant.exitCode ?? 0, 0)
    await kernel.exec('admission:revoke', ['boss@example.test'])
    assert.deepEqual(
      stdout().map((entry) => JSON.parse(entry.message)),
      [
        { result: 'approved', userId: person.id, email: person.email },
        { result: 'granted', userId: person.id, email: person.email, role: 'owner' },
        { result: 'revoked', userId: person.id, email: person.email },
      ]
    )
    assert.lengthOf(stderr(), 0)
    const row = await kit.db.from('account_admissions').where('user_id', person.id).first()
    assert.equal(row.approval_status, 'revoked')
    assert.isNull(row.approval_actor_id)
  })

  test('failures go to stderr with the code and exit 1', async ({ assert }) => {
    const { kernel, stdout, stderr } = await kernelFor()
    const command = await kernel.exec<typeof ApproveAdmission>('admission:approve', [
      'missing@example.test',
    ])
    assert.equal(command.exitCode, 1)
    assert.equal(command.failure, 'E_ADMISSION_USER_NOT_FOUND')
    assert.instanceOf(command.error, E_ADMISSION_USER_NOT_FOUND)
    assert.lengthOf(stdout(), 0)
    assert.lengthOf(stderr(), 1)
    assert.include(stderr()[0].message, 'E_ADMISSION_USER_NOT_FOUND')

    await insertUser(kit, { email: 'person@example.test' })
    const revoke = await kernel.exec<typeof RevokeAdmission>('admission:revoke', [
      'person@example.test',
    ])
    assert.equal(revoke.failure, 'E_ADMISSION_INVALID_TRANSITION')
    assert.equal(revoke.exitCode, 1)
    assert.instanceOf(revoke.error, E_ADMISSION_INVALID_TRANSITION)
    assert.lengthOf(stderr(), 2)
    assert.include(
      stderr()[1].message,
      'E_ADMISSION_INVALID_TRANSITION: Cannot revoke an account whose approval is pending'
    )

    const grant = await kernel.exec<typeof GrantInvitationEvidence>('admission:grant-invitation', [
      'missing@example.test',
    ])
    assert.equal(grant.failure, 'E_ADMISSION_USER_NOT_FOUND')
    assert.equal(grant.exitCode, 1)
    assert.instanceOf(grant.error, E_ADMISSION_USER_NOT_FOUND)
    assert.lengthOf(stdout(), 0)
    assert.lengthOf(stderr(), 3)
    assert.include(stderr()[2].message, 'E_ADMISSION_USER_NOT_FOUND')
  })

  test('grant-invitation works with optional invitation evidence and refuses clearly when omitted', async ({
    assert,
  }) => {
    const person = await insertUser(kit, { email: 'optional@example.test' })
    const optional = await kernelFor({
      domains: { allowed: ['example.test'] },
      invitation: { required: false },
    })
    const granted = await optional.kernel.exec<typeof GrantInvitationEvidence>(
      'admission:grant-invitation',
      ['optional@example.test', '--role=member']
    )
    assert.equal(granted.exitCode ?? 0, 0)
    assert.deepEqual(
      optional.stdout().map((entry) => JSON.parse(entry.message)),
      [{ result: 'granted', userId: person.id, email: person.email, role: 'member' }]
    )
    assert.lengthOf(optional.stderr(), 0)
    const duplicate = await optional.kernel.exec<typeof GrantInvitationEvidence>(
      'admission:grant-invitation',
      ['optional@example.test']
    )
    assert.equal(duplicate.exitCode, 1)
    assert.equal(duplicate.failure, 'E_ADMISSION_INVITATION_ALREADY_RECORDED')
    assert.instanceOf(duplicate.error, E_ADMISSION_INVITATION_ALREADY_RECORDED)
    assert.lengthOf(optional.stderr(), 1)
    assert.include(
      optional.stderr()[0].message,
      'E_ADMISSION_INVITATION_ALREADY_RECORDED: Invitation evidence is already recorded'
    )

    const disabled = await kernelFor({ domains: { allowed: ['example.test'] } })
    const refused = await disabled.kernel.exec<typeof GrantInvitationEvidence>(
      'admission:grant-invitation',
      ['optional@example.test']
    )
    assert.equal(refused.exitCode, 1)
    assert.equal(refused.failure, 'E_ADMISSION_INVITATION_DISABLED')
    assert.instanceOf(refused.error, E_ADMISSION_INVITATION_DISABLED)
    assert.instanceOf(refused.error, InvalidArgumentsException)
    assert.propertyVal(refused.error, 'status', 500)
    assert.lengthOf(disabled.stdout(), 0)
    assert.lengthOf(disabled.stderr(), 1)
    assert.include(disabled.stderr()[0].message, 'E_ADMISSION_INVITATION_DISABLED')
    assert.include(disabled.stderr()[0].message, 'does not use invitation evidence')
    assert.include(disabled.stderr()[0].message, 'admission:approve')
  })

  test('on a domains-only install the grant advice leads to the approval-disabled line', async ({
    assert,
  }) => {
    await insertUser(kit, { email: 'domains@example.test' })
    const { kernel, stdout, stderr } = await kernelFor({ domains: { allowed: ['example.test'] } })
    const grant = await kernel.exec('admission:grant-invitation', ['domains@example.test'])
    assert.equal(grant.exitCode, 1)
    assert.include(stderr()[0].message, 'Enable invitation in config/admission.ts')
    assert.include(stderr()[0].message, 'admission:approve when approval is enabled')

    const approve = await kernel.exec<typeof ApproveAdmission>('admission:approve', [
      'domains@example.test',
    ])
    assert.equal(approve.exitCode, 1)
    assert.equal(approve.failure, 'E_INVALID_ARGUMENTS_EXCEPTION')
    assert.instanceOf(approve.error, E_ADMISSION_APPROVAL_DISABLED)
    assert.lengthOf(stdout(), 0)
    assert.lengthOf(stderr(), 2)
    assert.include(
      stderr()[1].message,
      'E_INVALID_ARGUMENTS_EXCEPTION: Admission approval is disabled in config/admission.ts'
    )
  })

  test('an unknown failure prints its error name and never its message', async ({ assert }) => {
    const { admission } = await makeAdmission(kit)
    const failure = Object.assign(new Error('connect postgres://admin:hunter2@db.internal'), {
      name: 'ConnectionError',
    })
    const kitFailure = new E_ACCOUNT_KIT_INVALID_TOKEN()
    const failures: unknown[] = [failure, kitFailure]
    Object.defineProperty(admission, 'operator', {
      value: { approve: async () => Promise.reject(failures.shift()) },
    })
    kit.app.container.bindValue('admission', admission)
    const { kernel, logs } = aceKernel(kit, [ApproveAdmission])
    const command = await kernel.exec<typeof ApproveAdmission>('admission:approve', [
      'person@example.test',
    ])
    assert.equal(command.exitCode, 1)
    assert.equal(command.failure, 'E_ADMISSION_OPERATOR')
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(
      logs()[0].message,
      'E_ADMISSION_OPERATOR: Operator command failed (ConnectionError)'
    )
    assert.notInclude(logs()[0].message, 'hunter2')

    const kitCommand = await kernel.exec<typeof ApproveAdmission>('admission:approve', [
      'person@example.test',
    ])
    assert.equal(kitCommand.failure, 'E_ACCOUNT_KIT_INVALID_TOKEN')
    assert.include(
      logs()[1].message,
      `E_ACCOUNT_KIT_INVALID_TOKEN: Operator command failed (${kitFailure.name})`
    )
  })

  test('a capability-disabled failure from Account Kit reports its code and guidance', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(kit)
    Object.defineProperty(admission, 'operator', {
      value: {
        approve: async () =>
          Promise.reject(new E_ACCOUNT_KIT_CAPABILITY_DISABLED('invitations is disabled')),
      },
    })
    kit.app.container.bindValue('admission', admission)
    const { kernel, logs } = aceKernel(kit, [ApproveAdmission])
    const command = await kernel.exec<typeof ApproveAdmission>('admission:approve', [
      'person@example.test',
    ])
    assert.equal(command.exitCode, 1)
    assert.equal(command.failure, 'E_ACCOUNT_KIT_CAPABILITY_DISABLED')
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(
      logs()[0].message,
      'E_ACCOUNT_KIT_CAPABILITY_DISABLED: Check that the required capability is enabled'
    )
  })

  test('completion leaves an unset exit code and diagnostic alone', async ({ assert }) => {
    const { kernel, stdout, stderr } = await kernelFor()
    const command = await kernel.create(GrantInvitationEvidence, ['batwoman@gotham.test'])
    assert.isUndefined(command.exitCode)
    assert.isFalse(command.completed())
    assert.isNull(command.failure)
    assert.lengthOf(stdout(), 0)
    assert.lengthOf(stderr(), 0)
  })

  test('an invalid argument with the same wording receives the generic diagnostic', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(kit)
    Object.defineProperty(admission, 'operator', {
      value: {
        grantInvitation: async () => {
          throw new InvalidArgumentsException(E_ADMISSION_INVITATION_DISABLED.message)
        },
      },
    })
    const { kernel, logs } = aceKernel(kit, [GrantInvitationEvidence])
    const command = await kernel.exec<typeof GrantInvitationEvidence>(
      'admission:grant-invitation',
      ['batgirl@gotham.test']
    )
    assert.equal(command.failure, 'E_INVALID_ARGUMENTS_EXCEPTION')
    assert.equal(command.exitCode, 1)
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(logs()[0].message, 'Check the command arguments and options')
  })

  test('approve exposes a committed observer error and reports the saved change', async ({
    assert,
  }) => {
    const person = await insertUser(kit, { email: 'boss@example.test' })
    const cause = new Error('private observer failure')
    const { kernel, stdout, stderr } = await kernelFor({
      ...allRequirements,
      onEvent: async () => {
        throw cause
      },
    })

    const command = await kernel.exec<typeof ApproveAdmission>('admission:approve', [
      'boss@example.test',
    ])

    assert.instanceOf(command.error, E_ADMISSION_POST_COMMIT)
    assert.equal(command.failure, 'E_ADMISSION_POST_COMMIT')
    assert.equal(command.exitCode, 1)
    assert.isNull(command.result)
    assert.lengthOf(stdout(), 0)
    assert.lengthOf(stderr(), 1)
    assert.include(stderr()[0].message, 'committed')
    assert.notInclude(stderr()[0].message, cause.message)
    const row = await kit.db.from('account_admissions').where('user_id', person.id).first()
    assert.equal(row.approval_status, 'approved')
  })

  test('the package command list exposes the four runtime commands', async ({ assert }) => {
    const commands = await coreCommands.getMetaData()
    assert.sameMembers(
      commands.map((command) => command.commandName),
      ['admission:approve', 'admission:revoke', 'admission:grant-invitation', 'admission:bootstrap']
    )
    for (const metadata of commands) {
      const command = await coreCommands.getCommand(metadata)
      assert.equal(command?.commandName, metadata.commandName)
    }
  })

  test('a falsy failure logs one safe error and exits 1', async ({ assert }) => {
    const { admission } = await makeAdmission(kit)
    Object.defineProperty(admission, 'operator', {
      value: { approve: async () => Promise.reject(null) },
    })
    kit.app.container.bindValue('admission', admission)
    const { kernel, logs } = aceKernel(kit, [ApproveAdmission])
    const command = await kernel.exec<typeof ApproveAdmission>('admission:approve', [
      'person@example.test',
    ])
    assert.equal(command.exitCode, 1)
    assert.isNull(command.error)
    assert.equal(command.failure, 'E_ADMISSION_OPERATOR')
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(logs()[0].message, 'E_ADMISSION_OPERATOR')
  })
})

test.group('admission runtime commands without the admission provider', (group) => {
  const kit = useAdmissionApp(group)

  test('{name} writes one error line and exits 1')
    .with([
      { name: 'admission:approve', argv: ['boss@example.test'] },
      { name: 'admission:revoke', argv: ['boss@example.test'] },
      {
        name: 'admission:grant-invitation',
        argv: ['boss@example.test', '--role=owner'],
      },
      { name: 'admission:bootstrap', argv: ['boss@example.test', '--role=owner'] },
    ])
    .run(async ({ assert }, { name, argv }) => {
      assert.isFalse(kit.app.container.hasBinding('admission'))
      const { kernel, logs } = aceKernel(kit, [
        ApproveAdmission,
        RevokeAdmission,
        GrantInvitationEvidence,
        BootstrapAdmission,
      ])
      const command = await kernel.exec(name, argv)
      assert.equal(command.exitCode, 1)
      assert.deepEqual(
        logs().map((entry) => entry.stream),
        ['stderr']
      )
      assert.include(
        logs()[0].message,
        'Admission is not installed. Run node ace configure @kevinjohn/adonisjs-account-admission'
      )
    })
})
