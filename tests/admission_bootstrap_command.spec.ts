import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import BootstrapAdmission from '../commands/bootstrap.ts'
import { E_ADMISSION_CONFLICT } from '../src/errors.ts'
import { withInvitationEvidence } from '../src/hooks.ts'
import { aceKernel } from './helpers/ace_kernel.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allRequirements, makeAdmission } from './helpers/admission.ts'
import { tokenFrom } from './helpers/fakes.ts'

test.group('admission bootstrap', (group) => {
  const kit = useAdmissionApp(group)

  const setup = () =>
    makeAdmission(kit, allRequirements, { onInvitationAccepted: withInvitationEvidence() })

  test('the command prints the link and cancels', async ({ assert }) => {
    const { admission } = await setup()
    kit.app.container.bindValue('admission', admission)
    const { kernel, logs } = aceKernel(kit, [BootstrapAdmission])
    const stdout = () => logs().filter((entry) => entry.stream === 'stdout')
    const run = await kernel.exec('admission:bootstrap', ['boss@example.test', '--role=owner'])
    assert.equal(run.exitCode ?? 0, 0)
    const printed = JSON.parse(stdout().at(-1)!.message)
    assert.equal(printed.result, 'printed')
    assert.equal(printed.approval, 'approved')
    assert.match(printed.url, /invitation/)
    await kernel.exec('admission:bootstrap', ['boss@example.test', '--cancel'])
    assert.deepEqual(JSON.parse(stdout().at(-1)!.message), {
      result: 'cancelled',
      email: 'boss@example.test',
    })
    const missingRole = await kernel.exec<typeof BootstrapAdmission>('admission:bootstrap', [
      'boss@example.test',
    ])
    assert.equal(missingRole.failure, 'E_INVALID_ARGUMENTS_EXCEPTION')
    assert.instanceOf(missingRole.error, InvalidArgumentsException)
    assert.equal(missingRole.exitCode, 1)
    assert.lengthOf(stdout(), 2)
    const stderr = logs().filter((entry) => entry.stream === 'stderr')
    assert.lengthOf(stderr, 2)
    assert.include(stderr[0].message, 'bearer secret')
    assert.include(stderr[1].message, 'E_INVALID_ARGUMENTS_EXCEPTION')
    assert.notInclude(stderr[1].message, printed.url)
  })

  test('bootstrap explains how to recover if its waiting approval is cancelled after commit', async ({
    assert,
  }) => {
    const email = 'boss@example.test'
    let url: string | undefined
    let cancelled = false
    const { admission } = await makeAdmission(kit, allRequirements, {
      enabled: ['invitations'],
      urls: {
        invitation: (proof) => {
          url = `https://example.test/invitation/${proof}`
          return url
        },
      },
      onLifecycleNotification: async (event) => {
        if (event.type === 'invitation.sent') {
          cancelled = await admission.operator.cancelBootstrap({ email })
        }
      },
    })
    kit.app.container.bindValue('admission', admission)
    const { kernel, logs } = aceKernel(kit, [BootstrapAdmission])
    const command = await kernel.exec<typeof BootstrapAdmission>('admission:bootstrap', [
      email,
      '--role=owner',
    ])

    assert.isTrue(cancelled)
    assert.isString(url)
    assert.instanceOf(command.error, E_ADMISSION_CONFLICT)
    assert.equal(command.error.code, 'E_ADMISSION_CONFLICT')
    assert.equal(command.error.status, 409)
    assert.equal(command.failure, 'E_ADMISSION_CONFLICT')
    assert.equal(command.exitCode, 1)
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(
      logs()[0].message,
      'Bootstrap approval was replaced or cancelled. Run bootstrap again.'
    )
    assert.notInclude(logs()[0].message, tokenFrom(url))
  })

  test('a committed follow-up failure preserves the printed link and reports a safe failure', async ({
    assert,
  }) => {
    const { admission } = await makeAdmission(kit, allRequirements, {
      onLifecycleNotification: async () => {
        throw new Error('private observer failure')
      },
    })
    kit.app.container.bindValue('admission', admission)
    const { kernel, logs } = aceKernel(kit, [BootstrapAdmission])
    const command = await kernel.exec<typeof BootstrapAdmission>('admission:bootstrap', [
      'boss@example.test',
      '--role=owner',
    ])
    const entries = logs()
    const printed = JSON.parse(entries.find((entry) => entry.stream === 'stdout')!.message)
    const diagnostics = entries.filter((entry) => entry.stream === 'stderr')
    assert.equal(command.exitCode, 1)
    assert.equal(command.failure, printed.fault.name)
    assert.match(printed.url, /invitation/)
    assert.notInclude(JSON.stringify(printed.fault), 'private observer failure')
    assert.lengthOf(diagnostics, 2)
    assert.include(diagnostics[1].message, 'Invitation committed')
    assert.notInclude(diagnostics[1].message, printed.url)
    const pending = await kit.db
      .from('account_admissions')
      .where('invitation_id', printed.id)
      .first()
    assert.equal(pending?.approval_status, 'approved')
  })
})
