import { RuntimeException } from '@adonisjs/core/exceptions'
import { AdmissionFakeScope } from './admission_fake_scope.ts'
import type { AccountAdmission } from './service.ts'
import type { AdmissionFake, AdmissionOverrides } from './types.ts'

/** Holds the active scoped test overrides for one application's Account Admission service. */
export class AdmissionFakes {
  #overrides?: AdmissionOverrides

  wrap(service: AccountAdmission): AccountAdmission {
    return new Proxy(service, {
      get: (target, key) => {
        if (this.#overrides && Object.hasOwn(this.#overrides, key)) {
          return this.#overrides[key as keyof AdmissionOverrides]
        }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }

  install(overrides: AdmissionOverrides): AdmissionFake {
    if (this.#overrides) {
      throw new RuntimeException(
        'Account Admission already has an active test fake for this application'
      )
    }
    const installed = { ...overrides }
    this.#overrides = installed
    return new AdmissionFakeScope(() => {
      if (this.#overrides === installed) this.#overrides = undefined
    })
  }
}
