import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { parseEnv } from 'node:util'
import type * as TypeScript from 'typescript'

const migrationName = 'create_account_admissions_table'
const admissionMigration = /(?:^|_)create_account_admissions(?:_table)?\.(?:[cm]?js|ts)$/

function stringFlag(value: unknown, name: string): string | undefined {
  if (value === undefined) return
  if (typeof value !== 'string' || !value)
    throw new InvalidArgumentsException(`Pass one value for --${name}`)
  return value
}

function literalEnvironment(value: unknown, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const values: unknown[] = value === undefined ? [] : Array.isArray(value) ? value : [value]
  const env: NodeJS.ProcessEnv = Object.create(null)
  for (const assignment of values) {
    const match = typeof assignment === 'string' && /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(assignment)
    if (!match || Object.hasOwn(env, match[1]))
      throw new InvalidArgumentsException('Each --env requires a unique NAME=value assignment')
    env[match[1]] = match[2]
  }
  return { ...environment, ...env }
}

async function statIfPresent(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  }
}

/** Resolve application-relative paths and refuse symlinks before reading or generating files. */
async function safePath(root: string, name: string, isDirectory: boolean) {
  const path = resolve(root, name)
  const within = relative(root, path)
  if (
    !within ||
    isAbsolute(name) ||
    isAbsolute(within) ||
    within === '..' ||
    within.startsWith(`..${sep}`)
  )
    throw new InvalidArgumentsException(`Path escapes the application: ${name}`)
  const segments = within.split(sep)
  let current = root
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    const stat = await statIfPresent(current)
    const directory = index < segments.length - 1 || isDirectory
    if (stat && !(directory ? stat.isDirectory() : stat.isFile()))
      throw new InvalidArgumentsException(
        `Expected a regular ${directory ? 'directory' : 'file'}: ${current}`
      )
  }
  return path
}

/** Read an application file without following symlinks in its path. */
export async function readAppFile(root: string, name: string): Promise<string | undefined> {
  const path = await safePath(root, name, false)
  if (await statIfPresent(path)) return readFile(path, 'utf8')
}

type ConnectionInspection =
  { kind: 'absent' } | { kind: 'resolved'; name: string } | { kind: 'unresolved' }

async function environmentConnection(
  root: string,
  env: NodeJS.ProcessEnv
): Promise<ConnectionInspection> {
  if (Object.hasOwn(env, 'DB_CONNECTION'))
    return env.DB_CONNECTION
      ? { kind: 'resolved', name: env.DB_CONNECTION }
      : { kind: 'unresolved' }
  const base = resolve(root, env.ENV_PATH || '.')
  const mode = env.NODE_ENV
  const filenames = [
    ...(mode ? [`.env.${mode}.local`] : []),
    ...(!mode || !['test', 'testing'].includes(mode) ? ['.env.local'] : []),
    ...(mode ? [`.env.${mode}`] : []),
    '.env',
  ]
  for (const filename of filenames) {
    const file = await readAppFile(root, relative(root, join(base, filename)))
    if (!file) continue
    const value = parseEnv(file).DB_CONNECTION
    if (value === undefined) continue
    // Repeated or interpolated values need an explicitly confirmed migration path.
    const assignments = file.match(/^\s*(?:export\s+)?DB_CONNECTION\s*=/gm)
    return assignments?.length === 1 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
      ? { kind: 'resolved', name: value }
      : { kind: 'unresolved' }
  }
  return { kind: 'absent' }
}

type Compiler = typeof TypeScript

