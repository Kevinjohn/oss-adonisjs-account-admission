import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = new Map(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => {
      const [key, ...values] = arg.replace(/^--/, '').split('=')
      return [key, values.join('=')]
    })
)

const run = (command: string, commandArgs: string[], cwd: string): string =>
  execFileSync(command, commandArgs, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

const packageManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
  devDependencies: Record<string, string>
  peerDependencies: Record<string, string>
  packageManager?: string
}

const workdir = await mkdtemp(join(tmpdir(), 'account_admission_consumer_'))
let failed = false

try {
  let tarballPath: string
  const explicitTarball = args.get('package') ?? args.get('candidate-tarball')
  if (explicitTarball) {
    tarballPath = resolve(root, explicitTarball)
  } else {
    run('pnpm', ['build'], root)
    const packDir = join(workdir, 'pack')
    run('pnpm', ['pack', '--pack-destination', packDir], root)
    const dirEntries = await readdir(packDir)
    const entries = dirEntries.filter((entry) => entry.endsWith('.tgz'))
    if (entries.length !== 1) throw new Error(`Expected one tarball in ${packDir}`)
    tarballPath = join(packDir, entries[0])
  }

  const appDir = join(workdir, 'app')
  await cp(tarballPath, join(appDir, 'package.tgz')).catch(async () => {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(appDir, { recursive: true })
    await cp(tarballPath, join(appDir, 'package.tgz'))
  })

  const peerDeps: Record<string, string> = {
    '@kevinjohn/adonisjs-account-admission': 'file:./package.tgz',
    '@kevinjohn/adonisjs-account-kit':
      packageManifest.devDependencies['@kevinjohn/adonisjs-account-kit'],
    '@adonisjs/core': packageManifest.devDependencies['@adonisjs/core'],
    '@adonisjs/limiter': packageManifest.devDependencies['@adonisjs/limiter'],
    '@adonisjs/lucid': packageManifest.devDependencies['@adonisjs/lucid'],
    '@adonisjs/session': packageManifest.devDependencies['@adonisjs/session'],
    'luxon': packageManifest.devDependencies['luxon'],
  }

  await writeFile(
    join(appDir, 'package.json'),
    JSON.stringify(
      {
        name: 'account-admission-consumer-probe',
        private: true,
        type: 'module',
        ...(packageManifest.packageManager
          ? { packageManager: packageManifest.packageManager }
          : {}),
        dependencies: peerDeps,
      },
      null,
      2
    ) + '\n'
  )

  const installArgs = ['install', '--no-frozen-lockfile', '--prefer-offline']
  if (args.has('offline')) installArgs.push('--offline')
  const installOutput = run('pnpm', installArgs, appDir)
  if (/unmet peer|issues with peer dependencies|ERR_PNPM_PEER_DEP/i.test(installOutput)) {
    throw new Error(`Consumer installation reported peer dependency issues:\n${installOutput}`)
  }

  const probe = `
    import assert from 'node:assert/strict'
    import { access } from 'node:fs/promises'
    import { registerHooks } from 'node:module'
    import { join } from 'node:path'

    const commandsUrl = import.meta.resolve('@kevinjohn/adonisjs-account-admission/commands')
    const loaded = new Set()
    const hook = registerHooks({
      load(url, context, next) {
        loaded.add(url)
        return next(url, context)
      },
    })
    const { defineCommands } = await import('@kevinjohn/adonisjs-account-admission/define_commands')
    const factory = defineCommands({ exclude: ['admission:revoke'] })
    assert.equal(loaded.has(commandsUrl), false)
    const loader = await factory()
    assert.equal(loaded.has(commandsUrl), true)
    hook.deregister()

    const root = await import('@kevinjohn/adonisjs-account-admission')
    const types = await import('@kevinjohn/adonisjs-account-admission/types')
    const errors = await import('@kevinjohn/adonisjs-account-admission/errors')
    const provider = await import('@kevinjohn/adonisjs-account-admission/admission_provider')
    const middleware = await import('@kevinjohn/adonisjs-account-admission/middleware/admission')
    const testing = await import('@kevinjohn/adonisjs-account-admission/testing')
    const commands = await import('@kevinjohn/adonisjs-account-admission/commands')

    assert.equal(typeof root.configure, 'function')
    assert.equal(typeof root.defineConfig, 'function')
    assert.equal(typeof root.createAdmissionMiddleware, 'function')
    assert.equal(typeof root.withInvitationEvidence, 'function')
    assert.equal(typeof root.withAdmissionCleanup, 'function')
    assert.equal(typeof provider.default, 'function')
    assert.equal(typeof testing.fakeAdmission, 'function')
    assert.deepEqual(Object.keys(types), [])
    assert.ok(root.createAdmissionMiddleware() instanceof middleware.default)

    for (const ErrorClass of [
      errors.E_ADMISSION_REQUIRED,
      errors.E_ADMISSION_CONFLICT,
      errors.E_ADMISSION_INVALID_TRANSITION,
      errors.E_ADMISSION_INVITATION_ALREADY_RECORDED,
      errors.E_ADMISSION_BOOTSTRAP_APPROVAL_CHANGED,
      errors.E_ADMISSION_FORBIDDEN,
      errors.E_ADMISSION_POST_COMMIT,
    ]) {
      assert.ok(ErrorClass.prototype instanceof errors.E_ADMISSION)
      assert.equal(root.errors[ErrorClass.code], ErrorClass)
    }

    await access(join(root.stubsRoot, 'config/admission.stub'))
    await access(join(root.stubsRoot, 'make/migration/create_account_admissions.stub'))

    const metadata = await commands.getMetaData()
    assert.deepEqual(
      metadata.map((entry) => entry.commandName).sort(),
      ['admission:approve', 'admission:bootstrap', 'admission:grant-invitation', 'admission:revoke']
    )

    assert.deepEqual(
      (await loader.getMetaData()).map((entry) => entry.commandName).sort(),
      ['admission:approve', 'admission:bootstrap', 'admission:grant-invitation']
    )
    for (const entry of metadata) {
      const expected =
        entry.commandName === 'admission:revoke' ? null : await commands.getCommand(entry)
      assert.equal(await loader.getCommand(entry), expected)
    }

    await assert.rejects(
      import('@kevinjohn/adonisjs-account-admission/src/domain'),
      { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }
    )
  `

  run('node', ['--input-type=module', '--eval', probe], appDir)
  console.log('[consumer] PASS packed tarball consumer probe')
} catch (error) {
  failed = true
  throw error
} finally {
  if (!failed) {
    await rm(workdir, { recursive: true, force: true })
  }
}
