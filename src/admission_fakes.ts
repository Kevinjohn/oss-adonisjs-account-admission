import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { AdmissionFakeScope } from './admission_fake_scope.ts'
import { AccountAdmission, createAdmissionProxy } from './service.ts'
import type { AdmissionFake, AdmissionOverrides } from './types.ts'

type FakeState = { state: 'idle' } | { state: 'installed'; overrides: AdmissionOverrides }

const serviceMembers = Reflect.ownKeys(AccountAdmission.prototype).filter(
  (key) => key !== 'constructor'
)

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

  /**
   * Installs a snapshot of the own enumerable `overrides` until the returned handle restores it.
   *
   * @throws {InvalidArgumentsException} If a service member is reachable on `overrides` but is not
   * an own enumerable property, which the snapshot would drop.
   */
  install(overrides: AdmissionOverrides): AdmissionFake {
    if (this.#fake.state === 'installed') {
      throw new RuntimeException(
        'Account Admission already has an active test fake for this application'
      )
    }
    const dropped = serviceMembers.find(
      (key) => key in overrides && !Object.prototype.propertyIsEnumerable.call(overrides, key)
    )
    if (dropped !== undefined)
      throw new InvalidArgumentsException(
        `Account Admission fake override ${String(dropped)} must be an own enumerable property`
      )
    this.#fake = { state: 'installed', overrides: { ...overrides } }
    return new AdmissionFakeScope(() => {
      this.#fake = { state: 'idle' }
    })
  }
}
