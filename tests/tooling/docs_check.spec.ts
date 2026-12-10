import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { checkDocumentation } from '../../bin/docs_check.ts'
import { copyTrackedDocsSource } from '../helpers/docs_source.ts'

test('authored documentation checks pass before generating the public API', async ({
  assert,
  cleanup,
}) => {
  const checkout = fileURLToPath(new URL('../..', import.meta.url))
  const root = await mkdtemp(join(tmpdir(), 'admission-docs-'))
  cleanup(() => rm(root, { recursive: true, force: true }))

  const tracked = await copyTrackedDocsSource(checkout, root)

  await assert.rejects(() => stat(join(root, 'docs/reference/api')), /ENOENT/)
  const markdown = tracked.filter((file) => file.endsWith('.md') && file !== 'CHANGELOG.md')
  const diagnostics = await checkDocumentation(root, markdown)
  assert.deepEqual(diagnostics, [])
})

test.group('Unstaged documentation deletions', (group) => {
  let checkout: string
  group.each.setup(async () => {
    checkout = await mkdtemp(join(tmpdir(), 'admission-docs-checkout-'))
    try {
      execFileSync('git', ['init', '--quiet'], { cwd: checkout })
      await writeFile(join(checkout, 'removed.md'), '# Removed\n')
      await writeFile(join(checkout, 'retained.md'), '# Retained\n')
      execFileSync('git', ['add', '--', 'removed.md', 'retained.md'], { cwd: checkout })
      await rm(join(checkout, 'removed.md'))
    } catch (error) {
      await rm(checkout, { recursive: true, force: true })
      throw error
    }
    return () => rm(checkout, { recursive: true, force: true })
  })

  test('automatic checking omits deleted source and still checks untracked links', async ({
    assert,
  }) => {
    assert.deepEqual(await checkDocumentation(checkout), [])
    await writeFile(join(checkout, 'draft.md'), '[Broken](missing.md)\n')
    assert.deepEqual(await checkDocumentation(checkout), [
      { file: 'draft.md', line: 1, message: 'Missing file: missing.md' },
    ])
  })

  test('links and explicit inputs still report the removed file', async ({ assert }) => {
    await writeFile(join(checkout, 'retained.md'), '[Removed](removed.md)\n')
    assert.deepEqual(await checkDocumentation(checkout), [
      { file: 'retained.md', line: 1, message: 'Missing file: removed.md' },
    ])
    assert.deepEqual(await checkDocumentation(checkout, ['removed.md']), [
      { file: 'removed.md', line: 1, message: 'Cannot read Markdown file: removed.md' },
    ])
  })

  test('a deleted candidate through an escaping parent still fails containment', async ({
    assert,
    cleanup,
  }) => {
    const outside = await mkdtemp(join(tmpdir(), 'admission-docs-outside-'))
    cleanup(() => rm(outside, { recursive: true, force: true }))
    const nested = join(checkout, 'nested')
    await mkdir(nested)
    await writeFile(join(nested, 'source.md'), '# Source\n')
    execFileSync('git', ['add', '--', 'nested/source.md'], { cwd: checkout })
    await rm(nested, { recursive: true })
    await symlink(outside, nested, 'dir')

    assert.deepEqual(await checkDocumentation(checkout), [
      {
        file: 'nested/source.md',
        line: 1,
        message: 'Link points outside the checkout: nested/source.md',
      },
    ])
  })

  test('the tracked source copy includes surviving files only', async ({ assert, cleanup }) => {
    const root = await mkdtemp(join(tmpdir(), 'admission-docs-copy-'))
    cleanup(() => rm(root, { recursive: true, force: true }))
    await writeFile(join(checkout, 'untracked.md'), '# Untracked\n')
    assert.deepEqual(await copyTrackedDocsSource(checkout, root), ['retained.md'])
    assert.equal(await readFile(join(root, 'retained.md'), 'utf8'), '# Retained\n')
    await assert.rejects(() => stat(join(root, 'removed.md')), /ENOENT/)
    await assert.rejects(() => stat(join(root, 'untracked.md')), /ENOENT/)
  })
})
