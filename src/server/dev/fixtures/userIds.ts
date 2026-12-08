import { randomBytes } from 'node:crypto'

import type { Kysely } from 'kysely'

import { asPostEventsBody } from '../../../common/gumboPlay'
import { makeId } from '../../../common/ids'
import type { StoredGame } from '../../../common/scoring/session'
import { withoutNames } from '../../../common/scoring/storedNames'
import { type UserId, userIdOfGumbo } from '../../../common/userId'
import {
  AWAY_PLAYERS,
  finalGame,
  HOME_PLAYERS,
  inProgressGame,
  type Player,
  REPLAY_TEAMS,
  replaySetup
} from '../../../test/replayGameFixture'
import { addEmail } from '../../auth/emails'
import { hashPassword } from '../../auth/passwords'
import type { Database } from '../../db/database'
import { postGamePlays } from '../../events/postPlays'
import { drain } from '../../statsBuilder/builder'
import { insertUser } from '../../users/insertUser'
import type {
  FixtureAccount,
  FixtureManifest,
  Person,
  WorldContext
} from './accounts'
import { testAddress } from './address'

export const WORLD = 'user-ids'

/**
 * A scoring id nobody on the stack holds yet, drawn as the database draws
 * them (`ts_ensure_gumbo_id`): 53 random bits, never 0.
 */
export function drawGumboId(bytes: Buffer = randomBytes(7)): number {
  const value = Number(BigInt(`0x${bytes.toString('hex')}`) >> 3n)
  return value === 0 ? 1 : value
}

/**
 * A person as an account migrated from the scoring ids has one: its id is
 * the canonical form of its scoring id (`userIdOfGumbo`), and `gumbo_ids`
 * pairs the two. The app reads an old URL (`/players/<n>`) and an old local
 * key (`readUserSetting`) from the id alone, so only such an account shows
 * the upgrade; `createAccount` mints an id that is no scoring id's.
 */
async function migratedUser(
  db: Kysely<Database>,
  person: Person,
  extra: { password_hash?: string; login_enabled?: boolean } = {}
): Promise<{ userId: UserId; gumboId: number }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const gumboId = drawGumboId()
    const taken = await db
      .selectFrom('gumbo_ids')
      .select('gumbo_id')
      .where('gumbo_id', '=', gumboId)
      .executeTakeFirst()
    if (taken != null) continue
    const userId = await insertUser(
      db,
      {
        display_name: `${person.first} ${person.last}`,
        first_name: person.first,
        last_name: person.last,
        bats: 'right',
        throws: 'right',
        onboarding_step: 'complete',
        onboarding_completed_at: new Date(),
        ...extra
      },
      () => userIdOfGumbo(gumboId)
    )
    await db
      .insertInto('gumbo_ids')
      .values({ user_id: userId, gumbo_id: gumboId })
      .execute()
    return { userId, gumboId }
  }
  throw new Error('No free scoring id in five draws')
}

/**
 * `createAccount` (`./accounts.ts`), for a migrated account: a generated
 * password on the manifest, a `+` address on the mailbox, onboarding done.
 */
export async function migratedAccount(
  context: WorldContext,
  role: string,
  person: Person
): Promise<FixtureAccount & { gumboId: number }> {
  const { db, mailbox, nonce } = context
  const password = randomBytes(18).toString('base64url')
  const email = testAddress(mailbox, `${WORLD}-${role}-${nonce}`)
  const { userId, gumboId } = await migratedUser(db, person, {
    password_hash: await hashPassword(password),
    login_enabled: true
  })
  await addEmail(db, userId, email, { isPrimary: true, source: 'manual' })
  return {
    role,
    email,
    password,
    userId,
    displayName: `${person.first} ${person.last}`,
    gumboId
  }
}

/** A side's jersey for its `index`th player (`src/server/dev/replaySeed.ts`'s `seedJersey`). */
function jerseyOf(side: 'away' | 'home', index: number): string {
  return String(index + (side === 'away' ? 1 : 21))
}

