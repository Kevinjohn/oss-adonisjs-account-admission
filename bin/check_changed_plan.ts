/** A file changed since the merge-base. Deleted files select checks but are never passed to tools. */
export interface ChangedFile {
  path: string
  deleted: boolean
}

/** One `pnpm` command run by `pnpm check:changed`. */
export interface ChangedCheckStep {
  label: string
  command: string[]
  /** Report the number of tests the step executed. */
  countsTests?: boolean
  /** Fail when the step executes no tests: its file filter is wrong. */
  requiresTests?: boolean
}

export interface SkippedCheckStep {
  label: string
  skip: string
}

export type PlannedCheckStep = ChangedCheckStep | SkippedCheckStep

type BuildCheckStepOptions = Omit<ChangedCheckStep, 'label' | 'command'>

const dependencyFiles = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']
// Formatter configuration (and package.json, which pins Prettier) can change any file's format.
const formatterInputs = [
  /^\.prettierrc/,
  /^\.prettierignore$/,
  /^\.editorconfig$/,
  /^package\.json$/,
]

// Match the documentation workflow inputs, including repository-wide Markdown links.
const docsInputs = [
  'index.ts',
  'configure.ts',
  'bin/docs_check.ts',
  'typedoc.json',
  'tsconfig.json',
  '.github/workflows/docs.yml',
  ...dependencyFiles,
]
const isDocsInput = (path: string) =>
  path.endsWith('.md') ||
  docsInputs.includes(path) ||
  /^(docs|\.vitepress|patches|src|providers|services|commands|stubs)\//.test(path)

const isSpec = (path: string) => /^tests\/.+\.spec\.ts$/.test(path)
const isTypeScript = (path: string) => /\.[cm]?tsx?$/.test(path)
const isEslintIgnored = (path: string) => /^(build|tests\/fixtures|tmp)\//.test(path)
const isLintable = (path: string) =>
  (/\.[cm]?[jt]sx?$/.test(path) && !isEslintIgnored(path)) || dependencyFiles.includes(path)

/** Files that cannot change the built package: specs, workflows, docs, stories and root Markdown. */
function isOutsidePackage(path: string): boolean {
  return /^(docs|tests|user-stories|\.github)\//.test(path) || /^[^/]+\.md$/.test(path)
}

export interface PlanOptions {
  /** Leave out whole suites and builds so one shared run can cover them for a batch. */
  static?: boolean
}

/** Map the changed files to the repository scripts that check them. */
export function planChangedChecks(
  changes: ChangedFile[],
  { static: staticOnly = false }: PlanOptions = {}
): PlannedCheckStep[] {
  const paths = changes.map((change) => change.path)
  const present = changes.filter((change) => !change.deleted).map((change) => change.path)
  const formattable = present.filter((path) => path !== 'pnpm-lock.yaml')
  const specs = present.filter(isSpec)
  const shouldRunFullSuite = specs.length < changes.length
  const docsChanged = paths.some(isDocsInput)
  const packageChanged = paths.some((path) => !isOutsidePackage(path))
  const formatAll = paths.some((path) => formatterInputs.some((input) => input.test(path)))

  const buildCheckStep = (
    when: boolean,
    reason: string,
    label: string,
    command: string[],
    options: BuildCheckStepOptions = {}
  ): PlannedCheckStep => (when ? { label, command, ...options } : { label, skip: reason })
  // Under --static, report selected whole suites and builds as skipped.
  const buildSuiteStep = (
    when: boolean,
    reason: string,
    label: string,
    command: string[],
    stepOptions: BuildCheckStepOptions = {}
  ): PlannedCheckStep =>
    when && staticOnly
      ? { label, skip: `--static leaves out ${command.join(' ')}` }
      : buildCheckStep(when, reason, label, command, stepOptions)
  const specsOnly = buildCheckStep(
    specs.length > 0,
    changes.length > 0 ? 'no test files changed' : 'no files changed',
    'tests',
    ['pnpm', 'quick:test', ...specs.map((path) => `--files=${path}`)],
    { countsTests: true, requiresTests: true }
  )

  return [
    formatAll
      ? { label: 'format', command: ['pnpm', 'format:check'] }
      : buildCheckStep(formattable.length > 0, 'no changed files to format', 'format', [
          'pnpm',
          'exec',
          'prettier',
          '--check',
          '--ignore-unknown',
          '--no-error-on-unmatched-pattern',
          '--',
          ...formattable,
        ]),
    // The repository's own lint script carries the zero-warning limit for every caller.
    buildCheckStep(paths.some(isLintable), 'no lintable files changed', 'lint', ['pnpm', 'lint']),
    buildCheckStep(
      paths.some(
        (path) =>
          (isTypeScript(path) && !isEslintIgnored(path)) ||
          path === 'tsconfig.json' ||
          dependencyFiles.includes(path)
      ),
      'no TypeScript or type configuration changed',
      'typecheck',
      ['pnpm', 'typecheck']
    ),
    buildCheckStep(docsChanged, 'no documentation inputs changed', 'docs check', [
      'pnpm',
      'docs:check',
    ]),
    buildSuiteStep(docsChanged, 'no documentation inputs changed', 'docs build', [
      'pnpm',
      'docs:build',
    ]),
    ...(!shouldRunFullSuite
      ? [specsOnly]
      : staticOnly
        ? [{ label: 'test suite', skip: '--static leaves out pnpm quick:test' }, specsOnly]
        : [
            {
              label: 'tests',
              command: ['pnpm', 'quick:test'],
              countsTests: true,
              requiresTests: true,
            },
          ]),
    buildSuiteStep(packageChanged, 'no package source changed', 'build', ['pnpm', 'build']),
    buildSuiteStep(
      packageChanged,
      'no package source changed',
      'built exports',
      ['pnpm', 'test:built-exports'],
      { countsTests: true, requiresTests: true }
    ),
  ]
}

/** Count the tests a Japa run executed from its summary line; 0 when none ran. */
export function countExecutedTests(output: string): number {
  // eslint-disable-next-line no-control-regex
  const summary = output.replace(/\u001b\[[0-9;]*m/g, '').match(/^\s*Tests\s+(.+)$/m)?.[1] ?? ''
  return [...summary.matchAll(/(\d+) (passed|failed|regression)/g)].reduce(
    (total, match) => total + Number(match[1]),
    0
  )
}
