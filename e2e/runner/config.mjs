// The runner's settings, with no file: committed defaults, which the
// command line's flags override, and fixed paths in the runner's state
// directory, ~/.config/teamstation-e2e/ (its runs, the fault ledger, the
// sweep's durations, the pinned mason binary and its daemons' home). No
// local.json is read, here or anywhere: the Mason target and its key come
// from the caller's environment (mason.mjs), and that key makes every
// machine and Space a run uses (Mason test machines: no cloud credential is
// the client's, and there is no secrets file; secrets.mjs), the testing
// secrets come from Mason by name (testingSecrets.mjs), and what is
// bench-specific is either a flag
// (`--dev-space`, `--exclude-devices`, `--max-devices`, `--allow-cloud`) or
// a testing secret (the bench camera's stream). Nothing private is committed here.
import { homedir } from 'node:os'
import { join } from 'node:path'

import { Blocked } from './secrets.mjs'

/** The testing Space: goldens under `goldens/`, promotion records under `promotions/`, the AI checks' corpus under `corpus/`, fixtures under `fixtures/`. Its key is the `testingSpace` testing secret. */
export const TESTING_SPACE = {
  endpoint: 'https://sfo3.digitaloceanspaces.com',
  region: 'sfo3',
  bucket: 'teamstation-testing'
}

/** The app id every TeamStation branch build publishes to Mason: the develop app. */
export const DEVELOP_APP = 'app.teamstation.develop'

/** The TeamStation repository a pool stack and a browser machine clone. */
export const REPOSITORY = 'https://github.com/TeamStationApp/teamstation.git'

/** This repository's root, beside which the deploy-tools checkout is looked for. */

export const DEFAULTS = {
  browserSlots: 2,
  deviceWaitMinutes: 20,
  /** How long a device lease is taken for, in seconds. */
  leaseSeconds: 3600,
  /** How many scenarios a sweep runs on one stack at once (an exclusive one holds it alone). */
  stackSlots: 3,
  /** How many simulators a sweep's Mac pass makes at once. */
  simulatorSlots: 2,
  /** What one run's AI checks may spend in all. */
  aiBudgetUsd: 1,
  /** What the harness's judge may spend in one run. */
  judgeBudgetUsd: 1,
  /** The ref a sweep runs when given none: TeamStation's base. */
  sweepRef: 'origin/develop',
  /** The harness's default app ids, kind to id: public bundle and package ids, from each app's source. */
  apps: {
    'teamstation-ios': DEVELOP_APP,
    'teamstation-android': DEVELOP_APP,
    // appletv/ios/TeamStationTV.xcodeproj's PRODUCT_BUNDLE_IDENTIFIER, by the kind's build platform (tvos).
    'teamstation-tvos': 'app.teamstation.tv',
    // The same id under the old kind, for a checkout whose harness reads handoff version 2 (its specs name teamstation-tv).
    'teamstation-tv': 'app.teamstation.tv'
  },
  /** The test mailbox a seat fixture's accounts are addressed at. */
  mailbox: 'scotty@vtex.net',
  /** The seats a seat fixture is seeded on, by name: none, as the seat droplet holds no tester seat. */
  seats: {},
  testingSpace: TESTING_SPACE,
  /**
   * Cloud phones (AWS Device Farm, through Mason) for a role that needs
   * nothing a cloud phone lacks (cloud.mjs): `true` (`--allow-cloud`) once no
   * free physical device or allowed simulator meets the role, before the
   * wait; `"only"` first. Mason's one cloud budget refuses a lease past it.
   */
  allowCloud: false,
  /** How many physical devices of each class a sweep holds at once (`--max-devices ios-phone=1`); a class not named is not capped. */
  maxDevices: {},
  /**
   * Devices the runner never leases, lists as a candidate or counts as
   * available, each qualified as Mason lists it (`<id>@<node>`):
   * `--exclude-devices id@node,…`. Standing exclusions are Mason's node
   * device configuration.
   */
  excludeDevices: [],
  /**
   * The label a lane's testing names carry on Mason's address pairs: a stack
   * started without a name takes a free pair with it (`GET /api/v2/addresses
   * ?label=`). Unset: any free pair. A Mason that does not filter by label
   * answers every pair, and any free one is taken.
   */
  addressPairLabel: undefined
}

