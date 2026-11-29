import { BaseCommand, args } from '@adonisjs/core/ace'
import { completeOperatorCommand, operatorAdmission, writeResult } from '../src/operator_command.ts'
import type { AdmissionRecord } from '../src/types.ts'

/** Operator approval: the first administrator, or recovery of a locked-out one. */
export default class ApproveAdmission extends BaseCommand {
  static commandName = 'admission:approve'
  static description = 'Approve an account as an operator, for the first administrator or recovery'
  static options = { startApp: true }

  @args.string({ description: 'Email address of the account' })
  declare email: string

  result: AdmissionRecord | null = null
  failure: string | null = null

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async run(): Promise<void> {
    const admission = await operatorAdmission(this)
    if (!admission) return
    this.result = await admission.operator.approve({ email: this.email })
    writeResult(this, {
      result: 'approved',
      userId: this.result.userId,
      email: this.result.email,
    })
  }

  completed(): boolean {
    return completeOperatorCommand(this)
  }
}
