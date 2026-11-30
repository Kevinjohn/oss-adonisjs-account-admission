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

/** Registers the lazy admission singleton and its class binding. */
export default class AdmissionProvider {
  constructor(protected app: ApplicationService) {}

  register(): void {
    this.app.container.singleton(AdmissionFakes, () => new AdmissionFakes())
    this.app.container.singleton(AccountAdmission, async (resolver) => {
      const config = await configProvider.resolve<ResolvedAdmissionConfig>(
        this.app,
        this.app.config.get<ReturnType<typeof defineConfig> | undefined>('admission')
      )
      if (!config)
        throw new RuntimeException(
          'config/admission.ts must export the result of defineConfig(...)'
        )
      // Account Kit's container binding is already proxy-wrapped for scoped test fakes,
      // so an active Account Kit fake reaches this service automatically.
      const kit = await resolver.make(AccountKit)
      const db = await resolver.make('lucid.db')
      const fakes = await resolver.make(AdmissionFakes)
      return fakes.wrap(new AccountAdmission({ kit, db, config }))
    })
    this.app.container.alias('admission', AccountAdmission)
  }
}
