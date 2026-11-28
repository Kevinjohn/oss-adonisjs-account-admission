import { configProvider } from '@adonisjs/core'
import { AccountKit, defineConfig } from '@kevinjohn/adonisjs-account-kit'
import type { AccountKitConfig, ResolvedConfig } from '@kevinjohn/adonisjs-account-kit/types'
import type { TestApp } from './app.ts'
import { makeConfig } from './account_kit_config.ts'
import { makeNotify } from './notifications.ts'
import { makeUsersAdapter } from './users_adapter.ts'

/** A service over the database adapter with its own notification recorder. */
export async function makeService(kit: TestApp, overrides: Partial<AccountKitConfig> = {}) {
  const recorder = makeNotify()
  const { users = makeUsersAdapter(kit.db, kit.hash), ...rest } = overrides
  const config = await configProvider.resolve<ResolvedConfig>(
    kit.app,
    defineConfig(makeConfig({ users, notify: recorder.notify, ...rest }))
  )
  if (!config) throw new Error('Account Kit test configuration did not resolve')
  const account = new AccountKit({ config, db: kit.db, limiter: kit.limiter })
  return { account, recorder, config, users }
}
