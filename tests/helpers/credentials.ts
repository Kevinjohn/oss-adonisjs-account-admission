import type { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import type { AccountUser } from '@kevinjohn/adonisjs-account-kit/types'
import { tokenFrom, type makeNotify } from './fakes.ts'

export async function issueEmailChange(
  account: AccountKit,
  user: AccountUser,
  recorder: ReturnType<typeof makeNotify>,
  newEmail: string
) {
  await account.emailPasswordManagement.requestEmailChange({
    actorId: user.id,
    currentPassword: 'oldPassword123',
    newEmail,
  })
  const call = recorder.calls.at(-1)!
  if (
    call.method !== 'emailChangeProvision' ||
    (call.args[0] as AccountUser).id !== user.id ||
    call.args[1] !== newEmail
  ) {
    throw new Error('Unexpected email-change notification')
  }
  return tokenFrom(call.args[2])
}
