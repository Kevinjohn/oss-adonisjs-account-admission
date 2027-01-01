import { RuntimeException } from '@adonisjs/core/exceptions'
import { test } from '@japa/runner'
import {
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from '@kevinjohn/adonisjs-account-kit/errors'
import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
import type { AccountUser, UserId, UsersAdapter } from '@kevinjohn/adonisjs-account-kit/types'
import { E_ADMISSION_REQUIRED } from '../src/errors.ts'
import type { AccountAdmission } from '../src/service.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import {
  allowDecisions,
  allRequirements,
  makeAdmission,
  writeAdmissionRow,
} from './helpers/admission.ts'
import { insertUser, makeUsersAdapter } from './helpers/fakes.ts'
import type { TestApp } from './helpers/app.ts'
import { testClient } from './helpers/test_connection.ts'

const approvalOnly = { approval: { required: true as const, authorize: allowDecisions } }
const domainOnly = { domains: { allowed: ['example.test'] } }

/** A users adapter with a one-query `findByIds` that records the lookups made through it. */
function batchingUsers(kit: TestApp) {
  const users = makeUsersAdapter(kit.db, kit.hash)
  const lookups = { single: 0, batch: 0 }
  const adapter: UsersAdapter = {
    ...users,
    findById: (id, trx) => {
      lookups.single++
      return users.findById(id, trx)
    },
    findByIds: async (ids, trx) => {
      lookups.batch++
      const found = new Map<UserId, AccountUser>()
      for (const id of ids) {
        const user = await users.findById(id, trx)
        if (user) found.set(id, user)
      }
      return found
    },
  }
  return { adapter, lookups }
}

/** Runs `work` and returns how many queries read the admissions table. */
async function countAdmissionReads(kit: TestApp, work: () => Promise<unknown>): Promise<number> {
  const client = kit.db.connection().getWriteClient()
  let reads = 0
  const count = ({ sql }: { sql: string }) => {
    if (/^select .*account_admissions/i.test(sql)) reads++
  }
  client.on('query', count)
  try {
    await work()
  } finally {
    client.removeListener('query', count)
  }
  return reads
}

