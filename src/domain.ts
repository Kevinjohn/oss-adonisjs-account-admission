import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { AccountUser } from '@kevinjohn/adonisjs-account-kit/types'
import type { AdmissionRow } from './store.ts'
import type { AdmissionDecision, ResolvedAdmissionConfig } from './types.ts'

const MAX_RAW_EMAIL_LENGTH = 512

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function isEmailShaped(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_RAW_EMAIL_LENGTH) return false

  const email = normalizeEmail(value)
  if (email.length < 3 || email.length > 254 || /\s/.test(email)) return false

  const at = email.indexOf('@')
  return at > 0 && at < email.length - 1 && at === email.lastIndexOf('@')
}

/** Validate and normalize an address supplied to an admission operator action. */
export function requireEmail(value: unknown): string {
  if (!isEmailShaped(value)) throw new InvalidArgumentsException('Invalid email')
  return normalizeEmail(value)
}

const label = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

/**
 * A lowercase ASCII domain of at least two labels, each at most 63 characters, at most 253 in all.
 * Rejects wildcards, `@`, leading or trailing dots and anything non-ASCII.
 */
export function isDomainName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253) return false
  const labels = value.split('.')
  return labels.length >= 2 && labels.every((part) => part.length <= 63 && label.test(part))
}

/**
 * The part after the `@` of a well-formed address, or null. No IDN conversion: a Unicode domain is
 * returned as stored and never matches an allowed entry.
 */
export function extractEmailDomain(email: string): string | null {
  if (!isEmailShaped(email)) return null
  const normalized = normalizeEmail(email)
  return normalized.slice(normalized.indexOf('@') + 1)
}

/** Whether `domain` equals an allowed entry or, with `includeSubdomains`, is under one. */
export function isDomainAllowed(
  domain: string,
  rule: { allowed: readonly string[]; includeSubdomains: boolean }
): boolean {
  if (!isDomainName(domain)) return false
  return rule.allowed.some(
    (entry) => domain === entry || (rule.includeSubdomains && domain.endsWith('.' + entry))
  )
}

/** Every enabled requirement against the stored state. Nothing is cached. */
export function evaluateAdmission(
  config: ResolvedAdmissionConfig,
  user: AccountUser,
  row: AdmissionRow | null
): AdmissionDecision {
  const requirements: AdmissionDecision['requirements'] = {}
  if (config.domain) {
    if (user.emailVerifiedAt === null || user.unverifiedEmail === user.email)
      requirements.domain = { met: false, reason: 'unverified' }
    else {
      const domain = extractEmailDomain(user.email)
      requirements.domain =
        domain !== null && isDomainAllowed(domain, config.domain)
          ? { met: true }
          : { met: false, reason: 'not_allowed' }
    }
  }
  if (config.invitation?.required)
    requirements.invitation = { met: Boolean(row && row.invitation_recorded_at !== null) }
  if (config.approval) {
    const status = row?.approval_status ?? 'pending'
    requirements.approval = {
      met: status === 'approved',
      status,
      requested: Boolean(row && row.requested_at !== null),
    }
  }
  return {
    admitted: Object.values(requirements).every((requirement) => requirement.met),
    requirements,
  }
}

/** Read the enabled approval rules before any approval operation. */
export function requireApproval(
  config: ResolvedAdmissionConfig
): NonNullable<ResolvedAdmissionConfig['approval']> {
  if (!config.approval) throw new InvalidArgumentsException('Admission approval is disabled')
  return config.approval
}
