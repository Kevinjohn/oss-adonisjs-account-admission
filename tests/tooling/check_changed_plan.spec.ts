import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import {
  countExecutedTests,
  planChangedChecks,
  type ChangedFile,
  type PlannedCheckStep,
} from '../../bin/check_changed_plan.ts'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

const makeChangedPaths = (...paths: string[]): ChangedFile[] =>
  paths.map((path) => ({ path, deleted: false }))

function listRunnableSteps(plan: PlannedCheckStep[]): Record<string, string[]> {
  return Object.fromEntries(
    plan.flatMap((step) => ('command' in step ? [[step.label, step.command]] : []))
  )
}

test('a changed spec runs on its own and requires executed tests', ({ assert }) => {
  const plan = planChangedChecks(makeChangedPaths('tests/admission_gate.spec.ts'))
  const tests = plan.find((step) => step.label === 'tests')

  assert.deepEqual(Object.keys(listRunnableSteps(plan)), ['format', 'lint', 'typecheck', 'tests'])
  assert.deepInclude(tests, {
    command: ['pnpm', 'quick:test', '--files=tests/admission_gate.spec.ts'],
    countsTests: true,
    requiresTests: true,
  })
})

test('package source, scripts and manifests run the suite, build and built exports', ({
  assert,
}) => {
  for (const path of [
    'src/service.ts',
    'commands/approve.ts',
    'stubs/config/admission.stub',
    'bin/test.ts',
    'package.json',
    'pnpm-lock.yaml',
  ]) {
    const plan = planChangedChecks(makeChangedPaths(path, 'tests/admission_gate.spec.ts'))
    const commands = listRunnableSteps(plan)
    assert.deepEqual(commands.tests, ['pnpm', 'quick:test'], path)
    assert.deepEqual(commands.build, ['pnpm', 'build'], path)
    assert.deepInclude(
      plan.find((step) => step.label === 'built exports'),
      { command: ['pnpm', 'test:built-exports'], countsTests: true, requiresTests: true },
      path
    )
  }
})

test('files the specs read run the full suite without building the package', ({ assert }) => {
  for (const path of [
    'tests/helpers/app.ts',
    'CHANGELOG.md',
    '.github/workflows/checks.yml',
    'docs/guide/setup.md',
    'user-stories/US-ACCOUNT-24-request-admission.md',
  ]) {
    const commands = listRunnableSteps(planChangedChecks(makeChangedPaths(path)))
    assert.deepEqual(commands.tests, ['pnpm', 'quick:test'], path)
    assert.notProperty(commands, 'build', path)
    assert.notProperty(commands, 'built exports', path)
  }
})

test('lockfile and workspace changes run lint and typecheck', ({ assert }) => {
  for (const path of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    assert.properties(
      listRunnableSteps(planChangedChecks(makeChangedPaths(path))),
      ['lint', 'typecheck'],
      path
    )
  }
})

test('Markdown-only changes skip lint and typecheck', ({ assert }) => {
  const plan = planChangedChecks(makeChangedPaths('README.md'))

  assert.deepInclude(plan, { label: 'lint', skip: 'no lintable files changed' })
  assert.deepInclude(plan, {
    label: 'typecheck',
    skip: 'no TypeScript or type configuration changed',
  })
})

test('docs inputs select source checking and a site build', ({ assert }) => {
  for (const path of [
    '.github/CONTRIBUTING.md',
    'docs/guide/getting-started.md',
    'docs/.vitepress/navigation.ts',
    'bin/docs_check.ts',
    'index.ts',
    'typedoc.json',
    'tsconfig.json',
    'pnpm-workspace.yaml',
    'patches/typedoc@0.28.20.patch',
    '.github/workflows/docs.yml',
  ]) {
    const commands = listRunnableSteps(planChangedChecks(makeChangedPaths(path)))
    assert.deepEqual(commands['docs check'], ['pnpm', 'docs:check'], path)
    assert.deepEqual(commands['docs build'], ['pnpm', 'docs:build'], path)
  }
  const commands = listRunnableSteps(
    planChangedChecks(makeChangedPaths('docs/guide/getting-started.md'))
  )
  assert.notProperty(commands, 'build')
  assert.notProperty(commands, 'built exports')
})

test('deleted documentation inputs select docs checks even under --static', ({ assert }) => {
  for (const path of ['.github/CONTRIBUTING.md', 'typedoc.json']) {
    const changes = [{ path, deleted: true }]
    const commands = listRunnableSteps(planChangedChecks(changes))
    assert.deepEqual(commands['docs check'], ['pnpm', 'docs:check'], path)
    assert.deepEqual(commands['docs build'], ['pnpm', 'docs:build'], path)
    assert.notProperty(commands, 'format', path)

    const staticPlan = planChangedChecks(changes, { static: true })
    assert.deepEqual(listRunnableSteps(staticPlan)['docs check'], ['pnpm', 'docs:check'], path)
    assert.deepInclude(
      staticPlan,
      { label: 'docs build', skip: '--static leaves out pnpm docs:build' },
      path
    )
  }
})

test('deleted files select checks but are never passed to tools', ({ assert }) => {
  const commands = listRunnableSteps(
    planChangedChecks([
      { path: 'src/old_module.ts', deleted: true },
      { path: 'tests/old_module.spec.ts', deleted: true },
    ])
  )

  assert.notProperty(commands, 'format')
  assert.deepEqual(commands.typecheck, ['pnpm', 'typecheck'])
  assert.deepEqual(commands.tests, ['pnpm', 'quick:test'])
  assert.deepEqual(commands.build, ['pnpm', 'build'])
  assert.notInclude(commands.lint.join(' '), 'old_module')
  assert.deepEqual(
    listRunnableSteps(planChangedChecks([{ path: 'tests/old_module.spec.ts', deleted: true }]))
      .tests,
    ['pnpm', 'quick:test']
  )
  assert.deepEqual(
    listRunnableSteps(
      planChangedChecks([
        { path: 'README.md', deleted: false },
        { path: 'DECISIONS.md', deleted: true },
      ])
    ).format.slice(-1),
    ['README.md']
  )
})

