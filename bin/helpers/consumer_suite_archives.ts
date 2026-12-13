import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

export type SuiteArchive = {
  name: string
  repository: string
  version: string
  commit: string
  sha256: string
  path: string
}

export type SuiteInputs = {
  candidate: SuiteArchive
  archives: SuiteArchive[]
  evidencePath: string
}

const suiteEnvironment = [
  'SUITE_CANDIDATE_TARBALL',
  'SUITE_CANDIDATE_SHA256',
  'SUITE_ARCHIVES',
  'SUITE_CONSUMER_EVIDENCE',
] as const

async function digest(path: string) {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

async function archiveManifest(path: string): Promise<Record<string, unknown>> {
  const { execFileSync } = await import('node:child_process')
  return JSON.parse(
    execFileSync('tar', ['-xOf', path, 'package/package.json'], { encoding: 'utf8' })
  )
}

export async function readSuiteInputs(
  env: NodeJS.ProcessEnv,
  candidateName: string,
  repository: string
): Promise<SuiteInputs | undefined> {
  const values = suiteEnvironment.map((key) => env[key])
  if (values.every((value) => value === undefined)) return undefined
  const missing = suiteEnvironment.filter((key) => !env[key])
  if (missing.length)
    throw new Error(`Set all suite archive variables; missing ${missing.join(', ')}`)

  const [candidatePath, expectedCandidateHash, archiveManifestPath, evidencePath] =
    values as string[]
  for (const [key, path] of [
    ['SUITE_CANDIDATE_TARBALL', candidatePath],
    ['SUITE_ARCHIVES', archiveManifestPath],
    ['SUITE_CONSUMER_EVIDENCE', evidencePath],
  ] as const)
    if (!isAbsolute(path)) throw new Error(`${key} must be an absolute path`)
  if (!/^[a-f0-9]{64}$/.test(expectedCandidateHash))
    throw new Error('SUITE_CANDIDATE_SHA256 must be a lowercase SHA-256 digest')

  const parsed = JSON.parse(await readFile(archiveManifestPath, 'utf8')) as {
    archives?: SuiteArchive[]
  }
  if (!Array.isArray(parsed.archives) || parsed.archives.length !== 11)
    throw new Error('SUITE_ARCHIVES must contain all 11 archives')
  const names = new Set<string>()
  for (const archive of parsed.archives) {
    if (
      !archive.name ||
      !archive.repository ||
      !archive.version ||
      !archive.commit ||
      !archive.path
    )
      throw new Error('Each suite archive needs name, repository, version, commit, sha256 and path')
    if (names.has(archive.name)) throw new Error(`Duplicate suite archive ${archive.name}`)
    names.add(archive.name)
    if (!isAbsolute(archive.path) || !/^[a-f0-9]{64}$/.test(archive.sha256))
      throw new Error(`Invalid absolute path or SHA-256 digest for ${archive.name}`)
    if ((await digest(archive.path)) !== archive.sha256)
      throw new Error(`Suite archive digest mismatch for ${archive.name}`)
    const manifest = await archiveManifest(archive.path)
    if (manifest.name !== archive.name || manifest.version !== archive.version)
      throw new Error(`Suite archive manifest mismatch for ${archive.name}`)
    const manifestRepository = (manifest.repository as { url?: string } | undefined)?.url ?? ''
    if (!manifestRepository.includes(archive.repository))
      throw new Error(`Suite archive repository mismatch for ${archive.name}`)
  }

  const candidate = parsed.archives.find((archive) => archive.name === candidateName)
  if (!candidate || candidate.repository !== repository || candidate.path !== candidatePath)
    throw new Error(`Candidate archive entry does not match ${repository}/${candidateName}`)
  if (
    candidate.sha256 !== expectedCandidateHash ||
    (await digest(candidatePath)) !== expectedCandidateHash
  )
    throw new Error('Candidate tarball SHA-256 does not match the suite manifest')
  const evidenceInfo = await stat(evidencePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (evidenceInfo?.isDirectory()) throw new Error('SUITE_CONSUMER_EVIDENCE must be a file path')
  return { candidate, archives: parsed.archives, evidencePath }
}

/** Verify an installed suite package has the expected identity and bytes from its archive. */
export async function verifyInstalledArchive(archive: SuiteArchive, installedRoot: string) {
  const { execFileSync } = await import('node:child_process')
  const installed = JSON.parse(await readFile(join(installedRoot, 'package.json'), 'utf8'))
  const packed = await archiveManifest(archive.path)
  if (installed.name !== archive.name || installed.version !== archive.version)
    throw new Error(`Installed package identity mismatch for ${archive.name}`)
  if (packed.name !== installed.name || packed.version !== installed.version)
    throw new Error(`Installed package archive mismatch for ${archive.name}`)
  const packedFiles = execFileSync('tar', ['-tzf', archive.path], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((file) => file.startsWith('package/') && !file.endsWith('/'))
    .map((file) => file.slice('package/'.length))
    .sort()
  const { readdir } = await import('node:fs/promises')
  const installedFiles: string[] = []
  const visit = async (directory: string, prefix = '') => {
    for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const relative = join(prefix, entry.name)
      if (entry.isDirectory()) await visit(directory, relative)
      else if (entry.isFile()) installedFiles.push(relative)
    }
  }
  await visit(installedRoot)
  installedFiles.sort()
  if (packedFiles.join('\0') !== installedFiles.join('\0'))
    throw new Error(`Installed package file set differs from suite archive ${archive.name}`)
  for (const file of packedFiles) {
    const packedBytes = execFileSync('tar', ['-xOf', archive.path, `package/${file}`])
    const installedBytes = await readFile(join(installedRoot, file))
    if (!packedBytes.equals(installedBytes))
      throw new Error(`Installed package bytes differ from suite archive ${archive.name}: ${file}`)
  }
  return archive.sha256
}

export async function verifyOriginalPins(
  manifests: Array<{ path: string; value: Record<string, unknown> }>,
  archives: SuiteArchive[],
  fixtureSelfReference?: { path: string; name: string }
) {
  const versions = new Map(archives.map((archive) => [archive.name, archive.version]))
  for (const { path, value } of manifests) {
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      const dependencies = value[field] as Record<string, string> | undefined
      for (const [name, pin] of Object.entries(dependencies ?? {})) {
        const version = versions.get(name)
        if (!version) continue
        if (
          fixtureSelfReference?.path === path &&
          fixtureSelfReference.name === name &&
          pin.startsWith('file:')
        )
          continue
        const matches = [...pin.matchAll(/(\d+\.\d+\.\d+(?:-[\w.-]+)?)/g)]
        const pinned = matches.at(-1)?.[1]
        const range = pin.trim()
        const compatible =
          pinned === version ||
          (pinned !== undefined &&
            (range.startsWith('^') || range.startsWith('~')) &&
            (() => {
              const [major, minor, patch] = pinned.split('.').map(Number)
              const [actualMajor, actualMinor, actualPatch] = version.split('.').map(Number)
              if (actualMajor !== major || actualMinor < minor) return false
              if (range.startsWith('~') && actualMinor !== minor) return false
              if (range.startsWith('^') && major === 0 && actualMinor !== minor) return false
              return actualMinor !== minor || actualPatch >= patch
            })())
        if (!compatible)
          throw new Error(`${path} pins ${name} to ${pin}, but suite archive is ${version}`)
      }
    }
  }
}

export function suiteDependencies(archives: SuiteArchive[]) {
  return Object.fromEntries(archives.map((archive) => [archive.name, `file:${archive.path}`]))
}

export async function suiteRuntimeClosure(archives: SuiteArchive[], candidate: SuiteArchive) {
  const manifests = new Map<string, Record<string, unknown>>()
  for (const archive of archives) manifests.set(archive.name, await archiveManifest(archive.path))
  const selected = new Set<string>()
  const visit = (name: string) => {
    if (selected.has(name)) return
    selected.add(name)
    const manifest = manifests.get(name)
    if (!manifest) return
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      const dependencies = manifest[field] as Record<string, string> | undefined
      for (const dependency of Object.keys(dependencies ?? {}))
        if (manifests.has(dependency)) visit(dependency)
    }
  }
  visit(candidate.name)
  return archives.filter((archive) => selected.has(archive.name))
}

export function suiteOverrides(archives: SuiteArchive[]) {
  return Object.fromEntries(archives.map((archive) => [archive.name, `file:${archive.path}`]))
}
