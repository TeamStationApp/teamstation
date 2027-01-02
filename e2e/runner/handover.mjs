// What the runner hands TeamStation beside the handoff: a file and an
// environment, for the harness (in the runner's own process) and for every
// process it, or `npm run e2e -- exec`, starts.
//
// The file is `<runDir>/handover.json`, mode 0600: the Mason target's origin
// (`''` without one), the tools' paths, the handed settings, and the
// testing secrets the spec declares (`exec`: those its command names or is
// handed), and no other: the test sees only the secrets its spec declares.
// The gog keyring, when
// the run has it, goes to `<runDir>/gog-keyring.env` (0600) and
// `settings.gogEnvFile` names it.
//
// The environment: TS_E2E_HANDOVER (the file), MASON_CLI_ROOT and
// MASON_CLI_BIN (the runner's client package and the installed binary), the run's Mason
// homes (mason.mjs runMasonHomes, never `~/.mason`): MASON_DAEMON_HOME,
// MASON_CONFIG and TS_E2E_MASON_HOME (the HOME a `mason` client command such
// as `mason ssh` runs with), MASON_DAEMON (the run's local daemon),
// TS_E2E_FFMPEG, TS_E2E_FFPROBE and TS_E2E_TESSERACT (the runner's tools),
// and, only with a target, MASON_URL and MASON_API_KEY: a run gets one only
// when it needs the Mason client (a device role, or a pool stack's machine
// its rigs reach by `mason ssh`), and `exec` when it resolves. The runner never
// sets, overrides or unsets TS_FFMPEG, TS_FFPROBE, TS_TESSERACT or PATH: a
// caller's pinned FFmpeg reaches the harness unchanged. The previous values
// come back when the scenario ends; both files go, by their own paths, in
// the run's releases.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { refuseNodeMason } from './mason.mjs'
import { removeOwnFiles } from './ownFiles.mjs'
import { HarnessFault } from './secrets.mjs'
import { mailbox } from './site.mjs'
import { ffprobeSource } from './tools.mjs'

/** The handover file's name in a run directory. */
export const HANDOVER_FILE = 'handover.json'

/** The gog keyring's file in a run directory. */
export const GOG_KEYRING_FILE = 'gog-keyring.env'

/** The testing secrets the handover carries in its settings, never among its secrets: `gogKeyring` (a file), `webcam` (`settings.webcam.url`) and `benchTv` (`settings.benchTv.url`). */
export const SETTINGS_SECRETS = ['gogKeyring', 'webcam', 'benchTv']

/** The handed secrets: the declared names the run has, and no other, as strings (an object as its JSON). */
export function handedSecrets(secrets = {}, declared = []) {
  const out = {}
  for (const name of new Set(declared)) {
    const value = secrets[name]
    if (value != null && value !== '')
      out[name] =
        typeof value === 'object' ? JSON.stringify(value) : String(value)
  }
  return out
}

/**
 * The handed settings from the runner's settings and the fetched secrets:
 * `{ mailbox?, seats, seatCommand, seatManifest, judgeBudgetUsd, gogEnvFile?,
 * webcam?: { url }, benchTv?: { url } }`.
 */
export function handedSettings(config, secrets = {}, { gogEnvFile } = {}) {
  // No mailbox when Mason holds none: the harness's own check (requireMailbox) blocks a scenario that needs one.
  const box = mailbox()
  return {
    ...(box === '' ? {} : { mailbox: box }),
    seats: config.seats ?? {},
    seatCommand: config.seatCommand,
    seatManifest: config.seatManifest,
    judgeBudgetUsd: config.judgeBudgetUsd,
    ...(gogEnvFile == null ? {} : { gogEnvFile }),
    ...(secrets.webcam == null
      ? {}
      : { webcam: { url: String(secrets.webcam) } }),
    ...(secrets.benchTv == null
      ? {}
      : { benchTv: { url: String(secrets.benchTv) } })
  }
}

/**
 * Writes the handover into `runDir`: handover.json (0600) and, with a gog
 * keyring, gog-keyring.env (0600). Answers `{ file, keyringFile?, handover,
 * remove }`; `remove` deletes both, once, from `runDir` alone, resolved
 * (ownFiles.mjs removeOwnFiles: the approved exception for the
 * secret-bearing files the runner wrote; a linked file or another run's is
 * refused), attempting both and then throwing a HarnessFault naming every
 * refusal.
 */
