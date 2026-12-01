import type { Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { E_ADMISSION_FORBIDDEN } from './errors.ts'
import type { AdmissionActorInput } from './types.ts'

/** Revalidate the caller's credential after acquiring the operation's account locks. */
export async function verifyActorCredential(
  { actorId, credential, current }: Pick<AdmissionActorInput, 'actorId' | 'credential' | 'current'>,
  trx: Trx
): Promise<void> {
  if (credential === 'trusted' && current === undefined) return
  if (credential !== 'live' || typeof current !== 'function') throw new E_ADMISSION_FORBIDDEN()
  const userId = await current({ actorId, trx })
  if (
    (typeof userId !== 'number' && typeof userId !== 'string') ||
    String(userId) !== String(actorId)
  )
    throw new E_ADMISSION_FORBIDDEN()
}
