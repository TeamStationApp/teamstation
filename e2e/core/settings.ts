import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { BlockedError } from './result'

/**
 * What the devops runner hands over beside the handoff, in the file
 * `TS_E2E_HANDOVER` names (`<runDir>/handover.json`, mode 0600): the Mason
 * target's origin, the tools' paths, the settings a public repository must
 * not hold, and the testing secrets TeamStation reads itself. Nothing here
 * reads a file of its own: without the runner (`npm run e2e -- run | exec`)
 * nothing is handed over.
 */
export interface SeatSettings {
  origin: string
}

/** The runner's tools, by path: never looked up on PATH. */
export interface HandedTools {
  ffmpeg: string
  ffprobe: string
  tesseract: string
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
  /** The bench's soak block: the `soak` testing secret, parsed. */
  soak?: unknown
  /** The runner's tools. */
  tools?: HandedTools
  /** The Mason target's origin, `''` when the run resolved none. */
  target?: string
  /** The testing secrets TeamStation reads itself, by name. */
  secrets?: Record<string, string>
}

/** The handover file's environment variable. */
export const HANDOVER_ENV = 'TS_E2E_HANDOVER'

/** What a caller outside the devops runner is told. */
export const UNDER_RUNNER =
  'run under the devops runner (npm run e2e -- run | exec)'

/** The handover file the runner named, or undefined outside it. */
export function handoverPath(env = process.env): string | undefined {
  const file = env[HANDOVER_ENV]
  return file == null || file === '' ? undefined : file
}

/** `~/x` as a path under `home`; any other value as it is. */
export function expandHome(value: unknown, home = homedir()): unknown {
  return typeof value === 'string' && value.startsWith('~/')
    ? join(home, value.slice(2))
    : value
}

interface HandoverFile {
  target?: string
  tools?: HandedTools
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
    ...(raw.tools == null ? {} : { tools: raw.tools }),
    ...(raw.target == null ? {} : { target: raw.target }),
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
