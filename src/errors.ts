import { Exception, InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import {
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from '@kevinjohn/adonisjs-account-kit/errors'
import type {
  AdmissionConflictReason,
  AdmissionDecision,
  AdmissionPostCommitCause,
} from './types.ts'

export type { AdmissionPostCommitCause } from './types.ts'

/** The slice of `@adonisjs/i18n`'s translator the error handler uses. */
interface Translator {
  t(key: string, data: Record<string, unknown>, fallback: string): string
}

/** Base exception for admission-domain errors. */
export class AdmissionException extends Exception {
  static code = 'E_ADMISSION'
  static status = 500

  constructor(message?: string, options?: { cause?: unknown }) {
    super(message, options)
  }

  /**
   * Sends the exception's status, `Cache-Control: no-store` and `{ errors: [{ code, message }] }`.
   * The message is `ctx.i18n.t('errors.<code>', {}, <English>)` when `ctx.i18n` exists.
   * `E_ADMISSION_REQUIRED` adds `decision` to the entry and `E_ADMISSION_POST_COMMIT` adds
   * `committed: true`.
   */
  async handle(error: this, ctx: HttpContext): Promise<void> {
    const i18n = (ctx as { i18n?: Translator }).i18n
    const message = i18n ? i18n.t(`errors.${error.code}`, {}, error.message) : error.message
    const details =
      error instanceof AdmissionRequiredException
        ? { decision: error.decision }
        : error instanceof AdmissionPostCommitException
          ? { committed: error.committed }
          : {}
    ctx.response
      .status(error.status)
      .header('Cache-Control', 'no-store')
      .type('json')
      .json({ errors: [{ code: error.code, message, ...details }] })
  }
}

/** The account needs to meet the requirements in `.decision`. */
export class AdmissionRequiredException extends AdmissionException {
  static code = 'E_ADMISSION_REQUIRED'
  static status = 403
  static message = 'Admission is required'

  constructor(readonly decision: AdmissionDecision) {
    super()
  }
}

/** Base of the admission conflicts; `.reason` names which one. */
export class AdmissionConflictException extends AdmissionException {
  static code = 'E_ADMISSION_CONFLICT'
  static status = 409

  constructor(
    readonly reason: AdmissionConflictReason,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options)
  }
}

/** The decision is not allowed from the account's current approval status. */
export class AdmissionInvalidTransitionException extends AdmissionConflictException {
  static code = 'E_ADMISSION_INVALID_TRANSITION'
  static status = 409

  constructor(message: string) {
    super('invalid_transition', message)
  }
}

/** The account already has invitation evidence. */
export class AdmissionInvitationAlreadyRecordedException extends AdmissionConflictException {
  static code = 'E_ADMISSION_INVITATION_ALREADY_RECORDED'
  static status = 409
  static message = 'Invitation evidence is already recorded'

  constructor() {
    super('invitation_already_recorded', AdmissionInvitationAlreadyRecordedException.message)
  }
}

/** The bootstrap approval was replaced or cancelled after its invitation was issued. */
export class AdmissionBootstrapApprovalChangedException extends AdmissionConflictException {
  static code = 'E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED'
  static status = 409
  static message = 'Bootstrap approval was replaced or cancelled. Run bootstrap again.'

  constructor(options?: { cause?: unknown }) {
    super('bootstrap_approval_changed', AdmissionBootstrapApprovalChangedException.message, options)
  }
}

/** The actor cannot decide or list admissions. */
export class AdmissionForbiddenException extends AdmissionException {
  static code = 'E_ADMISSION_FORBIDDEN'
  static status = 403
  static message = 'Access denied'
}

/** The requested subject account does not exist. */
export class AdmissionUserNotFoundException extends AdmissionException {
  static code = 'E_ADMISSION_USER_NOT_FOUND'
  static status = 404
  static message = 'User not found'
}

/** The deciding or listing actor does not exist. */
export class AdmissionUnknownActorException extends AdmissionException {
  static code = 'E_ADMISSION_UNKNOWN_ACTOR'
  static status = 422
  static message = 'Unknown actor'
}

/** A decision input such as `scope` is not valid. */
export class AdmissionInvalidInputException extends AdmissionException {
  static code = 'E_ADMISSION_INVALID_INPUT'
  static status = 422
  static message = 'Invalid admission input'
}

/** A listing filter, limit or cursor is not valid. */
export class AdmissionInvalidListQueryException extends AdmissionException {
  static code = 'E_ADMISSION_INVALID_LIST_QUERY'
  static status = 422
  static message = 'Invalid admission list query'
}

/** The installation did not configure invitation evidence. */
export class AdmissionInvitationDisabledException extends InvalidArgumentsException {
  static code = 'E_ADMISSION_INVITATION_DISABLED'
  static message =
    'This installation does not use invitation evidence. Enable invitation in config/admission.ts, or run admission:approve when approval is enabled.'

  constructor() {
    super(AdmissionInvitationDisabledException.message)
  }
}

/**
 * The installation did not configure approval. Keeps the `E_INVALID_ARGUMENTS_EXCEPTION` code of
 * its parent.
 */
export class AdmissionApprovalDisabledException extends InvalidArgumentsException {
  static status = 500
  static message = 'Admission approval is disabled'

  constructor() {
    super(AdmissionApprovalDisabledException.message)
  }
}

/** Keeps Account Kit's code and status so Kit handlers and `instanceof` checks still match. */
export class AdmissionInvalidSessionException extends E_ACCOUNT_KIT_INVALID_SESSION {}

/** Keeps Account Kit's code and status so Kit handlers and `instanceof` checks still match. */
export class AdmissionUnverifiedEmailException extends E_ACCOUNT_KIT_UNVERIFIED_EMAIL {}

/** The operation committed before a follow-up failed. */
export class AdmissionPostCommitException extends AdmissionException {
  static code = 'E_ADMISSION_POST_COMMIT'
  static status = 500
  static message = 'Admission change committed but a follow-up failed'

  readonly committed = true
  declare readonly cause: AdmissionPostCommitCause

  constructor(cause: AdmissionPostCommitCause) {
    super(undefined, { cause })
  }
}

/** Base exception for admission-domain errors. */
export const E_ADMISSION = AdmissionException
/** The account needs to meet the requirements in `.decision`. */
export const E_ADMISSION_REQUIRED = AdmissionRequiredException
/** Base of the admission conflicts; `.reason` names which one. */
export const E_ADMISSION_CONFLICT = AdmissionConflictException
/** The decision is not allowed from the account's current approval status. */
export const E_ADMISSION_INVALID_TRANSITION = AdmissionInvalidTransitionException
/** The account already has invitation evidence. */
export const E_ADMISSION_INVITATION_ALREADY_RECORDED = AdmissionInvitationAlreadyRecordedException
/** The bootstrap approval was replaced or cancelled after its invitation was issued. */
export const E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED = AdmissionBootstrapApprovalChangedException
/** The actor cannot decide or list admissions. */
export const E_ADMISSION_FORBIDDEN = AdmissionForbiddenException
/** The requested subject account does not exist. */
export const E_ADMISSION_USER_NOT_FOUND = AdmissionUserNotFoundException
/** The deciding or listing actor does not exist. */
export const E_ADMISSION_UNKNOWN_ACTOR = AdmissionUnknownActorException
/** A decision input such as `scope` is not valid. */
export const E_ADMISSION_INVALID_INPUT = AdmissionInvalidInputException
/** A listing filter, limit or cursor is not valid. */
export const E_ADMISSION_INVALID_LIST_QUERY = AdmissionInvalidListQueryException
/** The installation did not configure invitation evidence. */
export const E_ADMISSION_INVITATION_DISABLED = AdmissionInvitationDisabledException
/**
 * The signed-in account no longer exists. An `E_ACCOUNT_KIT_INVALID_SESSION` with that code.
 */
export const E_ADMISSION_INVALID_SESSION = AdmissionInvalidSessionException
/**
 * The account is not active (claimed) in Account Kit. An `E_ACCOUNT_KIT_UNVERIFIED_EMAIL` with that
 * code.
 */
export const E_ADMISSION_UNVERIFIED_EMAIL = AdmissionUnverifiedEmailException
/**
 * The installation did not configure approval. Keeps the `E_INVALID_ARGUMENTS_EXCEPTION` code of
 * its parent.
 */
export const E_ADMISSION_APPROVAL_DISABLED = AdmissionApprovalDisabledException
/** The operation committed before a follow-up failed. */
export const E_ADMISSION_POST_COMMIT = AdmissionPostCommitException
