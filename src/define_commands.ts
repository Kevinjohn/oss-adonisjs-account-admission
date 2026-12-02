import type { BaseCommand } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import type { LoadersContract } from '@adonisjs/core/types/ace'
import type { AdmissionCommandName } from './types_commands.ts'

export type { AdmissionCommandName } from './types_commands.ts'

const commandNames: readonly AdmissionCommandName[] = [
  'admission:approve',
  'admission:bootstrap',
  'admission:grant-invitation',
  'admission:revoke',
]

/**
 * Creates a lazy Ace command loader that omits the selected Admission commands.
 *
 * @throws `InvalidArgumentsException` if an excluded name is unknown or repeated.
 *
 * @example
 * ```ts
 * import { defineCommands } from '@kevinjohn/adonisjs-account-admission/define_commands'
 * import { defineConfig } from '@adonisjs/core/app'
 *
 * export default defineConfig({
 *   commands: [defineCommands({ exclude: ['admission:revoke'] })],
 * })
 * ```
 */
export function defineCommands(
  options: { exclude?: readonly AdmissionCommandName[] } = {}
): () => Promise<LoadersContract<typeof BaseCommand>> {
  const excluded = new Set<string>()
  for (const name of options.exclude ?? []) {
    if (!commandNames.includes(name))
      throw new InvalidArgumentsException(`admission: unknown command ${name} in commands.exclude`)
    if (excluded.has(name))
      throw new InvalidArgumentsException(`admission: repeated command ${name} in commands.exclude`)
    excluded.add(name)
  }

  return async () => {
    const loader = await import('../commands/main.js')
    return {
      async getMetaData() {
        const commands = await loader.getMetaData()
        return commands.filter((command) => !excluded.has(command.commandName))
      },
      getCommand(metaData) {
        return excluded.has(metaData.commandName)
          ? Promise.resolve(null)
          : loader.getCommand(metaData)
      },
    }
  }
}
