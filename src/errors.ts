import { Exception, InvalidArgumentsException } from '@adonisjs/core/exceptions'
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

class AdmissionException extends Exception {
  static code = 'E_ADMISSION'
  static status = 500

  constructor(message?: string, options?: { cause?: unknown }) {
    super(message, options)
  }
}

class AdmissionRequiredException extends AdmissionException {
  static code = 'E_ADMISSION_REQUIRED'
  static status = 403
  static message = 'Admission is required'

  constructor(readonly decision: AdmissionDecision) {
    super()
  }
}

class AdmissionConflictException extends AdmissionException {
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

class AdmissionForbiddenException extends AdmissionException {
  static code = 'E_ADMISSION_FORBIDDEN'
  static status = 403
  static message = 'Access denied'
}

class AdmissionUserNotFoundException extends AdmissionException {
  static code = 'E_ADMISSION_USER_NOT_FOUND'
  static status = 404
  static message = 'User not found'
}

class AdmissionUnknownActorException extends AdmissionException {
  static code = 'E_ADMISSION_UNKNOWN_ACTOR'
  static status = 422
  static message = 'Unknown actor'
}

class AdmissionInvalidListQueryException extends AdmissionException {
  static code = 'E_ADMISSION_INVALID_LIST_QUERY'
  static status = 422
  static message = 'Invalid admission list query'
}

class AdmissionInvitationDisabledException extends InvalidArgumentsException {
  static code = 'E_ADMISSION_INVITATION_DISABLED'
  static message =
    'This installation does not use invitation evidence. Enable invitation in config/admission.ts, or run admission:approve when approval is enabled.'

  constructor() {
    super(AdmissionInvitationDisabledException.message)
  }
}

class AdmissionApprovalDisabledException extends InvalidArgumentsException {
  static status = 500
  static message = 'Admission approval is disabled'

  constructor() {
    super(AdmissionApprovalDisabledException.message)
  }
}

/** Keeps Account Kit's code and status so Kit handlers and `instanceof` checks still match. */
class AdmissionInvalidSessionException extends E_ACCOUNT_KIT_INVALID_SESSION {}

/** Keeps Account Kit's code and status so Kit handlers and `instanceof` checks still match. */
class AdmissionUnverifiedEmailException extends E_ACCOUNT_KIT_UNVERIFIED_EMAIL {}

class AdmissionPostCommitException extends AdmissionException {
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
/** The current admission state conflicts with the attempted change. */
export const E_ADMISSION_CONFLICT = AdmissionConflictException
/** The actor cannot decide or list admissions. */
export const E_ADMISSION_FORBIDDEN = AdmissionForbiddenException
/** The requested subject account does not exist. */
export const E_ADMISSION_USER_NOT_FOUND = AdmissionUserNotFoundException
/** The deciding or listing actor does not exist. */
export const E_ADMISSION_UNKNOWN_ACTOR = AdmissionUnknownActorException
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
