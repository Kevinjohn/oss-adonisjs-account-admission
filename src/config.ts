import { configProvider } from '@adonisjs/core'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import { isDomainName } from './domain.ts'
import type { AdmissionConfig, AdmissionGuard, ResolvedAdmissionConfig } from './types.ts'

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message: string): never {
  throw new InvalidArgumentsException(`admission: ${message}`)
}

/** Validate the rules and resolve the optional guard with the application. */
export async function resolveAdmissionConfig(
  config: AdmissionConfig,
  app: ApplicationService
): Promise<ResolvedAdmissionConfig> {
  if (!isObject(config)) fail('config must be an object')
  if ('domain' in config) fail('rename the legacy "domain" configuration key to "domains"')
  const { domains, invitation, approval, onEvent, guard } = config

  let resolvedDomain: ResolvedAdmissionConfig['domain'] = null
  if (domains !== undefined) {
    if (!isObject(domains)) fail('domains must be an object')
    if (!Array.isArray(domains.allowed) || domains.allowed.length === 0)
      fail('domains.allowed must be a non-empty array')
    for (const entry of domains.allowed)
      if (!isDomainName(entry))
        fail(`domains.allowed entry ${JSON.stringify(entry)} must be a lowercase ASCII domain`)
    if (domains.includeSubdomains !== undefined && typeof domains.includeSubdomains !== 'boolean')
      fail('domains.includeSubdomains must be a boolean')
    resolvedDomain = {
      allowed: Object.freeze([...domains.allowed]),
      includeSubdomains: domains.includeSubdomains ?? false,
    }
  }

  if (
    invitation !== undefined &&
    (!isObject(invitation) || typeof invitation.required !== 'boolean')
  )
    fail('invitation must be { required: boolean }; omit it to disable')
  const resolvedInvitation: ResolvedAdmissionConfig['invitation'] =
    invitation === undefined ? null : { required: invitation.required }

  if (domains === undefined && resolvedInvitation?.required !== true && approval === undefined)
    fail(
      'config needs at least one requirement: domains, invitation: { required: true } or approval'
    )

  let resolvedApproval: ResolvedAdmissionConfig['approval'] = null
  if (approval !== undefined) {
    if (!isObject(approval) || approval.required !== true)
      fail('approval must have required: true; omit it to disable')
    const authorize = approval.authorize
    if (!isObject(authorize)) fail('approval.authorize must be an object')
    if (typeof authorize.decide !== 'function' || typeof authorize.list !== 'function')
      fail('approval.authorize.decide and approval.authorize.list must both be functions')
    if (authorize.filterList !== undefined && typeof authorize.filterList !== 'function')
      fail('approval.authorize.filterList must be a function')
    resolvedApproval = {
      authorize: Object.freeze({
        decide: authorize.decide,
        list: authorize.list,
        ...(authorize.filterList === undefined ? {} : { filterList: authorize.filterList }),
      }),
    }
  }

  if (onEvent !== undefined && typeof onEvent !== 'function') fail('onEvent must be a function')
  let resolvedGuard: AdmissionGuard | undefined
  if (guard !== undefined) {
    if (typeof guard !== 'function') fail('guard must be a factory')
    const candidate = await guard(app)
    if (
      !isObject(candidate) ||
      typeof candidate.name !== 'string' ||
      !candidate.name ||
      (candidate.strategy !== 'session' && candidate.strategy !== 'access_tokens') ||
      typeof candidate.current !== 'function'
    )
      fail('guard factory must return a named session or access_tokens guard with current(context)')
    resolvedGuard = candidate
  }

  return {
    domain: resolvedDomain,
    invitation: resolvedInvitation,
    approval: resolvedApproval,
    ...(onEvent === undefined ? {} : { onEvent }),
    ...(resolvedGuard === undefined ? {} : { guard: resolvedGuard }),
  }
}

/**
 * Define static or application-aware rules for admission. The provider resolves them at boot.
 *
 * @remarks Use this configuration to allow confirmed addresses on selected domains.
 * @example
 * ```ts
 * import { defineConfig } from '@kevinjohn/adonisjs-account-admission'
 *
 * export default defineConfig({ domains: { allowed: ['example.com'] } })
 * ```
 */
export function defineConfig(
  config:
    AdmissionConfig | ((app: ApplicationService) => AdmissionConfig | Promise<AdmissionConfig>)
) {
  return configProvider.create(async (app) =>
    resolveAdmissionConfig(typeof config === 'function' ? await config(app) : config, app)
  )
}
