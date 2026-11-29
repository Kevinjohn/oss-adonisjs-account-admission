import type { TestApp } from './app.ts'

const dataTables = [
  'account_admissions',
  'social_handoff_codes',
  'social_sensitive_proofs',
  'social_transactions',
  'social_identities',
  'password_reset_tokens',
  'email_verification_tokens',
  'login_link_tokens',
  'account_sessions',
  'account_invitations',
  'auth_access_tokens',
  'users',
]

/** Empty every table and restart id sequences without touching the schema. */
export async function clearRows(kit: TestApp): Promise<void> {
  if (kit.db.connection().dialect.name !== 'better-sqlite3') {
    await kit.db.rawQuery(`truncate ${dataTables.join(', ')} restart identity cascade`)
    return
  }
  for (const table of dataTables) await kit.db.from(table).delete()
  await kit.db.rawQuery(
    `delete from sqlite_sequence where name in (${dataTables.map(() => '?').join(', ')})`,
    dataTables
  )
}
