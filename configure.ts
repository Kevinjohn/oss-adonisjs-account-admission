import type Configure from '@adonisjs/core/commands/configure'
import type { CodeTransformer } from '@adonisjs/assembler/code_transformer'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { relative } from 'node:path'
import { planAdmissionMigration, readAppFile } from './src/migration_setup.ts'
import { stubsRoot } from './stubs/main.ts'

const commandPath = '@kevinjohn/adonisjs-account-admission/commands'
const providerPath = '@kevinjohn/adonisjs-account-admission/admission_provider'
const middlewarePath = '@kevinjohn/adonisjs-account-admission/middleware/admission'

/** Assembler compares command text verbatim. Accept existing registrations with either quote style. */
async function inspectRc(source: string) {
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
  const getProperty = (name: string) =>
    options.properties.find(
      (entry) =>
        entry.name &&
        (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) &&
        entry.name.text === name
    )
  const getList = (name: string) => {
    const property = getProperty(name)
    if (!property) return []
    if (!ts.isPropertyAssignment(property) || !ts.isArrayLiteralExpression(property.initializer))
      throw new InvalidArgumentsException(`adonisrc.ts ${name} must be an array literal`)
    return property.initializer.elements
  }
  getList('providers')
  const commandRegistered = getList('commands').some((entry) => {
    if (!ts.isArrowFunction(entry) || !ts.isCallExpression(entry.body)) return false
    const [specifier] = entry.body.arguments
    return (
      entry.body.expression.kind === ts.SyntaxKind.ImportKeyword &&
      specifier &&
      ts.isStringLiteral(specifier) &&
      specifier.text === commandPath
    )
  })
  // The Assembler resolves its own start directory from literal adonisrc settings.
  return { commandRegistered, usesDefaultStart: !getProperty('directories') }
}

/** Only edit the starter's exported, literal named middleware collection. */
async function canRegisterMiddleware(
  root: string,
  kernel: NonNullable<ReturnType<CodeTransformer['project']['getSourceFile']>>
) {
  const ts = await import('typescript')
  let source: string | undefined
  try {
    source = await readAppFile(root, 'start/kernel.ts')
  } catch (error) {
    if (error instanceof InvalidArgumentsException) return false
    throw error
  }
  if (!source || source !== kernel.getFullText() || source.includes(middlewarePath)) return false
  const router = kernel.getImportDeclaration('@adonisjs/core/services/router')
  if (!router || router.isTypeOnly() || router.getDefaultImport()?.getText() !== 'router')
    return false
  const declaration = kernel.getVariableDeclaration('middleware')
  const call = declaration?.getInitializerIfKind(ts.SyntaxKind.CallExpression)
  if (
    !declaration?.getVariableStatement()?.isExported() ||
    call?.getExpression().getText() !== 'router.named'
  )
    return false
  const args = call.getArguments()
  const properties = args[0]?.asKind(ts.SyntaxKind.ObjectLiteralExpression)
  return (
    args.length === 1 &&
    !!properties &&
    properties.getProperties().every((property) => {
      const name = property.asKind(ts.SyntaxKind.PropertyAssignment)?.getNameNode()
      const key =
        name?.asKind(ts.SyntaxKind.Identifier)?.compilerNode.text ??
        name?.asKind(ts.SyntaxKind.StringLiteral)?.getLiteralText()
      return key !== undefined && key !== 'admission'
    })
  )
}

/**
 * Installs the admission migration, configuration, provider and Ace commands,
 * and registers opt-in named middleware in a conventional kernel when present.
 * Existing configuration and migration files are preserved, including the Account Kit migration.
 */
export async function configure(command: Configure): Promise<void> {
  const root = command.app.makePath()
  const codemods = await command.createCodemods()
  codemods.overwriteExisting = false

  let migration: Awaited<ReturnType<typeof planAdmissionMigration>>
  let commandRegistered: boolean
  let registerMiddleware = false
  try {
    migration = await planAdmissionMigration(
      root,
      relative(root, command.app.configPath('database.ts')),
      command.app.migrationsPath(),
      command.parsedFlags,
      process.env,
      process.stdin.isTTY && process.stdout.isTTY
        ? (paths) => command.prompt.choice('Select the Lucid migration directory', paths)
        : undefined
    )
    const project = await codemods.getTsMorphProject()
    if (!project)
      throw new RuntimeException('Install @adonisjs/assembler to register admission in adonisrc.ts')
    const rc = project.getSourceFile(command.app.makePath('adonisrc.ts'))
    if (!rc || project.getProgram().getSyntacticDiagnostics(rc).length)
      throw new InvalidArgumentsException('adonisrc.ts must contain valid TypeScript')
    const rcPlan = await inspectRc(rc.getFullText())
    commandRegistered = rcPlan.commandRegistered
    const kernelPath = command.app.startPath('kernel.ts')
    const kernel = project.getSourceFile(kernelPath)
    if (
      rcPlan.usesDefaultStart &&
      relative(root, kernelPath) === 'start/kernel.ts' &&
      kernel &&
      project.getProgram().getSyntacticDiagnostics(kernel).length === 0
    )
      registerMiddleware = await canRegisterMiddleware(root, kernel)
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
  if (registerMiddleware)
    await codemods.registerMiddleware('named', [{ name: 'admission', path: middlewarePath }])
  command.logger.info(
    'Set your admission rules in config/admission.ts, then run node ace migration:run'
  )
}
