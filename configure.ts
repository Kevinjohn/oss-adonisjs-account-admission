import type Configure from '@adonisjs/core/commands/configure'
import type { CodeTransformer } from '@adonisjs/assembler/code_transformer'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { relative } from 'node:path'
import type { CallExpression, Expression, Node } from 'typescript'
import { planAdmissionMigration, readAppFile } from './src/migration_setup.ts'
import { stubsRoot } from './stubs/main.ts'

const commandPath = '@kevinjohn/adonisjs-account-admission/commands'
const defineCommandsPath = '@kevinjohn/adonisjs-account-admission/define_commands'
const providerPath = '@kevinjohn/adonisjs-account-admission/admission_provider'
const middlewarePath = '@kevinjohn/adonisjs-account-admission/middleware/admission'

/**
 * Assembler compares command text verbatim. Accept existing registrations with either quote style,
 * and a `defineCommands` call imported from the package, so a rerun keeps its exclusions.
 */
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

  function findFirstConfigCall(node: Node): CallExpression | undefined {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'defineConfig') return node
    return ts.forEachChild(node, findFirstConfigCall)
  }

  // Assembler edits the first call, which must be the one the app exports.
  if (findFirstConfigCall(file) !== config)
    throw new InvalidArgumentsException('adonisrc.ts must export the first defineConfig call')

  const propertyKey = (name: Node | undefined) =>
    name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined
  if (options.properties.some(({ name }) => name && ts.isComputedPropertyName(name)))
    throw new InvalidArgumentsException('adonisrc.ts must use static config property names')
  const lastSpread = options.properties.findLastIndex(ts.isSpreadAssignment)
  const getList = (name: string) => {
    const properties = options.properties.filter((entry) => propertyKey(entry.name) === name)
    const [property] = properties
    if (lastSpread >= 0 && (!property || options.properties.indexOf(property) <= lastSpread))
      throw new InvalidArgumentsException(
        'adonisrc.ts must define providers and commands after the last spread'
      )
    if (!property) return []
    if (properties.length !== 1 || !property.name || !ts.isIdentifier(property.name))
      throw new InvalidArgumentsException(`adonisrc.ts must use one unquoted ${name} property`)
    if (!ts.isPropertyAssignment(property) || !ts.isArrayLiteralExpression(property.initializer))
      throw new InvalidArgumentsException(`adonisrc.ts ${name} must be an array literal`)
    return property.initializer.elements
  }

  function literalImportPath(loader: Expression | undefined) {
    if (!loader || !ts.isArrowFunction(loader)) return
    let call: Node | undefined = loader.body
    if (ts.isBlock(call)) {
      const [statement] = call.statements
      call =
        call.statements.length === 1 && ts.isReturnStatement(statement)
          ? statement.expression
          : undefined
    }
    if (!call || !ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.ImportKeyword)
      return
    const [specifier] = call.arguments
    if (specifier && ts.isStringLiteral(specifier)) return specifier.text
  }

  for (const entry of getList('providers')) {
    let loader: Expression | undefined = entry
    if (ts.isObjectLiteralExpression(entry)) {
      const fileProperties = entry.properties.filter(
        (property) => propertyKey(property.name) === 'file'
      )
      const [fileProperty] = fileProperties
      loader =
        fileProperties.length === 1 &&
        ts.isPropertyAssignment(fileProperty) &&
        ts.isIdentifier(fileProperty.name) &&
        entry.properties.every((property) => propertyKey(property.name) !== undefined)
          ? fileProperty.initializer
          : undefined
    }
    if (!literalImportPath(loader))
      throw new InvalidArgumentsException('adonisrc.ts provider entries must use literal imports')
  }

  // Local names bound to defineCommands, which registers a filtered Admission loader,
  // and namespace imports of its module (`admission.defineCommands(...)`).
  const filteredLoaders = new Set<string>()
  const filteredNamespaces = new Set<string>()
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== defineCommandsPath ||
      statement.importClause?.isTypeOnly
    )
      continue
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) filteredNamespaces.add(bindings.name.text)
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const element of bindings.elements)
      if (!element.isTypeOnly && (element.propertyName ?? element.name).text === 'defineCommands')
        filteredLoaders.add(element.name.text)
  }
  const isFilteredLoader = (callee: Expression) =>
    ts.isIdentifier(callee)
      ? filteredLoaders.has(callee.text)
      : ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        filteredNamespaces.has(callee.expression.text) &&
        callee.name.text === 'defineCommands'
  const commandRegistered = getList('commands').some(
    (entry) =>
      literalImportPath(entry) === commandPath ||
      (ts.isCallExpression(entry) && isFilteredLoader(entry.expression))
  )
  // The Assembler resolves its own start directory from literal adonisrc settings.
  return {
    commandRegistered,
    usesDefaultStart:
      lastSpread < 0 &&
      !options.properties.some((entry) => propertyKey(entry.name) === 'directories'),
  }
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
 * A warning names `--users-table` and `--user-id-type` when an existing migration makes them moot.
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
  if (migration.alreadyWritten) {
    command.logger.info(`Skipped ${migration.destination}`)
    if (migration.ignoredFlags.length)
      command.logger.warning(
        `Ignored ${migration.ignoredFlags.join(' and ')} because ${migration.destination} exists. ` +
          'If it was generated and never applied, delete it and run configure again. ' +
          'Otherwise change the applied table with a new forward migration'
      )
  } else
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
