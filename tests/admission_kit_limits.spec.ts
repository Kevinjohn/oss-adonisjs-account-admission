import { join } from 'node:path'
import { test } from '@japa/runner'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { E_ACCOUNT_KIT_INVALID_INPUT } from '@kevinjohn/adonisjs-account-kit/errors'
import { E_ADMISSION_INVALID_INPUT, E_ADMISSION_INVALID_LIST_QUERY } from '../src/errors.ts'
import { withInvitationEvidence } from '../src/hooks.ts'
import { renderAdmissionMigration, useAdmissionApp } from './helpers/admission_schema.ts'
import { allRequirements, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser, tokenFrom } from './helpers/fakes.ts'

/** Whether a call refused its input with `refusal`, rather than succeeding or failing otherwise. */
async function refuses(
  call: () => Promise<unknown>,
  refusal: typeof E_ACCOUNT_KIT_INVALID_INPUT | typeof InvalidArgumentsException
): Promise<boolean> {
  try {
    await call()
    return false
  } catch (error) {
    return error instanceof refusal
  }
}

// Admission copies Account Kit's email and role rules because Kit exports none of them.
test.group('admission input limits match Account Kit', (group) => {
  const kit = useAdmissionApp(group)
  const setup = () =>
    makeAdmission(kit, allRequirements, { onInvitationAccepted: withInvitationEvidence() })

  const domain = '@example.test'
  const address = (length: number, prefix = 'a') =>
    prefix + 'a'.repeat(length - domain.length - prefix.length) + domain
  const emails = [
    { name: 'normalised 254', email: address(254, 'n'), valid: true },
    { name: 'normalised 255', email: address(255, 'm'), valid: false },
    { name: 'raw 512', email: ` ${address(254, 'r').toUpperCase()}`.padEnd(512), valid: true },
    { name: 'raw 513', email: ` ${address(254, 's')}`.padEnd(513), valid: false },
    { name: 'trimmed and lowercased', email: '  Boss@Example.TEST ', valid: true },
    { name: 'inner space', email: 'bo ss@example.test', valid: false },
  ]
  const roles = [
    { name: 'role 0', role: '', valid: false },
    { name: 'role 1', role: 'r', valid: true },
    { name: 'role 64', role: 'r'.repeat(64), valid: true },
    { name: 'role 65', role: 'r'.repeat(65), valid: false },
  ]

  test('bootstrap and grant accept exactly the addresses and roles Kit accepts', async ({
    assert,
  }) => {
    const { account, admission } = await setup()
    for (const { name, email, valid } of emails) {
      const kitRefuses = await refuses(
        () => account.operator.invite({ email, role: 'owner', deliver: 'print' }),
        E_ACCOUNT_KIT_INVALID_INPUT
      )
      assert.equal(kitRefuses, !valid, `Kit ${name}`)
      assert.equal(
        await refuses(
          () => admission.operator.bootstrap({ email, role: 'owner' }),
          InvalidArgumentsException
        ),
        kitRefuses,
        `bootstrap ${name}`
      )
      assert.equal(
        await refuses(
          () => admission.operator.grantInvitation({ email }),
          InvalidArgumentsException
        ),
        kitRefuses,
        `grant ${name}`
      )
    }
    for (const { name, role, valid } of roles) {
      const email = `role${role.length}@example.test`
      const kitRefuses = await refuses(
        () => account.operator.invite({ email, role, deliver: 'print' }),
        E_ACCOUNT_KIT_INVALID_INPUT
      )
      assert.equal(kitRefuses, !valid, `Kit ${name}`)
      assert.equal(
        await refuses(
          () => admission.operator.bootstrap({ email, role }),
          InvalidArgumentsException
        ),
        kitRefuses,
        `bootstrap ${name}`
      )
      assert.equal(
        await refuses(
          () => admission.operator.grantInvitation({ email, role }),
          InvalidArgumentsException
        ),
        kitRefuses,
        `grant ${name}`
      )
    }
  })

  test('the longest accepted values survive a bootstrap claim and fit the schema widths', async ({
    assert,
  }) => {
    const { account, admission } = await setup()
    const email = ` ${address(254, 'w').toUpperCase()}`.padEnd(512)
    const role = 'r'.repeat(64)
    const issued = await admission.operator.bootstrap({ email, role })
    const pending = await kit.db.from('account_admissions').whereNull('user_id').first()
    assert.equal(pending.bootstrap_email, issued.invitation.email)

    const user = await account.invitations.accept({
      token: tokenFrom(issued.url),
      password: 'ownerPassword1',
    })
    const record = await admission.record(user.id)
    assert.equal(record?.approval?.status, 'approved')
    assert.equal(record?.invitation?.email, address(254, 'w'))
    assert.equal(record?.invitation?.role, role)

    const migration = await renderAdmissionMigration(
      kit,
      join(kit.migrationDirectory, 'create_account_admissions_table.ts')
    )
    const widths = Object.fromEntries(
      [...migration.matchAll(/table\.string\('(\w+)', (\d+)\)/g)].map(([, column, width]) => [
        column,
        Number(width),
      ])
    )
    assert.isAtLeast(widths.bootstrap_email, pending.bootstrap_email.length)
    assert.isAtLeast(widths.invited_email, record!.invitation!.email.length)
    assert.isAtLeast(widths.invited_role, role.length)
  })

  test('decision and listing scope limits match Account Kit', async ({ assert }) => {
    const { account, admission } = await setup()
    const actor = await insertUser(kit, { email: 'scope-actor@example.test' })
    const subject = await insertUser(kit, { email: 'scope-subject@example.test' })
    await writeAdmissionRow(kit, actor.id, { invited: true, approval: 'approved' })
    for (const [label, scope, valid] of [
      ['empty', '', false],
      ['length 1', 's', true],
      ['length 255', 's'.repeat(255), true],
      ['length 256', 's'.repeat(256), false],
      ['null', null, true],
    ] as const) {
      const kitRefuses = await refuses(
        () => account.invitations.list({ actorId: actor.id, scope }),
        E_ACCOUNT_KIT_INVALID_INPUT
      )
      assert.equal(kitRefuses, !valid, `Kit ${label}`)
      const listRefuses = await admission
        .list({ credential: 'trusted', actorId: actor.id, scope })
        .then(
          () => false,
          (error: unknown) => error instanceof E_ADMISSION_INVALID_LIST_QUERY
        )
      assert.equal(listRefuses, kitRefuses, `list ${label}`)
      const decideRefuses = await admission
        .approve({ credential: 'trusted', actorId: actor.id, userId: subject.id, scope })
        .then(
          () => false,
          (error: unknown) => error instanceof E_ADMISSION_INVALID_INPUT
        )
      assert.equal(decideRefuses, kitRefuses, `approve ${label}`)
      if (valid) {
        await kit.db.from('account_admissions').where('user_id', subject.id).delete()
      }
    }
  })
})
