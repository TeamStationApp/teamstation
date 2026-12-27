// Coverage from different working trees cannot be combined by line number.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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

/** The file beside a coverage map that names the source it was counted on. */
const stampOf = map => `${map}.source`

/** Marks the coverage map at `map` as counted on `source`. */
export function stampCoverage(map, source) {
  writeFileSync(stampOf(map), source)
}

/**
 * Refuses a coverage map counted on any source but `source`, or marked with
 * none: its lines are another tree's.
 */
export function requireCoverageSource(map, source) {
  const stamp = stampOf(map)
  if (!existsSync(stamp))
    throw new Error(`${map} does not say what source it was counted on`)
  if (readFileSync(stamp, 'utf8') !== source)
    throw new Error(
      `${map} was counted on another source: run its coverage gate again`
    )
}
