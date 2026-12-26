import type { Kysely } from 'kysely'

import type { Database } from '../../../src/server/db/database'
import type {
  FixtureAccount,
  FixtureManifest,
  Person,
  WorldContext
} from '../../../src/server/dev/fixtures/accounts'
import {
  DUMP_WORLD_MAILBOX,
  HARNESS_MAILBOX,
  testAddress
} from '../../../src/server/dev/fixtures/address'
import { refuseRealAddresses } from '../../../src/server/dev/fixtures/baseline'
import type { LiveSettings } from '../../../src/server/serverConfigSchema'
import { ANGLES, SYNTHETIC_ANGLE } from './soakSchedule'

/**
 * The soak's world: its owner, who films, and a viewer, who only watches; the owner's
 * team against an invented visitor, a division, the game "Streaming baseline" and its
 * three camera rows, PhoneA, PhoneB and Synthetic.
 * It is written through the same helpers as the suite's fixtures
 * (`src/server/dev/fixtures`), under a nonce, into the database `databaseUrl` names.
 *
 * The manifest carries the account's password and each camera's stream key. It goes to
 * stdout and to the scenario's memory, never to a file in the repository or a log.
 *
 *   node -r sucrase/register e2e/rigs/streaming/soakFixture.ts --json --mailbox <mailbox> [--synthetic A,B,C]
 *
 * The command runs where the stack's server configuration is (its database, session
 * secret and live settings), and refuses unless `testSettings` is true.
 */

export const WORLD = 'streaming-soak'
export const GAME_TITLE = 'Streaming baseline'
const OWNER: Person = { first: 'Clayton', last: 'Kershaw' }
/**
 * Every watching surface signs in as this person: a member of the home team who
 * holds no role, so the game page offers no camera's End or ⋯, which an owner's
 * stray tap would reach (`canFilm`, `CameraAnglesPanel`).
 */
const VIEWER: Person = { first: 'Shohei', last: 'Ohtani' }
/** A person's cameras on one game (`MAX_CAMERAS` in `streamKeys.ts`); a world seeds at most these. */
const MAX_SYNTHETIC = 4

/**
 * The synthetic cameras a world seeds, by label. The soak's is the one
 * `Synthetic` beside the two phones; a targeted run seeds only synthetic ones,
 * each burning its own label into its frames.
 */
export function syntheticLabels(asked?: string[]): string[] {
  const labels = asked ?? [SYNTHETIC_ANGLE]
  if (labels.length === 0 || labels.length > MAX_SYNTHETIC) {
    throw new Error(
      `a soak world seeds 1 to ${MAX_SYNTHETIC} synthetic cameras, not ${labels.length}`
    )
  }
  for (const label of labels) {
    if (!/^[A-Za-z0-9]{1,24}$/.test(label)) {
      throw new Error(
        `a synthetic camera's label is letters and digits: "${label}"`
      )
    }
  }
  if (new Set(labels).size !== labels.length) {
    throw new Error(`synthetic camera labels repeat: ${labels.join(', ')}`)
  }
  return labels
}

export interface SoakStream {
  label: string
  id: string
  videoId: string
  /** The stream key: a secret. */
  key: string
}

export interface SoakFixtureManifest extends FixtureManifest {
  gameId: string
  streams: SoakStream[]
}

/** The server helpers the fixture writes through, injected so a test can stand in. */
export interface SoakFixtureDeps {
  createAccount: (
    context: WorldContext,
    world: string,
    role: string,
    person: Person
  ) => Promise<FixtureAccount>
  createTeam: (
    db: Kysely<Database>,
    body: { name: string; externalIds: never[] },
    creator: { userId: string; isAdmin: boolean }
  ) => Promise<{ id: string }>
  createLiveStream: (
    db: Kysely<Database>,
    options: {
      gameId: string
      teamId: string
      startAt: Date
      userId: string
      slot: number
      label: string
      live: LiveSettings
      sessionSecret: string
      videoTitle: string
      source?: 'rtmp'
    }
  ) => Promise<{ id: string; videoId: string | null; key: string }>
  makeId: (kind: string) => string
  makeNonce: () => string
  /** The user an address belongs to, if any. */
  findUser: (db: Kysely<Database>, email: string) => Promise<string | undefined>
}

/**
 * The owner's and the viewer's addresses on a stack: one account each for every
 * run, so a new stack is a fresh sign-in and a run adds no accounts.
 */
export const OWNER_TAG = 'stack'

