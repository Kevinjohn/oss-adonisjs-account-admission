import { RuntimeException } from '@adonisjs/core/exceptions'
import { AdmissionFakeScope } from './admission_fake_scope.ts'
import { createAdmissionProxy, type AccountAdmission } from './service.ts'
import type { AdmissionFake, AdmissionOverrides } from './types.ts'

type FakeState = { state: 'idle' } | { state: 'installed'; overrides: AdmissionOverrides }

/** Holds the active scoped test overrides for one application's Account Admission service. */
export class AdmissionFakes {
  #fake: FakeState = { state: 'idle' }

  wrap(service: AccountAdmission): AccountAdmission {
    return createAdmissionProxy(service, {
      get: (target, key, receiver) => {
        if (this.#fake.state === 'installed' && Object.hasOwn(this.#fake.overrides, key)) {
          const override = this.#fake.overrides[key as keyof AdmissionOverrides]
          if (override !== undefined) return override
        }
        const value = Reflect.get(target, key, receiver)
        return typeof value === 'function' ? value.bind(receiver) : value
      },
    })
  }

  install(overrides: AdmissionOverrides): AdmissionFake {
    if (this.#fake.state === 'installed') {
      throw new RuntimeException(
        'Account Admission already has an active test fake for this application'
      )
    }
    this.#fake = { state: 'installed', overrides: { ...overrides } }
    return new AdmissionFakeScope(() => {
      this.#fake = { state: 'idle' }
    })
  }
}