test.group('evaluateUsers', (group) => {
  const kit = useAdmissionApp(group)

  async function seed() {
    const people = {
      none: await insertUser(kit, { email: 'none@example.test' }),
      requested: await insertUser(kit, { email: 'requested@example.test' }),
      invited: await insertUser(kit, { email: 'invited@example.test' }),
      approved: await insertUser(kit, { email: 'approved@example.test' }),
      revoked: await insertUser(kit, { email: 'revoked@elsewhere.test' }),
    }
    await writeAdmissionRow(kit, people.requested.id, { requested: true })
    await writeAdmissionRow(kit, people.invited.id, { invited: true })
    await writeAdmissionRow(kit, people.approved.id, { invited: true, approval: 'approved' })
    await writeAdmissionRow(kit, people.revoked.id, { approval: 'revoked' })
    return Object.values(people).map((person) => person.id)
  }

  async function assertMatchesScalars(
    assert: { deepEqual(actual: unknown, expected: unknown): void },
    admission: AccountAdmission,
    ids: UserId[]
  ) {
    const evaluations = await admission.evaluateUsers(ids)
    assert.deepEqual([...evaluations.keys()], ids)
    await new TransactionManager(kit.db).run(async (trx) => {
      for (const id of ids) {
        const user = await admission.kit.users.findById(id, trx)
        assert.deepEqual(evaluations.get(id), {
          record: await admission.record(id, trx),
          decision: await admission.decide(user!, trx),
        })
      }
    })
  }

  test('matches record and decide for every user with {name}')
    .with([
      { name: 'all rules', config: allRequirements },
      { name: 'approval only', config: approvalOnly },
      { name: 'the domain only', config: domainOnly },
    ])
    .run(async ({ assert }, { config }) => {
      const ids = await seed()
      const { admission } = await makeAdmission(kit, config)
      await assertMatchesScalars(assert, admission, ids)
    })

  test('omits unknown users', async ({ assert }) => {
    const [known] = await seed()
    const { admission } = await makeAdmission(kit, approvalOnly)
    const evaluations = await admission.evaluateUsers([known, 999_999])
    assert.deepEqual([...evaluations.keys()], [known])
    assert.isNull(evaluations.get(known)!.record)
  })

  test('reads any number of users with one lookup and one admission query', async ({ assert }) => {
    const ids = await seed()
    const { adapter, lookups } = batchingUsers(kit)
    const { admission } = await makeAdmission(kit, approvalOnly, { users: adapter })
    assert.equal(await countAdmissionReads(kit, () => admission.evaluateUsers(ids)), 1)
    assert.deepEqual(lookups, { single: 0, batch: 1 })

    assert.equal(
      await countAdmissionReads(kit, async () => {
        const evaluations = await admission.evaluateUsers([])
        assert.equal(evaluations.size, 0)
      }),
      0
    )
    assert.deepEqual(lookups, { single: 0, batch: 1 })
  })

  test('evaluates every user past the 1000 rows of one query', async ({ assert }) => {
    const person = await insertUser(kit)
    await writeAdmissionRow(kit, person.id, { approval: 'approved' })
    const template = await kit.db.from('users').where('id', person.id).first()
    const row = await kit.db.from('account_admissions').where('user_id', person.id).first()
    const ids = Array.from({ length: 1001 }, (_, index) => Number(person.id) + index)
    for (let start = 1; start < ids.length; start += 50) {
      const batch = ids.slice(start, start + 50)
      await kit.db
        .table('users')
        .multiInsert(batch.map((id) => ({ ...template, id, email: `bulk-${id}@example.test` })))
      await kit.db
        .table('account_admissions')
        .multiInsert(batch.map((id) => ({ ...row, id, user_id: id })))
    }
    const { admission } = await makeAdmission(kit, approvalOnly)
    for (const [count, queries] of [
      [1000, 1],
      [1001, 2],
    ]) {
      const reads = await countAdmissionReads(kit, async () => {
        const evaluations = await admission.evaluateUsers(ids.slice(0, count))
        const admitted = ids.filter((id) => evaluations.get(id)?.decision.admitted)
        assert.lengthOf(admitted, count)
      })
      assert.equal(reads, queries)
    }
  })

  test('sees the uncommitted writes of the supplied transaction', async ({ assert }) => {
    const person = await insertUser(kit)
    await writeAdmissionRow(kit, person.id, { requested: true })
    const { admission } = await makeAdmission(kit, approvalOnly)
    await new TransactionManager(kit.db).run(async (trx) => {
      await trx
        .from('account_admissions')
        .where('user_id', person.id)
        .update({ requested_at: null })
      const uncommitted = await makeUsersAdapter(kit.db, kit.hash).create(
        { email: 'uncommitted@example.test', unverifiedEmail: null, password: null },
        trx
      )
      const inside = await admission.evaluateUsers([person.id, uncommitted.id], trx)
      assert.isNull(inside.get(person.id)!.record!.requestedAt)
      assert.isNull(inside.get(uncommitted.id)!.record)
      if (testClient() === 'better-sqlite3')
        await assert.rejects(() => admission.evaluateUsers([person.id]), RuntimeException)
    })
  })
})

test.group('list account lookups', (group) => {
  const kit = useAdmissionApp(group)

  test('loads the accounts of a page with one batch lookup', async ({ assert }) => {
    const { adapter, lookups } = batchingUsers(kit)
    const { admission } = await makeAdmission(kit, approvalOnly, { users: adapter })
    const actor = await insertUser(kit)
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    for (let index = 0; index < 5; index++) {
      const person = await insertUser(kit, { email: `person-${index}@example.test` })
      await writeAdmissionRow(kit, person.id, { requested: true })
    }
    const page = await admission.list({ credential: 'trusted', actorId: actor.id })
    assert.lengthOf(page.items, 6)
    // The single lookup is the actor's own.
    assert.deepEqual(lookups, { single: 1, batch: 1 })
  })
})

