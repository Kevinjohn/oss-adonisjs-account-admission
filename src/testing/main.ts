/** @module Account Admission testing */
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import { AdmissionFakes } from '../admission_fakes.ts'
import type { AdmissionFake, AdmissionOverrides } from '../types.ts'

export type { AdmissionFake, AdmissionOverrides }

/**
 * Replaces selected Account Admission members for one test scope and restores the configured
 * service when the returned handle is disposed or `restore()` is called. Other members read
 * `kit` and `decide` through the service, so overriding them changes those members too.
 *
 * @example
 * ```ts
 * import app from '@adonisjs/core/services/app'
 * import { fakeAdmission } from '@kevinjohn/adonisjs-account-admission/testing'
 *
 * using fake = await fakeAdmission(app, {
 *   isAdmitted: async () => false,
 * })
 * ```
 *
 * @throws {InvalidArgumentsException} If a service member is on `overrides` only through its
 * prototype or as a non-enumerable property; the fake would not apply it.
 */
export async function fakeAdmission(
  app: ApplicationService,
  overrides: AdmissionOverrides
): Promise<AdmissionFake> {
  if (!app.container.hasBinding(AdmissionFakes)) {
    throw new RuntimeException(
      'Register the Account Admission provider before installing a test fake'
    )
  }
  const fakes = await app.container.make(AdmissionFakes)
  return fakes.install(overrides)
}
