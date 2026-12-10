export const consumerUsage =
  'Use --profile=floor|latest|all --database=sqlite|pg|all [--package=<tgz>] [--offline]'

export interface ConsumerOptions {
  profiles: Array<'floor' | 'latest'>
  databases: Array<'sqlite' | 'pg'>
  packagePath?: string
  offline: boolean
}

const choices = {
  profile: ['floor', 'latest', 'all'],
  database: ['sqlite', 'pg', 'all'],
} as const

/** Parse `test:consumer` arguments; unknown, repeated or invalid arguments are errors. */
export function parseConsumerArgs(argv: string[]): ConsumerOptions {
  const values = new Map<string, string>()
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (!match) throw new Error(`Unexpected argument ${arg}`)
    // --candidate-tarball is the older name for --package.
    const key = match[1] === 'candidate-tarball' ? 'package' : match[1]
    if (values.has(key)) throw new Error(`Pass --${key} once`)
    values.set(key, match[2] ?? '')
  }
  for (const key of values.keys())
    if (!['profile', 'database', 'package', 'offline'].includes(key))
      throw new Error(`Unknown argument --${key}`)

  const profile = values.get('profile') ?? 'all'
  const database = values.get('database') ?? 'all'
  if (!(choices.profile as readonly string[]).includes(profile))
    throw new Error(`Unknown profile ${profile}`)
  if (!(choices.database as readonly string[]).includes(database))
    throw new Error(`Unknown database ${database}`)
  if (values.get('package') === '') throw new Error('--package needs a tarball path')
  if (values.has('offline') && values.get('offline') !== '')
    throw new Error('--offline takes no value')
  const offline = values.has('offline')
  // Cached metadata cannot say which release is newest.
  if (offline && profile !== 'floor') throw new Error('--offline needs --profile=floor')

  return {
    profiles: profile === 'all' ? ['floor', 'latest'] : [profile as 'floor' | 'latest'],
    databases: database === 'all' ? ['sqlite', 'pg'] : [database as 'sqlite' | 'pg'],
    packagePath: values.get('package'),
    offline,
  }
}

/** The exit code for a failed run: 130 or 143 when a signal stopped it, otherwise 1. */
export function failureExitCode(signal: NodeJS.Signals | undefined): number {
  if (signal === 'SIGINT') return 130
  if (signal === 'SIGTERM') return 143
  return 1
}

export interface PostgresSettings {
  host: string
  port: number
  user: string
  password: string
  database: string
}

/**
 * The external PostgreSQL connection from `DB_*`. Every setting must be present, so the `pg`
 * client never falls back to ambient `PG*` variables or defaults. The password may be empty.
 */
export function postgresSettings(env: NodeJS.ProcessEnv): PostgresSettings {
  if (env.CONSUMER_PG_EXTERNAL !== '1')
    throw new Error(
      'PostgreSQL consumer runs need CONSUMER_PG_EXTERNAL=1 and the DB_* settings; without PostgreSQL, pass --database=sqlite'
    )
  const missing = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_DATABASE'].filter((name) => !env[name])
  if (env.DB_PASSWORD === undefined) missing.push('DB_PASSWORD')
  if (missing.length) throw new Error(`Set ${missing.join(', ')} for the PostgreSQL consumer run`)
  const port = Number(env.DB_PORT)
  if (!/^\d+$/.test(env.DB_PORT!) || port < 1 || port > 65535)
    throw new Error(`DB_PORT must be a TCP port, found ${env.DB_PORT}`)
  return {
    host: env.DB_HOST!,
    port,
    user: env.DB_USER!,
    password: env.DB_PASSWORD!,
    database: env.DB_DATABASE!,
  }
}

type Version = [number, number, number]

function lowerBound(alternative: string, range: string): Version {
  const match = /^\^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(alternative.trim())
  if (!match) throw new Error(`Only caret ranges are supported, found ${range}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compare(left: Version, right: Version): number {
  for (const [index, part] of left.entries())
    if (part !== right[index]) return part > right[index] ? 1 : -1
  return 0
}

const caretAlternatives = (range: string) =>
  range.split('||').map((alternative) => lowerBound(alternative, range))

const satisfies = (version: Version, range: string) =>
  caretAlternatives(range).some((bound) => bound[0] === version[0] && compare(version, bound) >= 0)

/**
 * The lowest version inside `declared` that also meets every requirement the other floor peers
 * place on it, and which requirements raised it above the declared floor.
 */
export function effectiveFloor(
  declared: string,
  requirements: Array<{ from: string; range: string }>
): { version: string; raisedBy: string[] } {
  const [declaredFloor, ...others] = caretAlternatives(declared)
  if (others.length) throw new Error(`Expected one caret range, found ${declared}`)
  let floor = declaredFloor
  const raisedBy: string[] = []
  for (const { from, range } of requirements) {
    if (satisfies(floor, range)) continue
    const raised = caretAlternatives(range)
      .filter((bound) => bound[0] === floor[0] && compare(bound, floor) > 0)
      .sort(compare)[0]
    if (!raised) throw new Error(`${from} needs ${range}, outside the declared range ${declared}`)
    floor = raised
    raisedBy.push(`${from} (${range})`)
  }
  const unmet = requirements.find(({ range }) => !satisfies(floor, range))
  if (unmet) throw new Error(`No floor meets ${declared} and ${unmet.from} (${unmet.range})`)
  return { version: floor.join('.'), raisedBy }
}
