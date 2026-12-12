// A stack deploys a commit fetched from GitHub, so a command that brings
// one up for this checkout's HEAD refuses before anything is made when no
// branch on origin points at it (`stack up`, a lone `run`; the sweep checks
// the same in checkoutFor). A listing that fails is said with git's own
// words, never taken for an unpushed HEAD.
import { Blocked } from './secrets.mjs'

/** Blocked unless a branch on origin points at `commit`; `exec(file, args)` answers `{ code, stdout, stderr }`. */
export async function requirePushed(exec, checkout, commit) {
  const heads = await exec('git', [
    '-C',
    checkout,
    'ls-remote',
    '--heads',
    'origin'
  ])
  if (heads.code !== 0)
    throw new Blocked(
      `git ls-remote --heads origin failed, so whether HEAD ${commit.slice(0, 7)} is pushed is unknown: ${String(heads.stderr ?? '').trim() || `exit ${heads.code}`}`
    )
  if (
    !String(heads.stdout)
      .split('\n')
      .some(line => line.split(/\s+/)[0] === commit)
  )
    throw new Blocked(
      `no branch on origin points at HEAD ${commit.slice(0, 7)}: a stack deploys only a pushed commit, so push it first or name one with --ref`
    )
}
