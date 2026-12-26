import { RuntimeException } from '@adonisjs/core/exceptions'
import { test } from '@japa/runner'
import type { Trx } from '@kevinjohn/adonisjs-account-kit/types'
import {
  E_ADMISSION_FORBIDDEN,
  E_ADMISSION_INVALID_LIST_QUERY,
  E_ADMISSION_UNKNOWN_ACTOR,
} from '../src/errors.ts'
import type { AdmissionRecord } from '../src/types.ts'
import { useAdmissionApp } from './helpers/admission_schema.ts'
import { allowDecisions, makeAdmission, writeAdmissionRow } from './helpers/admission.ts'
import { insertUser, makeUsersAdapter } from './helpers/fakes.ts'
import { dbTime } from './helpers/db_time.ts'
import { locksRows } from './helpers/dialect.ts'
import { startWithBackendId, waitForDatabaseLockWait } from './helpers/lock_coordination.ts'

const approvalOnly = { approval: { required: true as const, authorize: allowDecisions } }

test.group('admission listing', (group) => {
  const kit = useAdmissionApp(group)

  async function seed() {
    const actor = await insertUser(kit, { email: 'actor@example.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const people = {
      pending: await insertUser(kit, { email: 'pending@example.test' }),
      silent: await insertUser(kit, { email: 'silent@example.test' }),
      approved: await insertUser(kit, { email: 'approved@example.test' }),
      rejected: await insertUser(kit, { email: 'rejected@example.test' }),
      revoked: await insertUser(kit, { email: 'revoked@example.test' }),
    }
    await writeAdmissionRow(kit, people.pending.id, { requested: true })
    await writeAdmissionRow(kit, people.silent.id, { invited: true })
    await writeAdmissionRow(kit, people.approved.id, { requested: true, approval: 'approved' })
    await writeAdmissionRow(kit, people.rejected.id, { approval: 'rejected' })
    await writeAdmissionRow(kit, people.revoked.id, { approval: 'revoked' })
    return { actor, people }
  }

  test('filters by status; pending means asked and undecided', async ({ assert }) => {
    const { actor, people } = await seed()
    const { admission } = await makeAdmission(kit, approvalOnly)
    const emails = async (status?: 'pending' | 'approved' | 'rejected' | 'revoked') =>
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      (await admission.list({ credential: 'trusted', actorId: actor.id, status })).items.map(
        (item) => item.email
      )
    assert.deepEqual(await emails('pending'), [people.pending.email])
    assert.deepEqual(await emails('approved'), [actor.email, people.approved.email])
    assert.deepEqual(await emails('rejected'), [people.rejected.email])
    assert.deepEqual(await emails('revoked'), [people.revoked.email])
    assert.sameMembers(await emails(), [
      actor.email,
      ...Object.values(people).map((person) => person.email),
    ])
    await assert.rejects(
      () =>
        admission.list({ credential: 'trusted', actorId: actor.id, status: 'archived' as never }),
      E_ADMISSION_INVALID_LIST_QUERY
    )
  })

  test('returns an empty page when no records match the requested status', async ({ assert }) => {
    const actor = await insertUser(kit)
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const { admission } = await makeAdmission(kit, approvalOnly)
    assert.deepEqual(
      await admission.list({ credential: 'trusted', actorId: actor.id, status: 'pending' }),
      {
        items: [],
        nextCursor: null,
      }
    )
  })

  test('pages in creation order with a cursor and rejects a forged cursor', async ({ assert }) => {
    const { actor } = await seed()
    const { admission } = await makeAdmission(kit, approvalOnly)
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await admission.list({
        credential: 'trusted',
        actorId: actor.id,
        limit: 2,
        cursor,
      })
      seen.push(...page.items.map((item) => item.email))
      cursor = page.nextCursor ?? undefined
      pages++
    } while (cursor)
    assert.equal(pages, 3)
    assert.deepEqual(seen, [
      'actor@example.test',
      'pending@example.test',
      'silent@example.test',
      'approved@example.test',
      'rejected@example.test',
      'revoked@example.test',
    ])

    for (const bad of ['nope', Buffer.from('[1,2]').toString('base64url'), 'x'.repeat(600)])
      await assert.rejects(
        () => admission.list({ credential: 'trusted', actorId: actor.id, cursor: bad }),
        E_ADMISSION_INVALID_LIST_QUERY
      )
    for (const limit of [0, 101, 1.5])
      await assert.rejects(
        () => admission.list({ credential: 'trusted', actorId: actor.id, limit }),
        E_ADMISSION_INVALID_LIST_QUERY
      )
    await assert.rejects(
      () => admission.list({ credential: 'trusted', actorId: 999_999 }),
      E_ADMISSION_UNKNOWN_ACTOR
    )
  })

  test('requires authorize.list to return exactly true', async ({ assert }) => {
    const { actor } = await seed()
    const calls: unknown[] = []
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          decide: async () => true,
          list: async (listing) => {
            calls.push(listing.id)
            return 1 as never
          },
        },
      },
    })
    await assert.rejects(
      () => admission.list({ credential: 'trusted', actorId: actor.id }),
      E_ADMISSION_FORBIDDEN
    )
    assert.deepEqual(calls, [actor.id])
    await assert.rejects(
      () => admission.list({ credential: 'trusted', actorId: 999_999 }),
      'Unknown actor'
    )
  })

  test('a revoked or undecided approver cannot list', async ({ assert }) => {
    const { actor } = await seed()
    const { admission } = await makeAdmission(kit, approvalOnly)
    await writeAdmissionRow(kit, actor.id, { approval: 'revoked' })
    await assert.rejects(
      () => admission.list({ credential: 'trusted', actorId: actor.id }),
      E_ADMISSION_FORBIDDEN
    )
    await kit.db.from('account_admissions').where('user_id', actor.id).delete()
    await assert.rejects(
      () => admission.list({ credential: 'trusted', actorId: actor.id }),
      E_ADMISSION_FORBIDDEN
    )
  })

  test('uses the same writer transaction for authorization and all page reads', async ({
    assert,
  }) => {
    const { actor, people } = await seed()
    const users = makeUsersAdapter(kit.db, kit.hash)
    let listingTransaction: Trx | undefined
    let admissionReads = 0
    const { admission } = await makeAdmission(
      kit,
      {
        approval: {
          required: true,
          authorize: {
            ...allowDecisions,
            list: async (_actor, context) => {
              assert.strictEqual(context?.trx, listingTransaction)
              assert.equal(admissionReads, 1)
              return true
            },
          },
        },
      },
      {
        users: {
          ...users,
          findById: async (id, trx) => {
            assert.isTrue(trx?.isTransaction)
            if (!listingTransaction) {
              listingTransaction = trx!
              const from = trx!.from.bind(trx)
              trx!.from = (table) => {
                if (table === 'account_admissions') admissionReads++
                return from(table)
              }
            }
            assert.strictEqual(trx, listingTransaction)
            return users.findById(id, trx)
          },
        },
      }
    )
    const page = await admission.list({
      credential: 'trusted',
      actorId: actor.id,
      status: 'pending',
    })
    assert.deepEqual(
      page.items.map((item) => item.userId),
      [people.pending.id]
    )
    assert.equal(admissionReads, 2)
  })

  if (locksRows) {
    test('waits for the actor lock and denies listing after a concurrent revocation', async ({
      assert,
    }) => {
      const { actor } = await seed()
      let authorizations = 0
      const { account, admission } = await makeAdmission(kit, {
        approval: {
          required: true,
          authorize: {
            ...allowDecisions,
            list: async () => {
              authorizations++
              return true
            },
          },
        },
      })
      const revocation = await kit.db.transaction()
      let listing: Promise<unknown> | undefined
      try {
        await account.users.lock(revocation, actor.id)
        await revocation.from('account_admissions').where('user_id', actor.id).update({
          approval_status: 'revoked',
        })
        const result = await revocation.rawQuery('select pg_backend_pid() as id').exec()
        const tracked = startWithBackendId(kit, () =>
          admission.list({ credential: 'trusted', actorId: actor.id })
        )
        listing = tracked.operation.catch((error: unknown) => error)
        await waitForDatabaseLockWait(
          kit,
          assert,
          await tracked.backendId,
          String(result.rows[0].id)
        )
        await revocation.commit()
        assert.instanceOf(await listing, E_ADMISSION_FORBIDDEN)
        assert.equal(authorizations, 0)
      } finally {
        if (!revocation.isCompleted) await revocation.rollback()
        await listing
      }
    }).timeout(10_000)
  }

  test('pages rows that share a created_at by id', async ({ assert }) => {
    const { actor } = await seed()
    await kit.db
      .from('account_admissions')
      .update({ created_at: dbTime(kit, '2026-01-01T00:00:00Z') })
    const { admission } = await makeAdmission(kit, approvalOnly)
    const first = await admission.list({ credential: 'trusted', actorId: actor.id, limit: 2 })
    assert.isString(first.nextCursor)
    const second = await admission.list({
      credential: 'trusted',
      actorId: actor.id,
      limit: 2,
      cursor: first.nextCursor!,
    })
    assert.lengthOf(second.items, 2)
  })

  test('skips a missing user at the page boundary and keeps the next cursor', async ({
    assert,
  }) => {
    const { actor, people } = await seed()
    const users = makeUsersAdapter(kit.db, kit.hash)
    // A user can disappear between fetching the admission page and resolving the account.
    const { admission } = await makeAdmission(kit, approvalOnly, {
      users: {
        ...users,
        findById: async (id, trx) => (id === people.pending.id ? null : users.findById(id, trx)),
      },
    })

    const first = await admission.list({ credential: 'trusted', actorId: actor.id, limit: 2 })
    assert.deepEqual(
      first.items.map((item) => item.email),
      [actor.email]
    )
    assert.isString(first.nextCursor)
    const second = await admission.list({
      credential: 'trusted',
      actorId: actor.id,
      limit: 2,
      cursor: first.nextCursor!,
    })
    assert.deepEqual(
      second.items.map((item) => item.email),
      [people.silent.email, people.approved.email]
    )
  })

  test('advances across consecutive batches of absent accounts in creation and id order', async ({
    assert,
  }) => {
    const actor = await insertUser(kit, { email: 'oracle@gotham.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const people = []
    for (const name of [
      'batman',
      'nightwing',
      'signal',
      'huntress',
      'spoiler',
      'batwoman',
      'robin',
    ]) {
      const person = await insertUser(kit, { email: `${name}@gotham.test` })
      await writeAdmissionRow(kit, person.id, { requested: true })
      people.push(person)
    }
    await kit.db
      .from('account_admissions')
      .update({ created_at: dbTime(kit, '2026-01-01T00:00:00Z') })
    const users = makeUsersAdapter(kit.db, kit.hash)
    const missing = new Set(people.slice(0, 4).map(({ id }) => id))
    const { admission } = await makeAdmission(kit, approvalOnly, {
      users: {
        ...users,
        findById: (id, trx) => (missing.has(id) ? Promise.resolve(null) : users.findById(id, trx)),
      },
    })
    const query = { credential: 'trusted', actorId: actor.id, status: 'pending', limit: 2 } as const
    const first = await admission.list(query)
    assert.deepEqual(
      first.items.map(({ userId }) => userId),
      [people[4].id, people[5].id]
    )
    assert.isString(first.nextCursor)
    const second = await admission.list({ ...query, cursor: first.nextCursor! })
    assert.deepEqual(
      second.items.map(({ userId }) => userId),
      [people[6].id]
    )
    assert.isNull(second.nextCursor)

    missing.add(people[6].id)
    assert.deepEqual(await admission.list({ ...query, cursor: first.nextCursor! }), {
      items: [],
      nextCursor: null,
    })
  })

  test('bounds the batches one call reads and resumes from its cursor', async ({ assert }) => {
    const actor = await insertUser(kit, { email: 'oracle@gotham.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const people = []
    for (let index = 0; index < 14; index++) {
      const person = await insertUser(kit, { email: `person-${index}@gotham.test` })
      await writeAdmissionRow(kit, person.id, { requested: true })
      people.push(person)
    }
    const users = makeUsersAdapter(kit.db, kit.hash)
    const missing = new Set(people.slice(0, 12).map(({ id }) => id))
    let lookups = 0
    const { admission } = await makeAdmission(kit, approvalOnly, {
      users: {
        ...users,
        findById: (id, trx) => {
          lookups++
          return missing.has(id) ? Promise.resolve(null) : users.findById(id, trx)
        },
      },
    })
    const query = { credential: 'trusted', actorId: actor.id, status: 'pending', limit: 1 } as const
    const first = await admission.list(query)
    assert.deepEqual(first.items, [])
    assert.isString(first.nextCursor)
    // One actor lookup, then at most one per row of the ten batches.
    assert.isAtMost(lookups, 1 + 10 * (query.limit + 1))

    const seen: unknown[] = []
    let cursor: string | null = first.nextCursor
    while (cursor) {
      const page = await admission.list({ ...query, cursor })
      seen.push(...page.items.map(({ userId }) => userId))
      cursor = page.nextCursor
    }
    assert.deepEqual(seen, [people[12].id, people[13].id])
  })

  test('refuses to emit a continuation when the selected cursor timestamp is missing', async ({
    assert,
  }) => {
    const { actor } = await seed()
    const users = makeUsersAdapter(kit.db, kit.hash)
    const { admission } = await makeAdmission(kit, approvalOnly, {
      users: {
        ...users,
        findById: async (id, trx) => {
          if (trx && id === actor.id) {
            const from = trx.from.bind(trx)
            let admissionReads = 0
            trx.from = (table) => {
              const query = from(table)
              // Simulate a driver returning a missing timestamp in the page read.
              if (table === 'account_admissions' && ++admissionReads === 2)
                query.select('id', 'user_id', 'updated_at', trx.raw('null as created_at'))
              return query
            }
          }
          return users.findById(id, trx)
        },
      },
    })
    const error = await admission
      .list({ credential: 'trusted', actorId: actor.id, limit: 1 })
      .catch((caught) => caught)
    assert.instanceOf(error, RuntimeException)
    assert.propertyVal(
      error,
      'message',
      'Cannot paginate admissions with a missing creation timestamp'
    )
  })

  test('forwards scope to authorize.list and authorize.filterList and rejects invalid scopes', async ({
    assert,
  }) => {
    const { actor, people } = await seed()
    const listScopes: Array<string | null | undefined> = []
    const filterCalls: Array<{
      count: number
      scope: string | null | undefined
      hasTrx: boolean
    }> = []
    const allowedByScope = new Map<string, Set<unknown>>([
      ['team-a', new Set([people.pending.id, people.approved.id])],
      ['team-b', new Set([people.rejected.id])],
    ])
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          decide: async () => true,
          list: async (_actor, context) => {
            listScopes.push(context?.scope)
            return context?.scope !== 'denied'
          },
          filterList: async (_actor, records, context) => {
            filterCalls.push({
              count: records.length,
              scope: context?.scope,
              hasTrx: Boolean(context?.trx),
            })
            if (!context?.scope) return records
            const visible = allowedByScope.get(context.scope) ?? new Set()
            return records.filter((record) => visible.has(record.userId))
          },
        },
      },
    })

    for (const badScope of ['', 'x'.repeat(256), 42 as unknown as string])
      await assert.rejects(
        () => admission.list({ credential: 'trusted', actorId: actor.id, scope: badScope }),
        E_ADMISSION_INVALID_LIST_QUERY
      )
    assert.isEmpty(listScopes)

    await assert.rejects(
      () => admission.list({ credential: 'trusted', actorId: actor.id, scope: 'denied' }),
      E_ADMISSION_FORBIDDEN
    )

    const teamA = await admission.list({
      credential: 'trusted',
      actorId: actor.id,
      scope: 'team-a',
    })
    assert.deepEqual(
      teamA.items.map((item) => item.userId),
      [people.pending.id, people.approved.id]
    )
    assert.isNull(teamA.nextCursor)

    const unscopedNull = await admission.list({
      credential: 'trusted',
      actorId: actor.id,
      scope: null,
    })
    assert.isAbove(unscopedNull.items.length, 2)

    const omitted = await admission.list({ credential: 'trusted', actorId: actor.id })
    assert.equal(omitted.items.length, unscopedNull.items.length)

    assert.deepEqual(listScopes, ['denied', 'team-a', null, undefined])
    assert.deepEqual(
      filterCalls.map(({ scope, hasTrx }) => ({ scope, hasTrx })),
      [
        { scope: 'team-a', hasTrx: true },
        { scope: null, hasTrx: true },
        { scope: undefined, hasTrx: true },
      ]
    )
  })

  test('calls the approval policy as methods of the object the application supplied', async ({
    assert,
  }) => {
    const { actor, people } = await seed()
    class ApprovalPolicy {
      readonly #visible = new Set<unknown>([people.pending.id])
      async decide() {
        return this.#visible.size > 0
      }
      async list() {
        return this.decide()
      }
      async filterList(_actor: unknown, records: readonly AdmissionRecord[]) {
        return records.filter((record) => this.#visible.has(record.userId))
      }
    }
    const { admission } = await makeAdmission(kit, {
      approval: { required: true, authorize: new ApprovalPolicy() },
    })
    const query = { credential: 'trusted', actorId: actor.id } as const
    const page = await admission.list(query)
    assert.deepEqual(
      page.items.map((item) => item.userId),
      [people.pending.id]
    )
    await admission.approve({ ...query, userId: people.pending.id })
    const approved = await admission.list({ ...query, status: 'approved' })
    assert.deepEqual(
      approved.items.map((item) => item.userId),
      [people.pending.id]
    )
  })

  test('filterList advances across fully filtered batches, skips empty batches and fails closed on non-array results', async ({
    assert,
  }) => {
    const actor = await insertUser(kit, { email: 'oracle@gotham.test' })
    await writeAdmissionRow(kit, actor.id, { approval: 'approved' })
    const people = []
    for (let index = 0; index < 14; index++) {
      const person = await insertUser(kit, { email: `scoped-${index}@gotham.test` })
      await writeAdmissionRow(kit, person.id, { requested: true })
      people.push(person)
    }

    const visible = new Set([people[12].id, people[13].id])
    let filterCalls = 0
    const { admission } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          ...allowDecisions,
          filterList: async (_actor, records) => {
            filterCalls++
            return records.filter((record) => visible.has(record.userId))
          },
        },
      },
    })

    // Empty result set never invokes filterList.
    const empty = await admission.list({
      credential: 'trusted',
      actorId: actor.id,
      status: 'rejected',
    })
    assert.deepEqual(empty, { items: [], nextCursor: null })
    assert.equal(filterCalls, 0)

    // Ten filtered-out batches stop at MAX_LIST_BATCHES with a continuation cursor.
    const query = { credential: 'trusted', actorId: actor.id, status: 'pending', limit: 1 } as const
    const first = await admission.list(query)
    assert.deepEqual(first.items, [])
    assert.isString(first.nextCursor)
    assert.equal(filterCalls, 10)

    const seen: unknown[] = []
    let cursor: string | null = first.nextCursor
    while (cursor) {
      const page = await admission.list({ ...query, cursor })
      seen.push(...page.items.map(({ userId }) => userId))
      cursor = page.nextCursor
    }
    assert.deepEqual(seen, [people[12].id, people[13].id])

    // A misbehaving filterList that returns a non-array, fabricated, duplicate, or sparse result fails closed.
    const badFilters: Array<NonNullable<Parameters<typeof makeAdmission>[1]>['approval']> = [
      {
        required: true,
        authorize: { ...allowDecisions, filterList: async () => undefined as never },
      },
      {
        required: true,
        authorize: {
          ...allowDecisions,
          filterList: async (_actor, records) => [{ ...records[0], email: 'fake@gotham.test' }],
        },
      },
      {
        required: true,
        authorize: {
          ...allowDecisions,
          filterList: async (_actor, records) => [records[0], records[0]],
        },
      },
      {
        required: true,
        authorize: {
          ...allowDecisions,
          filterList: async () => {
            const sparse: never[] = []
            sparse.length = 1
            return sparse
          },
        },
      },
    ]
    for (const approval of badFilters) {
      const { admission: broken } = await makeAdmission(kit, { approval })
      await assert.rejects(
        () => broken.list({ credential: 'trusted', actorId: actor.id, status: 'pending' }),
        RuntimeException
      )
    }

    // Reversed return order is normalized back to original batch order, and context/views are frozen.
    const { admission: ordered } = await makeAdmission(kit, {
      approval: {
        required: true,
        authorize: {
          decide: async () => true,
          list: async (_actor, context) => {
            assert.isTrue(Object.isFrozen(context))
            return true
          },
          filterList: async (_actor, records, context) => {
            assert.isTrue(Object.isFrozen(context))
            assert.isTrue(Object.isFrozen(records))
            assert.isTrue(Object.isFrozen(records[0]))
            return [...records].reverse()
          },
        },
      },
    })
    const reversed = await ordered.list({
      credential: 'trusted',
      actorId: actor.id,
      status: 'pending',
      limit: 3,
    })
    assert.deepEqual(
      reversed.items.map((item) => item.userId),
      [people[0].id, people[1].id, people[2].id]
    )
  })
})