test('formats only existing files and leaves the lockfile to pnpm', ({ assert }) => {
  const commands = listRunnableSteps(
    planChangedChecks(makeChangedPaths('README.md', 'pnpm-lock.yaml'))
  )

  assert.deepEqual(commands.format.slice(-1), ['README.md'])
  assert.include(commands.format, '--ignore-unknown')
  assert.include(commands.format, '--no-error-on-unmatched-pattern')
})

test('Prettier checks a leading-dash filename as a literal path', async ({ assert, cleanup }) => {
  const root = await mkdtemp(join(tmpdir(), 'admission-format-'))
  cleanup(() => rm(root, { recursive: true, force: true }))
  const file = '--sample.ts'
  const command = listRunnableSteps(planChangedChecks(makeChangedPaths(file))).format
  const run = () =>
    spawnSync(
      process.execPath,
      [join(repoRoot, 'node_modules/prettier/bin/prettier.cjs'), ...command.slice(3)],
      { cwd: root, encoding: 'utf8' }
    )
  await writeFile(join(root, file), 'const value=  1')
  const failure = run()
  assert.equal(failure.status, 1, failure.stderr)
  assert.include(failure.stderr, file)
  await writeFile(join(root, file), 'const value = 1;\n')
  const success = run()
  assert.equal(success.status, 0, success.stderr)
  assert.deepEqual(command.slice(-2), ['--', file])
})

test('formatter configuration checks the whole tree', ({ assert }) => {
  for (const path of ['.prettierignore', '.editorconfig', 'package.json'])
    assert.deepEqual(
      listRunnableSteps(planChangedChecks(makeChangedPaths(path))).format,
      ['pnpm', 'format:check'],
      path
    )
})

test('lint allows no warnings and skips files ESLint ignores', async ({ assert }) => {
  assert.deepEqual(
    listRunnableSteps(planChangedChecks(makeChangedPaths('services/main.ts'))).lint,
    ['pnpm', 'lint']
  )
  // The repository's own lint script carries the zero-warning limit for every caller.
  const manifest = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'))
  assert.include(manifest.scripts.lint, '--max-warnings 0')
  for (const path of ['tests/fixtures/consumer/host.ts', 'tmp/scratch.ts', 'build/index.js'])
    assert.notProperty(listRunnableSteps(planChangedChecks(makeChangedPaths(path))), 'lint', path)
})

test('--static names each selected suite in a skip line instead of running it', ({ assert }) => {
  const plan = planChangedChecks(
    makeChangedPaths('src/service.ts', 'package.json', 'CHANGELOG.md'),
    {
      static: true,
    }
  )

  assert.deepEqual(Object.keys(listRunnableSteps(plan)), [
    'format',
    'lint',
    'typecheck',
    'docs check',
  ])
  for (const [label, skip] of [
    ['docs build', '--static leaves out pnpm docs:build'],
    ['test suite', '--static leaves out pnpm quick:test'],
    ['build', '--static leaves out pnpm build'],
    ['built exports', '--static leaves out pnpm test:built-exports'],
  ])
    assert.deepInclude(plan, { label, skip })
})

test('--static still runs the changed specs on their own', ({ assert }) => {
  const plan = planChangedChecks(
    makeChangedPaths('src/service.ts', 'tests/admission_gate.spec.ts'),
    {
      static: true,
    }
  )

  assert.deepEqual(listRunnableSteps(plan).tests, [
    'pnpm',
    'quick:test',
    '--files=tests/admission_gate.spec.ts',
  ])
  assert.deepInclude(plan, { label: 'test suite', skip: '--static leaves out pnpm quick:test' })
  assert.deepInclude(planChangedChecks(makeChangedPaths('src/service.ts'), { static: true }), {
    label: 'tests',
    skip: 'no test files changed',
  })
})

test('--static plans a spec-only change exactly as the default does', ({ assert }) => {
  assert.deepEqual(
    planChangedChecks(makeChangedPaths('tests/admission_gate.spec.ts'), { static: true }),
    planChangedChecks(makeChangedPaths('tests/admission_gate.spec.ts'))
  )
})

test('an empty change runs nothing and says why', ({ assert }) => {
  const plan = planChangedChecks([])

  assert.deepEqual(listRunnableSteps(plan), {})
  assert.deepInclude(plan, { label: 'tests', skip: 'no files changed' })
})

test('counts executed tests from the Japa summary', ({ assert }) => {
  assert.equal(countExecutedTests('\u001b[2mTests\u001b[22m  335 passed, 2 skipped (337)'), 335)
  assert.equal(countExecutedTests('Tests  14 passed, 1 failed (15)'), 15)
  assert.equal(countExecutedTests('Tests  1 regression (1)'), 1)
  assert.equal(countExecutedTests('Tests  2 passed, 1 regression, 3 skipped (6)'), 3)
  assert.equal(countExecutedTests(' NO TESTS EXECUTED '), 0)
})

test('the package script runs the check:changed entry point', async ({ assert }) => {
  const scripts = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')).scripts

  assert.equal(
    scripts['check:changed'],
    'node --import=@poppinss/ts-exec --enable-source-maps bin/check_changed.ts'
  )
})