export interface SoakFixtureInput {
  db: Kysely<Database>
  mailbox: string
  sessionSecret: string
  live: LiveSettings
  now?: () => Date
  nonce?: string
  /** The synthetic cameras to seed, by label; the soak's one `Synthetic` when omitted. */
  syntheticAngles?: string[]
  freshAccounts?: boolean
}

export async function seedSoakFixture(
  input: SoakFixtureInput,
  deps: SoakFixtureDeps
): Promise<SoakFixtureManifest> {
  const { db } = input
  const nonce = input.nonce ?? deps.makeNonce()
  const now = input.now?.() ?? new Date()
  const account = async (
    role: string,
    person: Person
  ): Promise<FixtureAccount> =>
    input.freshAccounts === true
      ? await deps.createAccount(
          { db, mailbox: input.mailbox, nonce },
          WORLD,
          role,
          person
        )
      : await stackAccount(input, deps, role, person)
  const owner = await account('owner', OWNER)
  const viewer = await account('viewer', VIEWER)
  const home = await deps.createTeam(
    db,
    { name: `Soak Hosts ${nonce}`, externalIds: [] },
    { userId: owner.userId, isAdmin: false }
  )
  // A member who does not play: membership alone gives no role on the team.
  await db
    .insertInto('memberships')
    .values({
      id: deps.makeId('membership'),
      user_id: viewer.userId,
      team_id: home.id,
      role: 'member',
      is_player: false
    })
    .execute()
  const awayId = deps.makeId('team')
  await db
    .insertInto('teams')
    .values({ id: awayId, name: `Soak Visitors ${nonce}` })
    .execute()
  const divisionId = deps.makeId('division')
  const year = now.getUTCFullYear()
  await db
    .insertInto('divisions')
    .values({
      id: divisionId,
      name: `${GAME_TITLE} ${nonce}`,
      year,
      term: null,
      starts_on: `${year}-01-01`,
      ends_on: `${year}-12-31`
    })
    .execute()
  await db
    .insertInto('division_teams')
    .values([
      { division_id: divisionId, team_id: home.id },
      { division_id: divisionId, team_id: awayId }
    ])
    .execute()
  const gameId = deps.makeId('game')
  await db
    .insertInto('games')
    .values({
      id: gameId,
      home_team_id: home.id,
      away_team_id: awayId,
      division_id: divisionId,
      start_at: now,
      venue: 'Soak Field',
      notes: GAME_TITLE,
      status: 'inProgress'
    })
    .execute()
  const streams: SoakStream[] = []
  const labels = syntheticLabels(input.syntheticAngles)
  // The phones make their own cameras through Record Video, as a person
  // filming does; the synthetic ones publish over RTMP with a key.
  for (const [index, label] of labels.entries()) {
    const made = await deps.createLiveStream(db, {
      gameId,
      teamId: home.id,
      startAt: now,
      userId: owner.userId,
      // The soak's Synthetic keeps the third slot, after the two phones.
      slot:
        input.syntheticAngles == null
          ? ANGLES.indexOf(SYNTHETIC_ANGLE) + 1
          : index + 1,
      label,
      live: input.live,
      sessionSecret: input.sessionSecret,
      videoTitle: GAME_TITLE,
      source: 'rtmp'
    })
    streams.push({
      label,
      id: made.id,
      videoId: made.videoId ?? '',
      key: made.key
    })
  }
  const ids: Record<string, string> = {
    team: home.id,
    awayTeam: awayId,
    division: divisionId,
    game: gameId
  }
  for (const stream of streams) ids[`stream:${stream.label}`] = stream.id
  return {
    world: WORLD,
    nonce,
    accounts: { owner, viewer },
    ids,
    gameId,
    streams
  }
}

/** The stack's one account in `role`, made the first time a run asks for it. */
async function stackAccount(
  input: SoakFixtureInput,
  deps: SoakFixtureDeps,
  role: string,
  person: Person
): Promise<FixtureAccount> {
  const { db, mailbox } = input
  const email = testAddress(mailbox, `${WORLD}-${role}-${OWNER_TAG}`)
  const known = await deps.findUser(db, email)
  if (known == null) {
    return await deps.createAccount(
      { db, mailbox, nonce: OWNER_TAG },
      WORLD,
      role,
      person
    )
  }
  return {
    role,
    email,
    // Signed in by e-mailed link or code, never by password.
    password: '',
    userId: known,
    displayName: `${person.first} ${person.last}`
  }
}