function defaultConfigExpression(ts: Compiler, file: TypeScript.SourceFile) {
  const exports = file.statements.filter(ts.isExportAssignment)
  if (exports.length !== 1 || exports[0].isExportEquals) return
  const { expression } = exports[0]
  if (!ts.isIdentifier(expression)) return expression
  const binding = expression.text

  const declaration = file.statements
    .filter(ts.isVariableStatement)
    .filter(
      (statement) =>
        statement.pos < exports[0].pos &&
        statement.declarationList.flags & ts.NodeFlags.Const &&
        !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    )
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find((item) => ts.isIdentifier(item.name) && item.name.text === binding)
  if (!declaration?.initializer) return
  const { name, initializer } = declaration

  // A const binding can still expose a mutable config object to runtime code.
  function hasOtherReference(node: TypeScript.Node): boolean {
    if (node === name || node === expression || ts.isTypeQueryNode(node)) return false
    if (ts.isIdentifier(node) && node.text === binding) return true
    return ts.forEachChild(node, (child) => hasOtherReference(child) || undefined) ?? false
  }

  if (!hasOtherReference(file)) return initializer
}

function literalProperties(ts: Compiler, node: TypeScript.Node | undefined) {
  if (!node || !ts.isObjectLiteralExpression(node)) return
  const properties = new Map<string, TypeScript.Expression>()
  for (const property of node.properties) {
    if (
      !ts.isPropertyAssignment(property) ||
      !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ||
      properties.has(property.name.text)
    )
      return
    properties.set(property.name.text, property.initializer)
  }
  return properties
}

type MigrationPathsInspection =
  | { kind: 'absent' }
  | { kind: 'resolved'; paths: string[] }
  | { kind: 'unresolved'; paths: string[] }

/** Read literal path settings for the selected Lucid connection without running app code. */
async function configuredPaths(
  root: string,
  databaseConfig: string,
  fallback: string,
  env: NodeJS.ProcessEnv
): Promise<MigrationPathsInspection> {
  const source = await readAppFile(root, databaseConfig)
  if (source === undefined) return { kind: 'absent' }
  const ts = await import('typescript')
  const { diagnostics } = ts.transpileModule(source, {
    fileName: 'database.ts',
    reportDiagnostics: true,
  })
  if (diagnostics?.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error))
    throw new InvalidArgumentsException('The Lucid config must contain valid TypeScript')
  const file = ts.createSourceFile('database.ts', source, ts.ScriptTarget.Latest)
  const unresolved: MigrationPathsInspection = { kind: 'unresolved', paths: [] }
  const imports = file.statements.filter(ts.isImportDeclaration)
  const from = (module: string) =>
    imports.find(
      (node) => ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === module
    )
  const lucid = from('@adonisjs/lucid')?.importClause?.namedBindings
  const define =
    lucid && ts.isNamedImports(lucid)
      ? lucid.elements.find((item) => (item.propertyName ?? item.name).text === 'defineConfig')
          ?.name.text
      : undefined
  const call = defaultConfigExpression(ts, file)
  if (
    !define ||
    !call ||
    !ts.isCallExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== define
  )
    return unresolved
  const config = literalProperties(ts, call.arguments[0])
  const connection = config?.get('connection')
  const connections = literalProperties(ts, config?.get('connections'))
  if (!connection || !connections) return unresolved

  let selected: string | undefined
  if (ts.isStringLiteral(connection)) selected = connection.text
  else if (
    ts.isCallExpression(connection) &&
    ts.isPropertyAccessExpression(connection.expression) &&
    ts.isIdentifier(connection.expression.expression) &&
    connection.expression.expression.text === from('#start/env')?.importClause?.name?.text &&
    connection.expression.name.text === 'get'
  ) {
    const [name, defaultValue] = connection.arguments
    if (name && ts.isStringLiteral(name) && name.text === 'DB_CONNECTION') {
      const inspected = await environmentConnection(root, env)
      if (inspected.kind === 'resolved') selected = inspected.name
      else if (inspected.kind === 'absent' && defaultValue && ts.isStringLiteral(defaultValue))
        selected = defaultValue.text
    }
  }
  const settings = selected && literalProperties(ts, connections.get(selected))
  if (!settings) return unresolved
  const migrations = settings.get('migrations')
  if (!migrations) return { kind: 'resolved', paths: [fallback] }
  const migrationSettings = literalProperties(ts, migrations)
  if (!migrationSettings) return unresolved
  const paths = migrationSettings.get('paths')
  if (!paths) return { kind: 'resolved', paths: [fallback] }
  if (!ts.isArrayLiteralExpression(paths)) return unresolved
  if (!paths.elements.length) return { kind: 'resolved', paths: [fallback] }
  const literal = paths.elements.filter(ts.isStringLiteral).map((entry) => entry.text)
  return {
    kind: literal.length === paths.elements.length ? 'resolved' : 'unresolved',
    paths: literal,
  }
}

