import {
  inProcessMasonHomes,
  masonChildEnv as childEnv,
  masonClientEnv as clientEnv,
  type MasonHomeOptions,
  MasonHomeRefused,
  masonHomes
} from './masonHome.cjs'
import { BlockedError } from './result'
import { runEnv, runVars } from './runScope'

/**
 * The run's Mason homes (`masonHome.cjs`, the one source of the rule, which
 * the plain JavaScript scripts require too), as the harness reports them: a
 * refusal is Blocked, naming the variable and the path. Every launch of a
 * Mason client, daemon or `mason` command goes through one of these first.
 */
export interface MasonHomes {
  MASON_DAEMON_HOME: string
  MASON_CONFIG: string
  TS_E2E_MASON_HOME: string
}

export type { MasonHomeOptions }

function blocked<T>(check: () => T): T {
  try {
    return check()
  } catch (error) {
    if (error instanceof MasonHomeRefused) throw new BlockedError(error.message)
    throw error
  }
}

/** The run's three homes, checked; Blocked when one is unset, relative or in `~/.mason`. */
export function requireMasonHomes(
  env: NodeJS.ProcessEnv = runVars(),
  options: MasonHomeOptions = {}
): MasonHomes {
  return blocked(() => masonHomes(env, options))
}

/**
 * The environment for a child that may start a Mason client or daemon:
 * `env` (the run's, by default) with its homes checked and present.
 */
export function masonChildEnv(
  env: NodeJS.ProcessEnv = runEnv(),
  options: MasonHomeOptions = {}
): NodeJS.ProcessEnv {
  return blocked(() => childEnv(env, options))
}

/** As masonChildEnv, for a `mason` client command: HOME is `TS_E2E_MASON_HOME`. */
export function masonClientEnv(
  env: NodeJS.ProcessEnv = runEnv(),
  options: MasonHomeOptions = {}
): NodeJS.ProcessEnv {
  return blocked(() => clientEnv(env, options))
}

/**
 * The run's homes, before a Mason client in this process connects: it reads
 * this process's MASON_DAEMON_HOME, and a daemon it starts inherits this
 * process's environment, so its MASON_DAEMON_HOME and MASON_CONFIG must be
 * the run's and its MASON_TARGET and MASON_PIN the run's or none
 * (`masonHome.cjs` inProcessMasonHomes); Blocked otherwise, and this
 * process's environment is left alone.
 */
export function requireInProcessMasonHome(
  env: NodeJS.ProcessEnv = runVars(),
  processEnv: NodeJS.ProcessEnv = process.env,
  options: MasonHomeOptions = {}
): MasonHomes {
  return blocked(() => inProcessMasonHomes(env, processEnv, options))
}
