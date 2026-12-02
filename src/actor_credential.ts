import type { Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { E_ADMISSION_FORBIDDEN } from './errors.ts'
import type { AdmissionActorInput } from './types.ts'

/** Capture credential inputs at entry for verification after acquiring the account locks. */
export function captureActorCredential(input: AdmissionActorInput) {
  const { actorId, credential, current } = input
  return {
    actorId,
    async verifyActorCredential(trx: Trx): Promise<void> {
      if (credential === 'trusted' && current === undefined) return
      if (credential !== 'live' || typeof current !== 'function') throw new E_ADMISSION_FORBIDDEN()
      const userId = await current.call(input, { actorId, trx })
      if (
        (typeof userId !== 'number' && typeof userId !== 'string') ||
        String(userId) !== String(actorId)
      )
        throw new E_ADMISSION_FORBIDDEN()
    },
  }
}
