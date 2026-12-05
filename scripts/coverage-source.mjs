// Coverage from different working trees cannot be combined by line number.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function coverageSource(pathspec = [], root = process.cwd()) {
  const hash = createHash('sha256')
  const git = args =>
    execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 })
  hash.update(git(['rev-parse', 'HEAD']))
  hash.update(
    git([
      'diff',
      '--full-index',
      '--binary',
      '--no-ext-diff',
      'HEAD',
      '--',
      ...pathspec
    ])
  )
  const files = git([
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    ...pathspec
  ])
    .toString()
    .split('\0')
    .filter(Boolean)
  for (const file of files) {
    hash.update(file + '\0')
    hash.update(
      createHash('sha256')
        .update(readFileSync(resolve(root, file)))
        .digest()
    )
  }
  return hash.digest('hex')
}