/** The settings a flag may set, and what each must be. */
const FLAGGED = {
  browserSlots: 'count',
  deviceWaitMinutes: 'count',
  leaseSeconds: 'count',
  stackSlots: 'count',
  simulatorSlots: 'count',
  aiBudgetUsd: 'dollars',
  judgeBudgetUsd: 'dollars',
  allowCloud: 'cloud',
  maxDevices: 'object',
  excludeDevices: 'ids',
  devSpace: 'space',
  addressPairLabel: 'text',
  seatCommand: 'text'
}

/** Whether the value is a qualified device id, `<id>@<node>`. */
export const isQualifiedId = value =>
  typeof value === 'string' && /^[^@\s,]+@[^@\s,]+$/.test(value)

/** `--exclude-devices id@node,id@node`, as a list of qualified device ids. */
export function parseExcludeDevices(value) {
  const ids = String(value)
    .split(',')
    .map(part => part.trim())
    .filter(part => part !== '')
  for (const id of ids)
    if (!isQualifiedId(id))
      throw new Blocked(`--exclude-devices takes <id>@<node>,…, not ${id}`)
  if (ids.length === 0)
    throw new Blocked('--exclude-devices names at least one <id>@<node>')
  return ids
}

/** The runner's state directory under `home`: its runs, ledger, durations, mason binary and daemons. */
export const stateDirOf = home => join(home, '.config', 'teamstation-e2e')

/** The tester seat command, from `TS_E2E_SEAT_COMMAND` (or `--seat-command`); none by default, and a seat fixture then blocks. */
export const seatCommandOf = env =>
  env.TS_E2E_SEAT_COMMAND == null || env.TS_E2E_SEAT_COMMAND === ''
    ? undefined
    : env.TS_E2E_SEAT_COMMAND

/** The settings with the flags given on the command line applied, each checked. */
export function applyFlags(config, flags = {}) {
  const out = { ...config }
  for (const [key, value] of Object.entries(flags)) {
    if (value == null) continue
    const kind = FLAGGED[key]
    if (kind == null) throw new Blocked(`${key} is not a setting a flag sets`)
    if (kind === 'count' && !(Number.isInteger(value) && value >= 0))
      throw new Blocked(`${key} is a whole number, 0 or more, not ${value}`)
    if (
      kind === 'dollars' &&
      !(typeof value === 'number' && Number.isFinite(value) && value >= 0)
    )
      throw new Blocked(
        `${key} is a number of dollars, 0 or more, not ${value}`
      )
    if (kind === 'cloud' && ![true, false, 'only'].includes(value))
      throw new Blocked(`allowCloud is true, false or "only", not ${value}`)
    if (
      kind === 'object' &&
      (value == null || typeof value !== 'object' || Array.isArray(value))
    )
      throw new Blocked(`${key} is an object of class to count`)
    if (
      kind === 'ids' &&
      (!Array.isArray(value) || value.some(id => !isQualifiedId(id)))
    )
      throw new Blocked(`${key} is a list of qualified device ids, <id>@<node>`)
    if (kind === 'text' && (typeof value !== 'string' || value === ''))
      throw new Blocked(`${key} is a label, not ${JSON.stringify(value)}`)
    if (
      kind === 'space' &&
      (typeof value?.bucket !== 'string' || typeof value?.region !== 'string')
    )
      throw new Blocked(
        `${key} is { bucket, region } (--dev-space <bucket>/<region>)`
      )
    out[key] = value
  }
  return out
}

/**
 * The settings: the committed defaults, the state paths under `env.HOME`,
 * then `flags` (setting name to value). Reads no file: a local.json, or
 * TS_E2E_CONFIG naming one, has no effect.
 */
export function loadConfig({ env = process.env, flags = {} } = {}) {
  const home = env.HOME ?? homedir()
  const stateDir = stateDirOf(home)
  return applyFlags(
    {
      ...DEFAULTS,
      ledger: join(stateDir, 'ledger.jsonl'),
      runsDir: join(stateDir, 'runs'),
      durations: join(stateDir, 'durations.json'),
      // Where the tester seat's `baseline` manifest is kept, mode 0600.
      seatManifest: join(stateDir, 'seat-manifest.json'),
      ...(seatCommandOf(env) == null
        ? {}
        : { seatCommand: seatCommandOf(env) }),
      // The runner's own state, never a setting: the pinned mason binary and its local daemons' home (mason.mjs).
      stateDir
    },
    flags
  )
}
