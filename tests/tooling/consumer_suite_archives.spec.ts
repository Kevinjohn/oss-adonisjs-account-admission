import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import {
  readSuiteInputs,
  suiteRuntimeClosure,
  verifyInstalledArchive,
  verifyOriginalPins,
} from '../../bin/helpers/consumer_suite_archives.ts'

const candidateName = '@kevinjohn/adonisjs-account-admission'
const candidateRepository = 'oss-adonisjs-account-admission'

test('validates the prepared suite archive manifest and installed bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'consumer-suite-archives-'))
  try {
    const archives = []
    for (let index = 0; index < 11; index++) {
      const name = index === 0 ? candidateName : `@suite/companion-${index - 1}`
      const repository = index === 0 ? candidateRepository : `companion-${index - 1}`
      const source = join(directory, `source-${index}`)
      await mkdir(join(source, 'package'), { recursive: true })
      await writeFile(
        join(source, 'package/package.json'),
        JSON.stringify({
          name,
          version: '1.2.3',
          repository: { url: `https://github.com/Kevinjohn/${repository}.git` },
          ...(index === 0 ? { dependencies: { '@suite/companion-0': '^1.2.0' } } : {}),
          ...(index === 1 ? { peerDependencies: { '@suite/companion-1': '1.2.3' } } : {}),
        })
      )
      await writeFile(join(source, 'package/index.js'), `export const companion = ${index}\n`)
      const path = join(directory, `${index}.tgz`)
      execFileSync('tar', ['-czf', path, '-C', source, 'package'])
      archives.push({
        name,
        repository,
        version: '1.2.3',
        commit: `commit-${index}`,
        sha256: createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
        path,
      })
    }
    const archiveManifest = join(directory, 'archives.json')
    await writeFile(archiveManifest, JSON.stringify({ archives }))
    const evidence = join(directory, 'evidence.json')
    const suite = await readSuiteInputs(
      {
        SUITE_CANDIDATE_TARBALL: archives[0].path,
        SUITE_CANDIDATE_SHA256: archives[0].sha256,
        SUITE_ARCHIVES: archiveManifest,
        SUITE_CONSUMER_EVIDENCE: evidence,
      },
      candidateName,
      candidateRepository
    )
    assert.ok(suite)
    const runtimeClosure = await suiteRuntimeClosure(suite.archives, suite.candidate)
    assert.deepEqual(
      runtimeClosure.map(({ name }) => name),
      [candidateName, '@suite/companion-0', '@suite/companion-1']
    )

    const installed = join(directory, 'installed')
    await mkdir(installed)
    await writeFile(
      join(installed, 'package.json'),
      await readFile(join(directory, 'source-0/package/package.json'))
    )
    await writeFile(
      join(installed, 'index.js'),
      await readFile(join(directory, 'source-0/package/index.js'))
    )
    assert.equal(await verifyInstalledArchive(suite.candidate, installed), suite.candidate.sha256)

    await verifyOriginalPins(
      [
        {
          path: 'examples/consumer/package.json',
          value: {
            dependencies: { [candidateName]: 'file:./package.tgz', '@suite/companion-0': '^1.2.0' },
          },
        },
      ],
      suite.archives,
      { path: 'examples/consumer/package.json', name: candidateName }
    )
    await assert.rejects(
      verifyOriginalPins(
        [
          {
            path: 'examples/consumer/package.json',
            value: { dependencies: { '@suite/companion-0': '1.2.2' } },
          },
        ],
        suite.archives
      ),
      /pins @suite\/companion-0/
    )
    await assert.doesNotReject(
      verifyOriginalPins(
        [
          {
            path: suite.candidate.path,
            value: { devDependencies: { '@suite/companion-0': '1.2.2' } },
          },
        ],
        suite.archives
      )
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('rejects partial suite archive environment', async () => {
  await assert.rejects(
    readSuiteInputs(
      { SUITE_CANDIDATE_TARBALL: '/tmp/candidate.tgz' },
      candidateName,
      candidateRepository
    ),
    /Set all suite archive variables/
  )
})