export function writeHandover({
  runDir,
  target,
  tools,
  config,
  secrets = {},
  declared = []
}) {
  const file = join(runDir, HANDOVER_FILE)
  const keyringFile =
    secrets.gogKeyring == null ? undefined : join(runDir, GOG_KEYRING_FILE)
  if (keyringFile != null)
    writeFileSync(keyringFile, String(secrets.gogKeyring), { mode: 0o600 })
  const handover = {
    target: target?.origin ?? '',
    tools,
    // Where the handed ffprobe came from: the pinned package's, or PATH's when that one does not start here (tools.mjs).
    toolSources: { ffprobe: ffprobeSource(tools.ffprobe) },
    settings: handedSettings(config, secrets, { gogEnvFile: keyringFile }),
    secrets: handedSecrets(secrets, declared)
  }
  writeFileSync(file, `${JSON.stringify(handover, null, 2)}\n`, { mode: 0o600 })
  let removed = false
  // Both files are attempted, the run directory resolved first (a linked --run-dir is the run's own); a refusal of either is a HarnessFault naming each, once both were tried.
  const remove = () => {
    if (removed) return
    removed = true
    const refusals = removeOwnFiles(runDir, [
      HANDOVER_FILE,
      ...(keyringFile == null ? [] : [GOG_KEYRING_FILE])
    ])
    if (refusals.length > 0) throw new HarnessFault(refusals.join('; '))
  }
  return {
    file,
    ...(keyringFile == null ? {} : { keyringFile }),
    handover,
    remove
  }
}

/** The variables the runner never touches: a caller's pinned FFmpeg and PATH pass through as they are. */
export const UNTOUCHED = ['TS_FFMPEG', 'TS_FFPROBE', 'TS_TESSERACT', 'PATH']

/**
 * The handover's environment: name to value, MASON_URL and MASON_API_KEY
 * only with a target. `daemon` is the run's local daemon name; `homes` the
 * run's Mason homes, each refused inside `~/.mason` (mason.mjs refuseNodeMason).
 */
export function handoverEnv({
  file,
  tools,
  clientRoot,
  bin,
  homes,
  daemon,
  target
}) {
  const vars = {
    TS_E2E_HANDOVER: file,
    MASON_CLI_ROOT: clientRoot,
    MASON_CLI_BIN: bin,
    MASON_DAEMON_HOME: refuseNodeMason(
      homes?.daemon,
      "the handover's MASON_DAEMON_HOME"
    ),
    MASON_CONFIG: refuseNodeMason(homes?.config, "the handover's MASON_CONFIG"),
    TS_E2E_MASON_HOME: refuseNodeMason(
      homes?.cli,
      "the handover's TS_E2E_MASON_HOME"
    ),
    MASON_DAEMON: daemon,
    TS_E2E_FFMPEG: tools.ffmpeg,
    TS_E2E_FFPROBE: tools.ffprobe,
    TS_E2E_TESSERACT: tools.tesseract,
    ...(target == null
      ? {}
      : { MASON_URL: target.origin, MASON_API_KEY: target.key })
  }
  for (const [name, value] of Object.entries(vars)) {
    if (typeof value !== 'string' || value === '')
      throw new HarnessFault(`the handover's ${name} is empty`)
    if (UNTOUCHED.includes(name))
      throw new HarnessFault(`the handover never sets ${name}`)
  }
  return vars
}

/**
 * Sets `vars` in `env` (`exec`'s copy for the one child process it
 * starts, never this process's own) and answers a function that puts back
 * each previous value, deleting those that were unset. Without a target, a
 * caller's MASON_URL and MASON_API_KEY are taken away for the command too,
 * so nothing reaches a target the run did not resolve.
 */
export function applyEnv(env, vars, { clear = [] } = {}) {
  const names = [...new Set([...Object.keys(vars), ...clear])]
  const before = Object.fromEntries(
    names.map(name => [name, Object.hasOwn(env, name) ? env[name] : undefined])
  )
  for (const name of clear) if (!Object.hasOwn(vars, name)) delete env[name]
  for (const [name, value] of Object.entries(vars)) env[name] = value
  let restored = false
  return () => {
    if (restored) return
    restored = true
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete env[name]
      else env[name] = value
    }
  }
}

/**
 * A run's environment as the harness takes it (`live.env`): `vars`, and
 * each of `clear` it does not set as `null`, which the harness reads as
 * unset for that run alone. Nothing here touches a process's environment.
 */
export function scopedEnv(vars, { clear = [] } = {}) {
  return {
    ...Object.fromEntries(
      clear.filter(name => !Object.hasOwn(vars, name)).map(name => [name, null])
    ),
    ...vars
  }
}

/**
 * The target's variables a run clears for its command or scenario unless
 * it sets them: all four without a target; with one, MASON_TARGET and
 * MASON_PIN, since the target is handed as MASON_URL and MASON_API_KEY and
 * the command's MASON_CONFIG (the run's own) names no target.
 */
export const TARGET_VARS = [
  'MASON_URL',
  'MASON_API_KEY',
  'MASON_TARGET',
  'MASON_PIN'
]
