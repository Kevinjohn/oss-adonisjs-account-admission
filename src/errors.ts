import { Exception } from '@adonisjs/core/exceptions'
import type { AdmissionConflictReason, AdmissionDecision } from './types.ts'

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
    message: string
  ) {
    super(message)
  }
}

class AdmissionForbiddenException extends AdmissionException {
  static code = 'E_ADMISSION_FORBIDDEN'
  static status = 403
  static message = 'Access denied'
}

class AdmissionPostCommitException extends AdmissionException {
  static code = 'E_ADMISSION_POST_COMMIT'
  static status = 500
  static message = 'Admission change committed but a follow-up failed'

  readonly committed = true
}

/** Base exception for admission-domain errors. */
export const E_ADMISSION = AdmissionException
/** The account needs to meet the requirements in `.decision`. */
export const E_ADMISSION_REQUIRED = AdmissionRequiredException
/** The current admission state conflicts with the attempted change. */
export const E_ADMISSION_CONFLICT = AdmissionConflictException
/** The actor cannot decide or list admissions. */
export const E_ADMISSION_FORBIDDEN = AdmissionForbiddenException
/** The operation committed before a follow-up failed. */
export const E_ADMISSION_POST_COMMIT = AdmissionPostCommitException
