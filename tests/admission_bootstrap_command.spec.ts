import { test } from '@japa/runner'
import BootstrapAdmission from '../commands/bootstrap.ts'
import { E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED, E_ADMISSION_CONFLICT } from '../src/errors.ts'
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
    assert.equal(printed.approvalState, 'waiting')
    assert.match(printed.url, /invitation/)
    await kernel.exec('admission:bootstrap', ['boss@example.test', '--cancel'])
    assert.deepEqual(JSON.parse(stdout().at(-1)!.message), {
      result: 'cancelled',
      email: 'boss@example.test',
    })
    assert.lengthOf(stdout(), 2)
    const stderr = logs().filter((entry) => entry.stream === 'stderr')
    assert.lengthOf(stderr, 2)
    assert.include(stderr[0].message, 'bearer secret')
    assert.include(
      stderr[1].message,
      'The approval attaches when the account accepts this invitation through withInvitationEvidence(); otherwise run admission:approve boss@example.test.'
    )
  })

  test('the command stores owner unless --role names another role', async ({ assert }) => {
    const { admission } = await setup()
    kit.app.container.bindValue('admission', admission)
    const { kernel } = aceKernel(kit, [BootstrapAdmission])
    const omitted = await kernel.exec('admission:bootstrap', ['boss@example.test'])
    const named = await kernel.exec('admission:bootstrap', ['admin@example.test', '--role=admin'])
    assert.equal(omitted.exitCode ?? 0, 0)
    assert.equal(named.exitCode ?? 0, 0)
    const roles = await kit.db.from('account_invitations').select('email', 'role').orderBy('email')
    assert.deepEqual(
      roles.map(({ email, role }) => ({ email, role })),
      [
        { email: 'admin@example.test', role: 'admin' },
        { email: 'boss@example.test', role: 'owner' },
      ]
    )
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
    assert.instanceOf(command.error, E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED)
    assert.instanceOf(command.error, E_ADMISSION_CONFLICT)
    assert.equal(command.error.code, 'E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED')
    assert.equal(command.error.status, 409)
    assert.equal(command.error.reason, 'bootstrap_approval_changed')
    assert.equal(command.failure, 'E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED')
    assert.equal(command.exitCode, 1)
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(
      logs()[0].message,
      'E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED: Bootstrap approval was replaced or cancelled. Run bootstrap again.'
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
    assert.lengthOf(diagnostics, 3)
    assert.include(diagnostics[2].message, 'Invitation committed')
    assert.notInclude(diagnostics[2].message, printed.url)
    const pending = await kit.db
      .from('account_admissions')
      .where('invitation_id', printed.id)
      .first()
    assert.equal(pending?.approval_status, 'approved')
  })
})
