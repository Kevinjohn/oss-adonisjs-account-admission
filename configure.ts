import type Configure from '@adonisjs/core/commands/configure'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { relative } from 'node:path'
import { planAdmissionMigration } from './src/migration_setup.ts'
import { stubsRoot } from './stubs/main.ts'

const commandPath = '@kevinjohn/adonisjs-account-admission/commands'
const providerPath = '@kevinjohn/adonisjs-account-admission/admission_provider'

/** Assembler compares command text verbatim. Accept existing registrations with either quote style. */
async function hasCommand(source: string): Promise<boolean> {
  const ts = await import('typescript')
  const file = ts.createSourceFile('adonisrc.ts', source, ts.ScriptTarget.Latest)
  const config = file.statements.find(ts.isExportAssignment)?.expression
  const options =
    config &&
    ts.isCallExpression(config) &&
    ts.isIdentifier(config.expression) &&
    config.expression.text === 'defineConfig' &&
    config.arguments[0]
  if (!options || !ts.isObjectLiteralExpression(options))
    throw new InvalidArgumentsException('adonisrc.ts must pass an object literal to defineConfig')
  const getList = (name: string) => {
    const property = options.properties.find(
      (entry) =>
        entry.name &&
        (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) &&
        entry.name.text === name
    )
    if (!property) return []
    if (!ts.isPropertyAssignment(property) || !ts.isArrayLiteralExpression(property.initializer))
      throw new InvalidArgumentsException(`adonisrc.ts ${name} must be an array literal`)
    return property.initializer.elements
  }
  getList('providers')
  return getList('commands').some((entry) => {
    if (!ts.isArrowFunction(entry) || !ts.isCallExpression(entry.body)) return false
    const [specifier] = entry.body.arguments
    return (
      entry.body.expression.kind === ts.SyntaxKind.ImportKeyword &&
      specifier &&
      ts.isStringLiteral(specifier) &&
      specifier.text === commandPath
    )
  })
}

/**
 * Installs the admission migration, configuration, provider and Ace commands.
 * Existing configuration and migration files are preserved, including the Account Kit migration.
 */
export async function configure(command: Configure): Promise<void> {
  const root = command.app.makePath()
  const codemods = await command.createCodemods()
  codemods.overwriteExisting = false

  let migration: Awaited<ReturnType<typeof planAdmissionMigration>>
  let commandRegistered: boolean
  try {
    migration = await planAdmissionMigration(
      root,
      relative(root, command.app.configPath('database.ts')),
      command.app.migrationsPath(),
      command.parsedFlags
    )
    const project = await codemods.getTsMorphProject()
    if (!project)
      throw new RuntimeException('Install @adonisjs/assembler to register admission in adonisrc.ts')
    const rc = project.getSourceFile(command.app.makePath('adonisrc.ts'))
    if (!rc || project.getProgram().getSyntacticDiagnostics(rc).length)
      throw new InvalidArgumentsException('adonisrc.ts must contain valid TypeScript')
    commandRegistered = await hasCommand(rc.getFullText())
  } catch (error) {
    if (!(error instanceof InvalidArgumentsException || error instanceof RuntimeException))
      throw error
    command.logger.logError(`${error.message}. Nothing was written.`)
    command.exitCode = 1
    return
  }

  await codemods.makeUsingStub(stubsRoot, 'config/admission.stub', {})
  if (migration.alreadyWritten) command.logger.info(`Skipped ${migration.destination}`)
  else
    await codemods.makeUsingStub(stubsRoot, 'make/migration/create_account_admissions.stub', {
      migration: migration.template,
    })
  await codemods.updateRcFile((rc) => {
    rc.addProvider(providerPath)
    if (!commandRegistered) rc.addCommand(commandPath)
  })
  command.logger.info(
    'Set your admission rules in config/admission.ts, then run node ace migration:run'
  )
}
