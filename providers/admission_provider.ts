import { configProvider } from '@adonisjs/core'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import { AdmissionFakes } from '../src/admission_fakes.ts'
import type { defineConfig } from '../src/config.ts'
import { AccountAdmission } from '../src/service.ts'
import type { ResolvedAdmissionConfig } from '../src/types.ts'

declare module '@adonisjs/core/types' {
  interface ContainerBindings {
    admission: AccountAdmission
  }
}

/** Registers the lazy admission singleton and validates its configuration during boot. */
export default class AdmissionProvider {
  #configuration?: Promise<ResolvedAdmissionConfig>

  constructor(protected app: ApplicationService) {}

  /** Register the lazy admission service and the scoped fake registry. */
  register(): void {
    this.app.container.singleton(AdmissionFakes, () => new AdmissionFakes())
    this.app.container.singleton(AccountAdmission, async (resolver) => {
      const config = await this.#resolveConfiguration()
      // Account Kit's container binding is already proxy-wrapped for scoped test fakes,
      // so an active Account Kit fake reaches this service automatically.
      const kit = await resolver.make(AccountKit)
      const db = await resolver.make('lucid.db')
      const fakes = await resolver.make(AdmissionFakes)
      return fakes.wrap(new AccountAdmission({ kit, db, config }))
    })
    this.app.container.alias('admission', AccountAdmission)
  }

  /** Resolve and validate admission configuration during application boot. */
  async boot(): Promise<void> {
    await this.#resolveConfiguration()
  }

  #resolveConfiguration(): Promise<ResolvedAdmissionConfig> {
    return (this.#configuration ??= configProvider
      .resolve<ResolvedAdmissionConfig>(
        this.app,
        this.app.config.get<ReturnType<typeof defineConfig> | undefined>('admission')
      )
      .then((config) => {
        if (!config)
          throw new RuntimeException(
            'config/admission.ts must export the result of defineConfig(...)'
          )
        return config
      }))
  }
}
