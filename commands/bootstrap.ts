import { BaseCommand, args, flags } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import {
  completeOperatorCommand,
  operatorAdmission,
  writeBootstrapResult,
  writeResult,
} from '../src/operator_command.ts'

/** First administrator in one step: an operator invitation that lands its account approved. */
export default class BootstrapAdmission extends BaseCommand {
  static commandName = 'admission:bootstrap'
  static description =
    'Invite an address as an operator and approve the account it creates, printing the link'
  static options = { startApp: true }

  @args.string({ description: 'Email address to invite' })
  declare email: string

  @flags.string({
    description: 'Role stored on the invitation',
  })
  declare role?: string

  @flags.boolean({ description: 'Delete the waiting approval for the address instead' })
  declare cancel: boolean

  failure: string | null = null

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async run(): Promise<void> {
    const admission = await operatorAdmission(this)
    if (!admission) return
    if (this.cancel) {
      const cancelled = await admission.operator.cancelBootstrap({ email: this.email })
      writeResult(this, { result: cancelled ? 'cancelled' : 'none', email: this.email })
      return
    }
    if (this.role === undefined)
      throw new InvalidArgumentsException('Pass --role to issue an invitation')
    const result = await admission.operator.bootstrap({ email: this.email, role: this.role })
    writeBootstrapResult(this, result)
  }

  completed(): boolean {
    return completeOperatorCommand(this)
  }
}
