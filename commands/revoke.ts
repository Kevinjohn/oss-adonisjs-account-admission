import { BaseCommand, args } from '@adonisjs/core/ace'
import { completeOperatorCommand, operatorAdmission, writeResult } from '../src/operator_command.ts'
import type { AdmissionRecord } from '../src/types.ts'

/** Operator revocation: the account keeps signing in but no longer passes the admission gate. */
export default class RevokeAdmission extends BaseCommand {
  static commandName = 'admission:revoke'
  static description = 'Revoke an approved account as an operator'
  static options = { startApp: true }

  @args.string({ description: 'Email address of the account' })
  declare email: string

  result: AdmissionRecord | null = null
  failure: string | null = null

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async run(): Promise<void> {
    const admission = await operatorAdmission(this)
    if (!admission) return
    this.result = await admission.operator.revoke({ email: this.email })
    writeResult(this, {
      result: 'revoked',
      userId: this.result.userId,
      email: this.result.email,
    })
  }

  completed(): boolean {
    return completeOperatorCommand(this)
  }
}
