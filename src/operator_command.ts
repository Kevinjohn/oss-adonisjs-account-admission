import type { BaseCommand } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import {
  E_ACCOUNT_KIT,
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
} from '@kevinjohn/adonisjs-account-kit/errors'
import type { OperatorInviteResult } from '@kevinjohn/adonisjs-account-kit/types'
import type { AccountAdmission } from './service.ts'
import {
  E_ADMISSION,
  E_ADMISSION_APPROVAL_DISABLED,
  E_ADMISSION_CONFLICT,
  E_ADMISSION_INVITATION_DISABLED,
} from './errors.ts'

type OperatorCommand = BaseCommand & { failure: string | null }

/** Resolve the registered service before printing any result. */
export async function operatorAdmission(
  command: OperatorCommand
): Promise<AccountAdmission | null> {
  if (command.app.container.hasBinding('admission')) return command.app.container.make('admission')
  command.logger.error(
    'Admission is not installed. Run node ace configure @kevinjohn/adonisjs-account-admission'
  )
  command.exitCode = 1
  command.failure = 'E_ADMISSION_OPERATOR'
  return null
}

/** Write one machine-readable result on stdout. */
export function writeResult(command: BaseCommand, value: Record<string, unknown>): void {
  command.logger.log(JSON.stringify(value))
}

const failureMessages: Record<string, string> = {
  E_ADMISSION_USER_NOT_FOUND: 'User not found',
  E_ADMISSION_INVITATION_DISABLED: E_ADMISSION_INVITATION_DISABLED.message,
  E_ADMISSION_POST_COMMIT: 'The change committed but a follow-up failed',
  E_ACCOUNT_KIT_CAPABILITY_DISABLED: 'Check that the required capability is enabled',
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED: 'An account already uses that email address',
  E_ACCOUNT_KIT_INVALID_INPUT: 'Check the command arguments and options',
  E_INVALID_ARGUMENTS_EXCEPTION: 'Check the command arguments and options',
}

/** One stderr line built only from package-authored text and the error's class name. */
function failureLine(error: unknown, code: string): string {
  if (error instanceof E_ADMISSION_APPROVAL_DISABLED)
    return `${code}: Admission approval is disabled in config/admission.ts`
  if (error instanceof E_ADMISSION_CONFLICT) return `${code}: ${error.message}`
  if (Object.hasOwn(failureMessages, code)) return `${code}: ${failureMessages[code]}`
  const name = error instanceof Error ? ` (${error.name})` : ''
  return `${code}: Operator command failed${name}`
}

/**
 * Report an Ace failure once. Only package-authored messages reach stderr: an observer error, a
 * database error or an Account Kit fault can carry a bearer secret such as an invitation link, so
 * any other failure prints its error class name only.
 */
export function completeOperatorCommand(command: OperatorCommand): boolean {
  if ((command.exitCode ?? 0) === 0 || command.failure !== null) return false
  const error: unknown = command.error
  const code =
    error instanceof E_ADMISSION ||
    error instanceof E_ACCOUNT_KIT_CAPABILITY_DISABLED ||
    error instanceof E_ACCOUNT_KIT ||
    error instanceof InvalidArgumentsException
      ? (error.code ?? 'E_ADMISSION_OPERATOR')
      : 'E_ADMISSION_OPERATOR'
  command.logger.error(failureLine(error, code))
  command.failure = code
  return true
}

/**
 * Print the committed invitation and send diagnostics to stderr. Admission cannot see Account
 * Kit's acceptance hook, so the approval is reported as waiting.
 */
export function writeBootstrapResult(command: OperatorCommand, result: OperatorInviteResult): void {
  const { invitation, url, fault } = result
  if (url)
    command.logger.logError(
      command.logger.prepareWarning(
        'The printed link is a bearer secret: anyone holding it can use it until it expires. Share it only over a trusted channel.'
      )
    )
  command.logger.logError(
    command.logger.prepareWarning(
      `The approval attaches when the account accepts this invitation through withInvitationEvidence(); otherwise run admission:approve ${invitation.email}.`
    )
  )
  writeResult(command, {
    result: 'printed',
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    expiresAt: invitation.expiresAt.toISO(),
    approval: 'approved',
    approvalState: 'waiting',
    ...(url ? { url } : {}),
    ...(fault ? { fault } : {}),
  })
  if (fault) {
    command.logger.error('Invitation committed but a follow-up failed')
    command.exitCode = 1
    command.failure = fault.name
  }
}
