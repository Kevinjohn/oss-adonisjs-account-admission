import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { listSourceFiles } from '../../bin/docs_check.ts'

/** Copy tracked source with its worktree contents and return the copied paths. */
export async function copyTrackedDocsSource(checkout: string, root: string): Promise<string[]> {
  const tracked = await listSourceFiles(checkout, 'tracked')
  for (const file of tracked) {
    const target = join(root, file)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(checkout, file), target)
  }
  return tracked
}
