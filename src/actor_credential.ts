import type { Trx, UserId } from '@kevinjohn/adonisjs-account-kit/types'
import { E_ADMISSION_FORBIDDEN } from './errors.ts'
import type { AdmissionActorInput } from './types.ts'

/** Revalidate the caller's credential after acquiring the operation's account locks. */
export async function verifyActorCredential(
  actorId: UserId,
  current: AdmissionActorInput['current'],
  trx: Trx
): Promise<void> {
  if (current === undefined) return
  const userId = await current({ actorId, trx })
  if (
    (typeof userId !== 'number' && typeof userId !== 'string') ||
    String(userId) !== String(actorId)
  )
    throw new E_ADMISSION_FORBIDDEN()
}