test.group('withAdmitted', (group) => {
  const kit = useAdmissionApp(group)
  const session = { authentication: { strategy: 'session' as const, guard: 'web' } }

  const renameSelf = (admission: AccountAdmission, userId: UserId, fail?: Error) =>
    admission.withAdmitted({ userId, revision: null }, async ({ account, decision, trx }) => {
      await trx
        .from('account_admissions')
        .where('user_id', account.id)
        .update({ invited_role: 'editor' })
      if (fail) throw fail
      return { id: account.id, decision }
    })
  const storedRole = async (userId: UserId) => {
    const row = await kit.db.from('account_admissions').where('user_id', userId).first()
    return row.invited_role
  }

  test('runs the callback in the gate transaction and commits its writes', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, session)
    const person = await insertUser(kit)
    await writeAdmissionRow(kit, person.id, { invited: true, approval: 'approved' })
    const result = await renameSelf(admission, person.id)
    assert.equal(result.id, person.id)
    assert.isTrue(result.decision.admitted)
    assert.equal(await storedRole(person.id), 'editor')
  })

  test('authenticates, decides and runs the callback in one transaction', async ({ assert }) => {
    const transactions: unknown[] = []
    const users = makeUsersAdapter(kit.db, kit.hash)
    const { admission } = await makeAdmission(kit, approvalOnly, {
      ...session,
      users: {
        ...users,
        findById: (id, trx) => {
          transactions.push(trx)
          return users.findById(id, trx)
        },
      },
    })
    const person = await insertUser(kit)
    admission.decide = async (_user, trx) => {
      transactions.push(trx)
      return { admitted: true, requirements: {} }
    }
    await admission.withAdmitted({ userId: person.id, revision: null }, async ({ trx }) => {
      transactions.push(trx)
    })
    // Account Kit's account read, the gate's own, the decision and the callback.
    assert.isAtLeast(transactions.length, 4)
    assert.isDefined(transactions[0])
    for (const trx of transactions) assert.strictEqual(trx, transactions[0])
  })

  test('rolls back the writes of a callback that throws', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, session)
    const person = await insertUser(kit)
    await writeAdmissionRow(kit, person.id, { invited: true, approval: 'approved' })
    const failure = new Error('domain write refused')
    const caught = await renameSelf(admission, person.id, failure).catch((error) => error)
    assert.strictEqual(caught, failure)
    assert.equal(await storedRole(person.id), 'member')
  })

  test('refuses as require does, without running the callback', async ({ assert }) => {
    const { admission } = await makeAdmission(kit, approvalOnly, session)
    const pending = await insertUser(kit, { email: 'pending@example.test' })
    const inactive = await insertUser(kit, { email: 'inactive@example.test', verified: false })
    await writeAdmissionRow(kit, pending.id, { requested: true })
    await writeAdmissionRow(kit, inactive.id, { approval: 'approved' })
    let runs = 0
    const attempt = (userId: UserId, options?: { active?: boolean }) =>
      admission.withAdmitted({ userId, revision: null }, async () => ++runs, options)

    const refusal = await attempt(pending.id).catch((error) => error)
    assert.instanceOf(refusal, E_ADMISSION_REQUIRED)
    assert.equal(refusal.decision.requirements.approval.status, 'pending')
    await assert.rejects(() => attempt(inactive.id), E_ACCOUNT_KIT_UNVERIFIED_EMAIL)
    await assert.rejects(() => attempt(999_999), E_ACCOUNT_KIT_INVALID_SESSION)
    assert.equal(runs, 0)

    await attempt(inactive.id, { active: false })
    assert.equal(runs, 1)
  })
})
