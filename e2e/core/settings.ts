import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { requireInProcessMasonHome, requireMasonHomes } from './masonHome'
import { BlockedError } from './result'
import { runVars } from './runScope'

/**
 * What the end-to-end runner hands over beside the handoff, in the file
 * `TS_E2E_HANDOVER` names (`<runDir>/handover.json`, mode 0600): the Mason
 * target's origin, the tools' paths, the settings a public repository must
 * not hold, and the testing secrets TeamStation reads itself. Nothing here
 * reads a file of its own: without the runner (`npm run e2e -- run | exec`)
 * nothing is handed over.
 */
export interface SeatSettings {
  origin: string
}

export interface HandedSettings {
  mailbox?: string
  seats?: Record<string, SeatSettings>
  seatCommand?: string
  /** Where the tester seat's `baseline` manifest is, mode 0600, on this machine. */
  seatManifest?: string
  judgeBudgetUsd?: number
  /** The gog keyring the runner wrote into the run directory (0600). */
  gogEnvFile?: string
  /** The bench camera's stream: the `webcam` testing secret. */
  webcam?: { url: string }
  /** The capture card's stream of the TV tagged `tv-picture`: the `benchTv` testing secret. */
  benchTv?: { url: string }
  /** The testing secrets the spec declares, by name. */
  secrets?: Record<string, string>
}

/** The handover file's environment variable. */
export const HANDOVER_ENV = 'TS_E2E_HANDOVER'

/** What a caller outside the end-to-end runner is told. */
export const UNDER_RUNNER =
  'run under the end-to-end runner (npm run e2e -- run | exec)'

/**
 * A variable the end-to-end runner sets for this run (`runScope.ts`
 * `runVar`); Blocked, naming it, outside the runner.
 */
export function requireHanded(name: string, env = runVars()): string {
  const value = env[name]
  if (value == null || value === '') {
    throw new BlockedError(`${name} is not set: ${UNDER_RUNNER}`)
  }
  return value
}

/**
 * The `mason` binary the runner handed (MASON_CLI_BIN), the one installed
 * on the machine, which the runner alone looks for: never without the run's
 * Mason homes (`masonHome.ts`), which whatever spawns it hands on
 * (masonChildEnv, or masonClientEnv for a client command).
 */
export function requireMasonBin(env = runVars()): string {
  const bin = requireHanded('MASON_CLI_BIN', env)
  requireMasonHomes(env)
  return bin
}

/**
 * The `@edge.app/mason` package directory the runner handed
 * (MASON_CLI_ROOT), for a client loaded into this process: only when the
 * run's Mason homes are set and this process's MASON_DAEMON_HOME, which that
 * client reads, is the run's (`masonHome.ts` requireInProcessMasonHome).
 */
export function requireMasonRoot(env = runVars()): string {
  const root = requireHanded('MASON_CLI_ROOT', env)
  requireInProcessMasonHome(env)
  return root
}

/** The handover file the runner named for this run, or undefined outside it. */
export function handoverPath(env = runVars()): string | undefined {
  const file = env[HANDOVER_ENV]
  return file == null || file === '' ? undefined : file
}

/** `~/x` as a path under `home`; any other value as it is. */
export function expandHome(value: unknown, home = homedir()): unknown {
  return typeof value === 'string' && value.startsWith('~/')
    ? join(home, value.slice(2))
    : value
}

/**
 * handover.json as TeamStation reads it: its settings and secrets. Its
 * `target` and `tools` are not read: the target comes as MASON_URL, the
 * tools' paths through the run's environment (`tools.ts`), the one channel
 * each.
 */
interface HandoverFile {
  settings?: Record<string, unknown>
  secrets?: Record<string, string>
}

/**
 * The handed settings: the file `TS_E2E_HANDOVER` names, `{}` without one.
 * Nothing else is read; `~/` in a setting's path is expanded.
 */
export function loadSettings(path = handoverPath()): HandedSettings {
  if (path == null || !existsSync(path)) return {}
  const raw = JSON.parse(readFileSync(path, 'utf8')) as HandoverFile
  const settings = Object.fromEntries(
    Object.entries(raw.settings ?? {}).map(([key, value]) => [
      key,
      expandHome(value)
    ])
  ) as HandedSettings
  return {
    ...settings,
    ...(raw.secrets == null ? {} : { secrets: raw.secrets })
  }
}

/** A handed testing secret by name; Blocked when the runner handed none. */
export function readSecret(settings: HandedSettings, name: string): string {
  const value = settings.secrets?.[name]
  if (typeof value !== 'string' || value === '') {
    throw new BlockedError(
      `secret "${name}" was not handed over: ${UNDER_RUNNER}`
    )
  }
  return value
}

export function hasSecret(settings: HandedSettings, name: string): boolean {
  try {
    readSecret(settings, name)
    return true
  } catch {
    return false
  }
}