async function migrationDirectory(root: string, name: string) {
  if (!name || /[?#%\\:]/.test(name))
    throw new InvalidArgumentsException(
      'Use a plain application-relative Lucid migration directory'
    )
  const directory = await safePath(root, name, true)
  const entries = (await statIfPresent(directory))
    ? await readdir(directory, { recursive: true, withFileTypes: true })
    : []
  const files = entries
    .filter(
      (entry) =>
        entry.isFile() && /\.(?:[cm]?js|json|ts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')
    )
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((file) => !file.split('/').some((part) => part.startsWith('.')))
  return {
    directory,
    files,
    existing: files.filter((file) => admissionMigration.test(posix.basename(file))),
  }
}

async function selectMigrationDirectory(
  root: string,
  databaseConfig: string,
  fallback: string,
  {
    flags,
    environment,
    choose,
    expectedPaths,
  }: {
    flags: Record<string, unknown>
    environment: NodeJS.ProcessEnv
    choose?: (paths: string[]) => Promise<string>
    expectedPaths?: string[]
  }
): Promise<Awaited<ReturnType<typeof migrationDirectory>>> {
  const explicit = stringFlag(flags['migration-directory'], 'migration-directory')
  const inspection = await configuredPaths(
    root,
    databaseConfig,
    fallback,
    literalEnvironment(flags.env, environment)
  )
  const paths = inspection.kind === 'absent' ? [explicit ?? fallback] : inspection.paths
  const complete = inspection.kind !== 'unresolved'
  if (
    expectedPaths &&
    (inspection.kind !== 'resolved' ||
      paths.length !== expectedPaths.length ||
      paths.some((path, index) => path !== expectedPaths[index]))
  )
    throw new InvalidArgumentsException(
      'The configured Lucid migration paths changed. Run configure again'
    )
  if (!explicit && paths.length === 0)
    throw new InvalidArgumentsException(
      'Pass --migration-directory with the Lucid migration path used by the selected connection'
    )
  if (!explicit && complete && paths.length === 1) return migrationDirectory(root, paths[0])
  const inspected = await Promise.all(
    paths.map(async (path) => {
      try {
        return await migrationDirectory(root, path)
      } catch (error) {
        if (!(error instanceof InvalidArgumentsException)) throw error
        return null
      }
    })
  )
  const candidates = inspected.filter((candidate) => candidate !== null)
  const found = candidates.find((candidate) => candidate.existing.length > 0)
  if (explicit) {
    const selected = await migrationDirectory(root, explicit)
    if (complete && !candidates.some((candidate) => candidate.directory === selected.directory))
      throw new InvalidArgumentsException(
        'The explicit migration directory is not a configured Lucid migration path'
      )
    if (
      candidates.some(
        (candidate) => candidate.directory !== selected.directory && candidate.existing.length
      )
    )
      throw new InvalidArgumentsException(
        'Another configured Lucid path already holds the admission migration. Select that path before generating a copy'
      )
    if (!selected.existing.length && inspected.includes(null))
      throw new InvalidArgumentsException(
        'A configured Lucid migration path could not be inspected for an existing admission migration'
      )
    return selected
  }
  if (
    found &&
    !candidates.some(
      (candidate) => candidate.directory !== found.directory && candidate.existing.length
    )
  )
    return found
  if (choose && !found && complete && !inspected.includes(null)) {
    const options = new Set(candidates.map((candidate) => relative(root, candidate.directory)))
    const selected = await choose([...options])
    if (!options.has(selected))
      throw new InvalidArgumentsException('Select one of the verified Lucid migration paths')
    // Check the configuration and existing migrations again after waiting for input.
    return selectMigrationDirectory(root, databaseConfig, fallback, {
      flags: { ...flags, 'migration-directory': selected },
      environment,
      expectedPaths: paths,
    })
  }
  throw new InvalidArgumentsException(
    'The Lucid connection lists several migration paths. Pass --migration-directory with the configured path to use'
  )
}

function nextMigration(files: string[]) {
  const timestamped = files.filter((file) => /^[0-9]+_/.test(posix.basename(file))).sort()
  const last = timestamped.at(-1)
  const timestamp = timestamped.reduce(
    (minimum, file) => Math.max(minimum, Number.parseInt(posix.basename(file), 10) + 1),
    Date.now()
  )
  if (!Number.isSafeInteger(timestamp))
    throw new InvalidArgumentsException('Migration timestamp exceeds the safe integer range')
  const filename = posix.join(last ? posix.dirname(last) : '.', `${timestamp}_${migrationName}.ts`)
  if (
    files.some(
      (file) =>
        file >= filename ||
        file.localeCompare(filename, undefined, { numeric: true, sensitivity: 'base' }) >= 0
    )
  )
    throw new InvalidArgumentsException(
      'Cannot establish migration order for mixed-width or non-conventional migration filenames'
    )
  return filename
}

/** Plan the migration destination and template values before changing the host application. */
export async function planAdmissionMigration(
  root: string,
  databaseConfig: string,
  migrationsPath: string,
  flags: Record<string, unknown>,
  environment: NodeJS.ProcessEnv,
  choose?: (paths: string[]) => Promise<string>
) {
  const usersTable = stringFlag(flags['users-table'], 'users-table') ?? 'users'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(usersTable))
    throw new InvalidArgumentsException('--users-table must be a plain SQL identifier')
  const idType = stringFlag(flags['user-id-type'], 'user-id-type') ?? 'integer'
  if (!['integer', 'string', 'uuid'].includes(idType))
    throw new InvalidArgumentsException('--user-id-type must be integer, string or uuid')

  const fallback = relative(root, migrationsPath)
  const selected = await selectMigrationDirectory(root, databaseConfig, fallback, {
    flags,
    environment,
    choose,
  })
  if (selected.directory !== resolve(root, fallback)) {
    const original = await migrationDirectory(root, fallback)
    if (
      original.existing.some(
        (file) => !join(original.directory, file).startsWith(`${selected.directory}${sep}`)
      )
    )
      throw new InvalidArgumentsException(
        'The default Lucid migration path already holds an admission migration'
      )
  }
  if (selected.existing.length > 1)
    throw new InvalidArgumentsException(
      'Multiple existing admission migrations. Reconcile their history before configuring'
    )

  const [existing] = selected.existing
  const filename = existing ?? nextMigration(selected.files)
  const destination = join(selected.directory, filename)
  const column = (name: string) =>
    idType === 'integer'
      ? `table.integer('${name}').unsigned()`
      : idType === 'uuid'
        ? `table.uuid('${name}')`
        : `table.string('${name}', 254)`
  return {
    alreadyWritten: existing !== undefined,
    // The table and id type are rendered into a new migration only.
    ignoredFlags:
      existing === undefined
        ? []
        : ['users-table', 'user-id-type']
            .filter((name) => flags[name] !== undefined)
            .map((name) => `--${name}`),
    destination: relative(root, destination),
    template: {
      path: relative(migrationsPath, destination).split(sep).map(encodeURIComponent).join('/'),
      usersTable: JSON.stringify(usersTable),
      userIdColumn: column('user_id'),
      actorIdColumn: column('approval_actor_id'),
    },
  }
}
