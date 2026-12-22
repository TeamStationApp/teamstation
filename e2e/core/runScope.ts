import { AsyncLocalStorage } from 'node:async_hooks'

import type { HandedLive } from './maestro'
import type { Shortfall } from './shortfalls'

/**
 * What the end-to-end runner hands one run's scenario, kept for that run alone:
 * a sweep's Mac pass runs several scenarios at once in one process, so
 * nothing here is the process's. `env` is the run's environment (the
 * handover file, the Mason client's paths and daemon, the tools, the
 * target), `null` for a variable unset for this run; `live` its clients;
 * `shortfalls` what its scenario noted; `toolOutputDir` where its tools'
 * output files go (`cappedText.ts` toolOutputDir), set by the harness.
 */
export interface RunScope {
  env: Record<string, string | null>
  live?: HandedLive
  shortfalls: Shortfall[]
  toolOutputDir?: string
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
 * One variable as this run sees it: the run's own (undefined when the run
 * unsets it), else this process's. A lookup, not a copy: for reading a
 * variable, where runEnv() is for handing a child its whole environment.
 */
export function runVar(name: string): string | undefined {
  const own = currentRun()?.env
  if (own != null && Object.hasOwn(own, name)) return own[name] ?? undefined
  return process.env[name]
}

/**
 * The run's variables read one by one through runVar, as an environment
 * a reader indexes by name (`env.MASON_URL`). It lists nothing and copies
 * nothing: to start a child process, hand it runEnv().
 */
export function runVars(): NodeJS.ProcessEnv {
  const vars: NodeJS.ProcessEnv = {}
  return new Proxy(vars, {
    get: (_target, name) =>
      typeof name === 'string' ? runVar(name) : undefined
  })
}

/**
 * The environment a run's code hands the processes it starts: this
 * process's, with the run's variables over it (a `null` one taken away).
 * Outside a run, this process's own. Copied on each call: to read one
 * variable, use runVar.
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
