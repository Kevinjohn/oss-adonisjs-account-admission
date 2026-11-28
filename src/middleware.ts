import { RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import type { AdmissionMiddlewareOptions } from './types.ts'

/** Gate application routes using the configured or route-specific Account Kit guard. */
export default class AdmissionMiddleware {
  constructor(private readonly defaults: AdmissionMiddlewareOptions = {}) {}

  /** @throws {AggregateError} If transaction work and cleanup both fail before commit. */
  async handle(
    context: HttpContext,
    next: () => Promise<unknown>,
    options: AdmissionMiddlewareOptions = {}
  ): Promise<unknown> {
    const admission = await context.containerResolver.make('admission')
    const guard = options.guard ?? this.defaults.guard ?? admission.guard
    if (!guard) throw new RuntimeException('admission: configure a guard or pass one to the route')

    admission.kit.authentication.assertGuard(guard)
    const input = await guard.current(context)
    await admission.require(input, { active: options.active ?? this.defaults.active ?? true })
    return next()
  }
}

/** Create a middleware instance for an application-owned route group. */
export function createAdmissionMiddleware(
  options: AdmissionMiddlewareOptions = {}
): AdmissionMiddleware {
  return new AdmissionMiddleware(options)
}
