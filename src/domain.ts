import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { AccountUser, AuthorizationContext, Trx } from '@kevinjohn/adonisjs-account-kit/types'
import { readIsoTimestamp } from '@kevinjohn/adonisjs-account-kit/transaction'
import { E_ADMISSION_APPROVAL_DISABLED } from './errors.ts'
import type { UserBound } from './store.ts'
import type { AdmissionDecision, AdmissionRecord, ResolvedAdmissionConfig } from './types.ts'

// Copies Account Kit 0.17.0's email rules, which Kit does not export;
// tests/admission_kit_limits.spec.ts compares them.
const MAX_RAW_EMAIL_LENGTH = 512

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function isEmailShaped(value: unknown): value is string {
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

function readInvitationEvidence(row: UserBound): AdmissionRecord['invitation'] {
  const recordedAt = readIsoTimestamp(row.invitation_recorded_at)
  if (!recordedAt || typeof row.invited_email !== 'string') return null

  if (row.invitation_source === 'invitation') {
    if (row.invitation_id === null || typeof row.invited_role !== 'string') return null
  } else if (row.invitation_source !== 'operator' || row.invitation_id !== null) return null

  return {
    invitationId: row.invitation_id,
    email: row.invited_email,
    role: row.invited_role,
    recordedAt,
    source: row.invitation_source,
  }
}

function readApprovalEvidence(row: UserBound): AdmissionRecord['approval'] {
  const decidedAt = readIsoTimestamp(row.approval_decided_at)
  if (!row.approval_status || !decidedAt) return null

  const decision = { status: row.approval_status, decidedAt }
  if (row.approval_actor_kind === 'user')
    return { ...decision, actorKind: 'user', actorId: row.approval_actor_id }
  if (row.approval_actor_kind === 'operator' && row.approval_actor_id === null)
    return { ...decision, actorKind: 'operator', actorId: null }
  return null
}

/** Read the same invitation and approval evidence for records and admission checks. */
export function readAdmissionEvidence(
  row: UserBound | null
): Pick<AdmissionRecord, 'requestedAt' | 'invitation' | 'approval'> {
  if (!row) return { requestedAt: null, invitation: null, approval: null }
  return {
    requestedAt: readIsoTimestamp(row.requested_at),
    invitation: readInvitationEvidence(row),
    approval: readApprovalEvidence(row),
  }
}

/** Every enabled requirement against the stored state. Nothing is cached. */
export function evaluateAdmission(
  config: ResolvedAdmissionConfig,
  user: AccountUser,
  row: UserBound | null
): AdmissionDecision {
  const { invitation, approval, requestedAt } = readAdmissionEvidence(row)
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
  if (config.invitation?.required) requirements.invitation = { met: invitation !== null }
  if (config.approval) {
    const status = approval?.status ?? 'pending'
    requirements.approval = {
      met: status === 'approved',
      status,
      requested: requestedAt !== null,
    }
  }
  const enabled = Object.values(requirements)
  return {
    admitted: enabled.length > 0 && enabled.every((requirement) => requirement.met),
    requirements,
  }
}

const MAX_SCOPE_LENGTH = 255

/**
 * Validate an optional opaque authorization scope. Omitted stays `undefined`; `null` and non-empty
 * strings up to 255 UTF-16 code units pass through to `AuthorizationContext.scope`.
 */
export function validateScope(value: unknown, onInvalid: () => Error): string | null | undefined {
  if (value === undefined || value === null) return value
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_SCOPE_LENGTH)
    throw onInvalid()
  return value
}

/** Build a frozen `AuthorizationContext` passed to approval authorization callbacks. */
export function authorizationContext(
  trx: Trx,
  scope: string | null | undefined
): AuthorizationContext & { trx: Trx } {
  return Object.freeze(scope === undefined ? { trx } : { trx, scope })
}

/** Read the enabled approval rules before any approval operation. */
export function requireApproval(
  config: ResolvedAdmissionConfig
): NonNullable<ResolvedAdmissionConfig['approval']> {
  if (!config.approval) throw new E_ADMISSION_APPROVAL_DISABLED()
  return config.approval
}
