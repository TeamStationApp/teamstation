// The one place the runner deletes a file it wrote: Paul's approved
// exception (2026-12-08) to the rule that agent-written code never deletes a
// computed path. At the end of each run the runner removes the secret-bearing
// files it created itself (handover.json and gog-keyring.env in the run's
// directory, a stack's handle in the stacks directory), so no secret is left
// on disk. Nothing else is deleted this way, and each delete is held to:
//
// - one plain file name, written by the runner, in a directory the runner
//   made: never a glob, a nested path or `..`;
// - the directory absolute, with no `.` or `..` in it, and a directory
//   itself, not a symbolic link (a link may lead into another run's).
//   `removeOwnFiles`, the end-of-run cleanup, first resolves the directory
//   it was given (realpath) to the real directory the run's files are in,
//   and every rule here then holds for that real directory;
// - the file, with the directory's links resolved (realpath), directly in
//   that directory, and a regular file: a symbolic link (which may lead to
//   another run's file) or a directory is refused, never followed or removed.
//
// A refusal is a HarnessFault naming the path, and nothing is removed.
import { lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

import { HarnessFault } from './secrets.mjs'

/** `error` is "no such file". */
const missing = error => error?.code === 'ENOENT'

/**
 * Removes `name`, a file the runner wrote, from `dir`, the directory it
 * made for it, under the rules above. Answers whether a file was removed
 * (false when it is gone already, or its directory is).
 */
export function removeOwnFile(dir, name) {
  if (
    typeof name !== 'string' ||
    name === '' ||
    name === '.' ||
    name === '..' ||
    basename(name) !== name ||
    name.includes('/') ||
    name.includes('\\')
  ) {
    throw new HarnessFault(
      `refused to remove ${JSON.stringify(name)} from ${dir}: the runner removes only a plain file name it wrote there`
    )
  }
  if (
    typeof dir !== 'string' ||
    !isAbsolute(dir) ||
    normalize(dir) !== dir ||
    dir.split('/').some(part => part === '.' || part === '..')
  ) {
    throw new HarnessFault(
      `refused to remove ${name} from ${dir}: not an absolute directory without . or ..`
    )
  }
  let made
  try {
    made = lstatSync(dir)
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
  if (!made.isDirectory())
    throw new HarnessFault(
      `refused to remove ${name} from ${dir}: ${made.isSymbolicLink() ? 'a symbolic link' : 'not a directory'}, not a directory the runner made`
    )
  const real = realpathSync(dir)
  const path = join(real, name)
  if (dirname(path) !== real)
    throw new HarnessFault(`refused to remove ${path}: not directly in ${real}`)
  let file
  try {
    file = lstatSync(path)
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
  if (!file.isFile())
    throw new HarnessFault(
      `refused to remove ${path}: ${file.isSymbolicLink() ? 'a symbolic link, never followed' : 'not a regular file'}`
    )
  unlinkSync(path)
  return true
}

/**
 * Removes each of `names` from `dir` (removeOwnFile), `dir` resolved first
 * (realpath), so a directory the runner was handed through a symbolic link
 * counts as its own; every name is attempted, whatever became of the one
 * before. Answers each refusal's message (none when all went or were gone).
 */
export function removeOwnFiles(dir, names) {
  let real = dir
  try {
    real = realpathSync(dir)
  } catch (error) {
    // A directory that is gone holds nothing to remove; removeOwnFile says so for each name.
    if (!missing(error))
      return names.map(
        name => `refused to remove ${name} from ${dir}: ${error.message}`
      )
  }
  const refusals = []
  for (const name of names) {
    try {
      removeOwnFile(real, name)
    } catch (error) {
      refusals.push(error instanceof Error ? error.message : String(error))
    }
  }
  return refusals
}
