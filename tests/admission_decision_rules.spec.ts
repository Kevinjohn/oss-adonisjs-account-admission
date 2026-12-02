import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import { resolveAdmissionConfig } from '../src/config.ts'
import { evaluateAdmission } from '../src/domain.ts'
import { toAdmissionRecord, type UserBound } from '../src/store.ts'
import type { AdmissionConfig } from '../src/types.ts'
import type { AccountUser } from '@kevinjohn/adonisjs-account-kit/types'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { allowDecisions } from './helpers/admission.ts'

type Requirement = 'domain' | 'invitation' | 'approval'
const requirementConfig: Record<Requirement, AdmissionConfig> = {
  domain: { domains: { allowed: ['example.test'] } },
  invitation: { invitation: { required: true } },
  approval: { approval: { required: true, authorize: allowDecisions } },
}
const combinations: Requirement[][] = [
  ['domain'],
  ['invitation'],
  ['approval'],
  ['domain', 'invitation'],
  ['domain', 'approval'],
  ['invitation', 'approval'],
  ['domain', 'invitation', 'approval'],
]

const user = (overrides: Partial<AccountUser> = {}): AccountUser => ({
  id: 1,
  email: 'person@example.test',
  unverifiedEmail: null,
  hasPassword: true,
  emailVerifiedAt: DateTime.utc(),
  ...overrides,
})
const row = (overrides: Partial<UserBound> = {}): UserBound =>
  ({
    id: 1,
    user_id: 1,
    bootstrap_email: null,
    requested_at: '2026-10-20T00:00:00.000Z',
    invitation_id: 3,
    invited_email: 'person@example.test',
    invited_role: 'member',
    invitation_source: 'invitation',
    invitation_recorded_at: '2026-10-20T00:00:00.000Z',
    approval_status: 'approved',
    approval_actor_kind: 'user',
    approval_actor_id: 2,
    approval_decided_at: '2026-10-20T00:00:00.000Z',
    created_at: '2026-10-20T00:00:00.000Z',
    updated_at: '2026-10-20T00:00:00.000Z',
    ...overrides,
  }) as UserBound
/** The account and row that leave exactly one requirement unmet. */
const unmet: Record<Requirement, { user: AccountUser; row: UserBound | null }> = {
  domain: { user: user({ email: 'person@outside.test' }), row: row() },
  invitation: { user: user(), row: row({ invitation_recorded_at: null }) },
  approval: { user: user(), row: row({ approval_status: null }) },
}

test.group('admission decision rules', () => {
  const app = new IgnitorFactory().create(new URL('../', import.meta.url)).createApp('console')
  const defineConfig = (config: AdmissionConfig) => resolveAdmissionConfig(config, app)

  test('admits only when every enabled requirement is met, in each combination', async ({
    assert,
  }) => {
    for (const enabled of combinations) {
      const config = await defineConfig(
        Object.assign({}, ...enabled.map((r) => requirementConfig[r]))
      )
      const met = evaluateAdmission(config, user(), row())
      assert.isTrue(met.admitted, enabled.join('+'))
      assert.sameMembers(Object.keys(met.requirements), enabled)
      for (const missing of enabled) {
        const decision = evaluateAdmission(config, unmet[missing].user, unmet[missing].row)
        assert.isFalse(decision.admitted, `${enabled.join('+')} without ${missing}`)
        assert.isFalse(decision.requirements[missing]!.met)
        for (const other of enabled.filter((name) => name !== missing))
          assert.isTrue(decision.requirements[other]!.met, `${other} stays met`)
      }
    }
  })

  test('fails closed without an enabled requirement', ({ assert }) => {
    const decision = evaluateAdmission(
      { domain: null, invitation: { required: false }, approval: null },
      user({ email: 'barry.allen@example.test' }),
      null
    )
    assert.deepEqual(decision, { admitted: false, requirements: {} })
  })

  test('requires the complete stored invitation and approval evidence', async ({ assert }) => {
    const config = await defineConfig({
      ...requirementConfig.invitation,
      ...requirementConfig.approval,
    })
    const person = user({ email: 'barry.allen@example.test' })
    const partial = row({ invited_email: null, approval_decided_at: null })
    const record = toAdmissionRecord(partial, person.email)
    const decision = evaluateAdmission(config, person, partial)
    assert.isNull(record.invitation)
    assert.isNull(record.approval)
    assert.isFalse(decision.admitted)
    assert.deepEqual(decision.requirements, {
      invitation: { met: false },
      approval: { met: false, status: 'pending', requested: true },
    })
  })

  test('reports the approval state and whether it was requested', async ({ assert }) => {
    const config = await defineConfig(requirementConfig.approval)
    assert.deepEqual(evaluateAdmission(config, user(), null).requirements.approval, {
      met: false,
      status: 'pending',
      requested: false,
    })
    assert.deepEqual(
      evaluateAdmission(config, user(), row({ approval_status: null })).requirements.approval,
      { met: false, status: 'pending', requested: true }
    )
    for (const status of ['rejected', 'revoked'] as const)
      assert.deepEqual(
        evaluateAdmission(config, user(), row({ approval_status: status, requested_at: null }))
          .requirements.approval,
        { met: false, status, requested: false }
      )
  })

  test('reports an unconfirmed address as unverified and an outside one as not allowed', async ({
    assert,
  }) => {
    const config = await defineConfig(requirementConfig.domain)
    const legacy = user({ emailVerifiedAt: null, unverifiedEmail: null })
    assert.deepEqual(evaluateAdmission(config, legacy, null).requirements.domain, {
      met: false,
      reason: 'unverified',
    })
    const pending = user({ unverifiedEmail: 'person@example.test' })
    assert.deepEqual(evaluateAdmission(config, pending, null).requirements.domain, {
      met: false,
      reason: 'unverified',
    })
    assert.deepEqual(
      evaluateAdmission(config, user({ email: 'a@b@example.test' }), null).requirements.domain,
      { met: false, reason: 'not_allowed' }
    )
  })

  test('normalizes mixed-case user.email when evaluating domain admission', async ({ assert }) => {
    const config = await defineConfig(requirementConfig.domain)
    const decision = evaluateAdmission(config, user({ email: ' Person@Example.TEST ' }), null)
    assert.isTrue(decision.admitted)
    assert.deepEqual(decision.requirements.domain, { met: true })
  })

  test('does not gate admission on optional invitation evidence', async ({ assert }) => {
    const config = await defineConfig({
      invitation: { required: false },
      ...requirementConfig.approval,
    })
    const admitted = evaluateAdmission(config, user(), row({ invitation_recorded_at: null }))
    assert.isTrue(admitted.admitted)
    assert.deepEqual(Object.keys(admitted.requirements), ['approval'])
    const waiting = evaluateAdmission(
      config,
      user(),
      row({ invitation_recorded_at: null, approval_status: null })
    )
    assert.isFalse(waiting.admitted)
    assert.deepEqual(Object.keys(waiting.requirements), ['approval'])
  })
})