/** The real helpers, loaded only when the fixture runs: importing this module loads no server code. */
export function serverDeps(): SoakFixtureDeps {
  const accounts = require('../../../src/server/dev/fixtures/accounts')
  const teams = require('../../../src/server/teams/createTeam')
  const keys = require('../../../src/server/live/streamKeys')
  const ids = require('../../../src/common/ids')

  return {
    createAccount: accounts.createAccount,
    findUser: async (db, email) =>
      (
        await db
          .selectFrom('user_emails')
          .select('user_id')
          .where('email', '=', email)
          .executeTakeFirst()
      )?.user_id,
    makeNonce: accounts.makeNonce,
    createTeam: teams.createTeam,
    createLiveStream: keys.createLiveStream,
    makeId: ids.makeId
  }
}

export interface RunSoakFixture {
  databaseUrl: string
  mailbox: string
  sessionSecret: string
  live: LiveSettings
  makeDatabase: (url: string) => Kysely<Database>
  deps?: SoakFixtureDeps
  syntheticAngles?: string[]
  freshAccounts?: boolean
}

/** Seeds the world into the database at `databaseUrl`, and always lets go of it. */
export async function runSoakFixture(
  options: RunSoakFixture
): Promise<SoakFixtureManifest> {
  if (options.sessionSecret === '') {
    throw new Error(
      "the soak fixture needs the server's session secret to seal stream keys"
    )
  }
  const db = options.makeDatabase(options.databaseUrl)
  try {
    // Read from the database itself, not from a flag its caller sets: one
    // that holds anybody's account but the test mailbox's is not seeded. A
    // handed stack already holds the runner's baseline accounts on the
    // harness mailbox (and a restored dump's on its own); those are tests' too.
    await refuseRealAddresses(db, options.mailbox, [
      HARNESS_MAILBOX,
      DUMP_WORLD_MAILBOX
    ])
    return await seedSoakFixture(
      {
        db,
        mailbox: options.mailbox,
        sessionSecret: options.sessionSecret,
        live: options.live,
        freshAccounts: options.freshAccounts,
        ...(options.syntheticAngles == null
          ? {}
          : { syntheticAngles: options.syntheticAngles })
      },
      options.deps ?? serverDeps()
    )
  } finally {
    await db.destroy()
  }
}

export function parseArgs(argv: string[]): {
  mailbox: string
  syntheticAngles?: string[]
  freshAccounts?: boolean
} {
  const at = argv.indexOf('--mailbox')
  const mailbox = at < 0 ? undefined : argv[at + 1]
  if (mailbox?.includes('@') !== true) {
    throw new Error(
      'Usage: soakFixture.ts --json --mailbox <mailbox> [--synthetic <label,label,…>]'
    )
  }
  const synthetic = argv.indexOf('--synthetic')
  const accounts = argv.includes('--fresh-accounts')
    ? { freshAccounts: true }
    : {}
  if (synthetic < 0) return { mailbox, ...accounts }
  const list = argv[synthetic + 1]
  if (list == null || list.startsWith('--')) {
    throw new Error('--synthetic takes a comma-separated list of labels')
  }
  return {
    mailbox,
    ...accounts,
    syntheticAngles: syntheticLabels(list.split(','))
  }
}

interface ServerConfigLike {
  testSettings: boolean
  databaseUrl: string
  sessionSecret: string
  live: LiveSettings
}

/** Prints the manifest, or why there is none, and returns the exit code. */
export async function runCli(
  argv: string[],
  load: () => {
    config: ServerConfigLike
    makeDatabase: (url: string) => Kysely<Database>
  },
  out: Pick<Console, 'log' | 'error'> = console
): Promise<number> {
  try {
    const { mailbox, syntheticAngles, freshAccounts } = parseArgs(argv)
    const { config, makeDatabase } = load()
    if (!config.testSettings) {
      throw new Error(
        'The soak fixture runs only where serverConfig.testSettings is true'
      )
    }
    const manifest = await runSoakFixture({
      databaseUrl: config.databaseUrl,
      mailbox,
      sessionSecret: config.sessionSecret,
      live: config.live,
      makeDatabase,
      freshAccounts,
      ...(syntheticAngles == null ? {} : { syntheticAngles })
    })
    out.log(JSON.stringify(manifest))
    return 0
  } catch (error) {
    out.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2), () => ({
    config: require('../../../src/server/serverConfig').serverConfig,
    makeDatabase: require('../../../src/server/db/database').makeDatabase
  })).then(code => {
    process.exitCode = code
  }, console.error)
}
