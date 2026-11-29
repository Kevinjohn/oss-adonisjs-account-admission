import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const kit = '@kevinjohn/adonisjs-account-kit'
const publicEntries = new Set([kit, `${kit}/types`, `${kit}/errors`, `${kit}/transaction`])

function privateKitImports(source: string): string[] {
  const syntax = ts.createSourceFile('module.ts', source, ts.ScriptTarget.Latest, true)
  const imports: string[] = []
  const inspect = (node: ts.Node) => {
    const specifier =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const name = specifier.text
      if ((name === kit || name.startsWith(`${kit}/`)) && !publicEntries.has(name))
        imports.push(name)
      if (name.startsWith('.') && name.includes('/oss-adonisjs-account-kit/')) imports.push(name)
    }
    ts.forEachChild(node, inspect)
  }
  inspect(syntax)
  return imports
}

test('the companion imports only the public Account Kit extension seams', async ({ assert }) => {
  const files = ['index.ts', 'configure.ts']
  for (const directory of ['src', 'providers', 'commands', 'services']) {
    const entries = await readdir(join(root, directory), { withFileTypes: true, recursive: true })
    for (const entry of entries)
      if (entry.isFile() && entry.name.endsWith('.ts'))
        files.push(join(entry.parentPath, entry.name))
  }
  const offenders: Array<[string, string]> = []
  for (const file of files) {
    const filename = file.startsWith(root) ? file : join(root, file)
    for (const specifier of privateKitImports(await readFile(filename, 'utf8'))) {
      offenders.push([file, specifier])
    }
  }
  assert.deepEqual(offenders, [])
})

test('the extension seam check detects private value and type imports', ({ assert }) => {
  const source = `
    import { TransactionManager } from '${kit}/transaction'
    import type { AccountUser } from '${kit}/types'
    import type { ServiceDependencies } from '${kit}/src/service_dependencies'
    export { resolveAccountKitConfig } from '../../oss-adonisjs-account-kit/src/config_resolution.ts'
    await import('${kit}/src/db')
  `
  assert.deepEqual(privateKitImports(source), [
    `${kit}/src/service_dependencies`,
    '../../oss-adonisjs-account-kit/src/config_resolution.ts',
    `${kit}/src/db`,
  ])
})
