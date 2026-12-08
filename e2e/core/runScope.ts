import { AsyncLocalStorage } from 'node:async_hooks'

import type { HandedLive } from './maestro'
import type { Shortfall } from './shortfalls'

/**
 * What the devops runner hands one run's scenario, kept for that run alone:
 * a sweep's Mac pass runs several scenarios at once in one process, so
 * nothing here is the process's. `env` is the run's environment (the
 * handover file, the Mason client's paths and daemon, the tools, the
 * target), `null` for a variable unset for this run; `live` its clients;
 * `shortfalls` what its scenario noted.
 */
export interface RunScope {
  env: Record<string, string | null>
  live?: HandedLive
  shortfalls: Shortfall[]
}

const scopes = new AsyncLocalStorage<RunScope>()

/** Runs `fn` as one run: what it (and everything it awaits) reads is this run's. */
export function inRun<T>(
  handed: { env?: Record<string, string | null>; live?: HandedLive },
  fn: () => T
): T {
  return scopes.run(
    { env: handed.env ?? {}, live: handed.live, shortfalls: [] },
    fn
  )
}

/** The run this code is part of, or undefined outside one. */
export function currentRun(): RunScope | undefined {
  return scopes.getStore()
}

/**
 * The environment a run's code reads, and hands the processes it starts:
 * this process's, with the run's variables over it (a `null` one taken
 * away). Outside a run, this process's own.
 */
export function runEnv(): NodeJS.ProcessEnv {
  const run = currentRun()
  if (run == null) return process.env
  const unset = new Set(
    Object.keys(run.env).filter(name => run.env[name] == null)
  )
  return Object.fromEntries(
    [...Object.entries(process.env), ...Object.entries(run.env)].filter(
      (entry): entry is [string, string] =>
        entry[1] != null && !unset.has(entry[0])
    )
  )
}
