// The runner's install stamp: after `npm run e2e.install`, node_modules/.installed-lock
// holds the SHA-256 of the package-lock.json it was installed from. `npm run e2e`
// (e2e/core/cli.ts) forwards to the runner only when the stamp matches the lockfile,
// so a pull that changed the runner's dependencies is noticed before a run.
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The runner's directory, e2e/runner. */
export const RUNNER_ROOT = fileURLToPath(new URL('.', import.meta.url))

/** The stamp file, inside node_modules so that `npm ci` removes it with the packages. */
export const STAMP = join('node_modules', '.installed-lock')

/** The SHA-256 of `root`'s package-lock.json, hex. */
export const lockHash = (root = RUNNER_ROOT) =>
  createHash('sha256')
    .update(readFileSync(join(root, 'package-lock.json')))
    .digest('hex')

/** Writes the stamp for `root`'s current lockfile, and answers it. */
export function writeStamp(root = RUNNER_ROOT) {
  const hash = lockHash(root)
  writeFileSync(join(root, STAMP), `${hash}\n`)
  return hash
}

if (
  process.argv[1] != null &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  console.log(
    `the runner's packages are installed (lockfile ${writeStamp().slice(0, 12)})`
  )
}