/**
 * Migrated accounts in a scored game (`src/app/userIds.e2e.ts` read them
 * from a `TS_USER_IDS_FIXTURE` file nothing wrote): the replay fixture's two
 * sides (`src/test/replayGameFixture.ts`) in a league and division of their
 * own, every player a migrated account rostered with a jersey, its finished
 * game posted and its stats built, and its game in progress. `scorer`, a
 * migrated account who signs in with a password, keeps the home side's
 * score. `player` is the home side's leadoff hitter, with batting stats.
 */
export async function runUserIds(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const league = makeId('league')
  const division = makeId('division')
  const away = makeId('team')
  const home = makeId('team')
  await db
    .insertInto('leagues')
    .values({ id: league, name: `User Ids League ${nonce}` })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: 'User Ids Division',
      year: 2026,
      starts_on: '2026-01-01',
      ends_on: '2026-12-31'
    })
    .execute()
  for (const [id, name] of [
    [away, `${REPLAY_TEAMS.away.name} ${nonce}`],
    [home, `${REPLAY_TEAMS.home.name} ${nonce}`]
  ]) {
    await db.insertInto('teams').values({ id, name }).execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: division, team_id: id })
      .execute()
  }
  const gumboIds = new Map<Player, number>()
  const userIds = new Map<Player, UserId>()
  for (const [side, teamId, players] of [
    ['away', away, AWAY_PLAYERS],
    ['home', home, HOME_PLAYERS]
  ] as const)
    for (const [index, player] of players.entries()) {
      const { userId, gumboId } = await migratedUser(db, player)
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: teamId,
          role: 'member',
          is_player: true,
          jersey: jerseyOf(side, index),
          positions: player.position == null ? [] : [player.position]
        })
        .execute()
      gumboIds.set(player, gumboId)
      userIds.set(player, userId)
    }
  const scorer = await migratedAccount(context, 'scorer', {
    first: 'Walker',
    last: 'Buehler'
  })
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: scorer.userId,
      team_id: home,
      role: 'member'
    })
    .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: scorer.userId,
      scope_type: 'team',
      scope_id: home,
      role: 'scorekeeper'
    })
    .execute()
  const games = { final: makeId('game'), inProgress: makeId('game') }
  for (const id of Object.values(games))
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: new Date(),
        venue: 'User Ids Field',
        status: 'scheduled'
      })
      .execute()
  const setup = replaySetup(player => gumboIds.get(player)!)
  for (const [side, players] of [
    ['away', AWAY_PLAYERS],
    ['home', HOME_PLAYERS]
  ] as const)
    for (const [index, player] of players.entries())
      setup.players[gumboIds.get(player)!].jersey = jerseyOf(side, index)
  // The fixture's documents name its own teams: these are this world's.
  const ours = <T>(value: T): T =>
    JSON.parse(
      JSON.stringify(value)
        .replaceAll(REPLAY_TEAMS.away.id, away)
        .replaceAll(REPLAY_TEAMS.home.id, home)
    ) as T
  const post = async (gameId: string, stored: StoredGame): Promise<void> => {
    const plays = ours(stored.plays)
    const currentPlay = ours(stored.currentPlay)
    await postGamePlays(
      db,
      gameId,
      asPostEventsBody({
        plays: plays.map(play => withoutNames(play)),
        currentPlay:
          currentPlay == null ? currentPlay : withoutNames(currentPlay),
        mode: 'live',
        source: { system: 'teamstation' }
      }),
      undefined,
      undefined,
      { answer: 'all' }
    )
  }
  await post(games.final, await finalGame(setup))
  await post(games.inProgress, await inProgressGame(setup))
  await drain(db, () => new Date())
  const leadoff = HOME_PLAYERS[0]
  const { gumboId: scorerGumbo, ...scorerAccount } = scorer
  return {
    world: WORLD,
    nonce,
    accounts: { scorer: scorerAccount },
    ids: {
      league,
      division,
      awayTeam: away,
      homeTeam: home,
      finalGame: games.final,
      inProgressGame: games.inProgress,
      player: userIds.get(leadoff)!,
      playerGumbo: String(gumboIds.get(leadoff)!),
      scorerGumbo: String(scorerGumbo)
    }
  }
}
