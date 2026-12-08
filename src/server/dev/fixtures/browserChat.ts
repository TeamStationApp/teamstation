import { makeId } from '../../../common/ids'
import { kindsOf } from '../../chat/audiences'
import { reconcileScope } from '../../chat/reconciler'
import { setFollow } from '../../groups/follows'
import { linkGuardian } from '../../people/guardians'
import { insertUser } from '../../users/insertUser'
import { birthMonthOf, SEED_PEOPLE, type TeamKey } from '../chatSeed'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

const DAY_MS = 24 * 60 * 60 * 1000

/** The family `browser-chat-family` gives Pat, as a coach's Settings tab would. */
const AUNT = { key: 'Aunt', first: 'Ava', last: 'Aunt' }

/**
 * The chat fixture of `npm run chat-seed` (`src/server/dev/chatSeed.ts`),
 * everybody in it by the same key and name, under this run's nonce: its
 * league, the Spring 2027 division, Hawks, Eagles and Owls in it, their three
 * games and the final's video, and one person in every role the browser
 * chat scenarios name. Each team and the league carry the nonce in their
 * name, so several copies on one stack never answer each other's searches;
 * the division keeps its name, which the Announcements title starts with.
 *
 * Every person with an address is an account on the run's mailbox, keyed in
 * the manifest by the seed's key (`Hc`, `P`, `D2`…); Q, who has none, is a
 * roster row only. Ages are the seed's, counted from today. With `family`,
 * Pat's family is what the guardians scenario leaves it: Ava Aunt his
 * guardian, Blair Brooks adult family, and Gale Guardian (G1) not linked.
 *
 * The scope chats are brought to their audiences before the world returns,
 * as the API's reconciler would once it heard of the rosters. Nothing here
 * is encrypted: each browser makes its own chat keys.
 */
async function buildBrowserChat(
  context: WorldContext,
  world: string,
  family: boolean
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const now = new Date()
  const leagueId = makeId('league')
  const leagueName = `QPLL ${nonce}`
  await db
    .insertInto('leagues')
    .values({ id: leagueId, name: leagueName })
    .execute()
  const divisionId = makeId('division')
  await db
    .insertInto('divisions')
    .values({
      id: divisionId,
      league_id: leagueId,
      name: 'Spring 2027',
      year: 2027,
      starts_on: '2027-03-01',
      ends_on: '2027-05-31',
      term: 'Spring'
    })
    .execute()
  const teamNames: Record<TeamKey, string> = {
    hawks: `Hawks ${nonce}`,
    eagles: `Eagles ${nonce}`,
    owls: `Owls ${nonce}`
  }
  const team = async (key: TeamKey): Promise<string> => {
    const id = makeId('team')
    await db.insertInto('teams').values({ id, name: teamNames[key] }).execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: divisionId, team_id: id })
      .execute()
    return id
  }
  const teams: Record<TeamKey, string> = {
    hawks: await team('hawks'),
    eagles: await team('eagles'),
    owls: await team('owls')
  }

  const day = (days: number): Date => {
    const date = new Date(now.getTime() + days * DAY_MS)
    date.setUTCHours(17, 0, 0, 0)
    return date
  }
  const game = async (values: {
    home: TeamKey
    away: TeamKey
    days: number
    venue: string
    final?: [number, number]
  }): Promise<string> => {
    const id = makeId('game')
    await db
      .insertInto('games')
      .values({
        id,
        division_id: divisionId,
        home_team_id: teams[values.home],
        away_team_id: teams[values.away],
        start_at: day(values.days),
        venue: values.venue,
        status: values.final == null ? 'scheduled' : 'final',
        home_score: values.final?.[0] ?? null,
        away_score: values.final?.[1] ?? null
      })
      .execute()
    return id
  }
  const hawksOwlsFinal = await game({
    home: 'hawks',
    away: 'owls',
    days: -7,
    venue: 'Northpoint Field 1',
    final: [6, 3]
  })
  const hawksOwlsNext = await game({
    home: 'owls',
    away: 'hawks',
    days: 7,
    venue: 'Northpoint Field 2'
  })
  const eaglesHawksNext = await game({
    home: 'eagles',
    away: 'hawks',
    days: 8,
    venue: 'Northpoint Field 1'
  })
  const videoId = makeId('video')
  await db
    .insertInto('videos')
    .values({
      id: videoId,
      game_id: hawksOwlsFinal,
      kind: 'program',
      title: 'Owls at Hawks',
      storage: 'local',
      status: 'ready',
      start_at: day(-7),
      duration_sec: 5400
    })
    .execute()

  const scopeOf = (
    on: 'team' | 'division' | 'league',
    team: TeamKey | undefined
  ): string =>
    on === 'league'
      ? leagueId
      : on === 'division'
        ? divisionId
        : teams[team ?? 'hawks']

  const accounts: Record<string, FixtureAccount> = {}
  const userIds: Record<string, string> = {}
  for (const person of SEED_PEOPLE) {
    let userId: string
    if (person.email == null) {
      // The player with no way to sign in: a roster row and nothing more.
      userId = await insertUser(db, {
        display_name: `${person.firstName} ${person.lastName}`,
        first_name: person.firstName,
        last_name: person.lastName,
        password_hash: null,
        login_enabled: false,
        is_admin: false
      })
    } else {
      const account = await createAccount(
        context,
        world,
        person.key.toLowerCase(),
        { first: person.firstName, last: person.lastName },
        { isAdmin: person.isAdmin === true }
      )
      accounts[person.key] = { ...account, role: person.key }
      userId = account.userId
    }
    userIds[person.key] = userId
    const born =
      person.born == null ? undefined : birthMonthOf(now, person.born)
    await db
      .updateTable('users')
      .set({
        birth_year: born?.year ?? null,
        birth_month: born?.month ?? null,
        is_adult: person.born == null,
        age_source: 'self',
        age_set_at: now
      })
      .where('id', '=', userId as never)
      .execute()
    const team = person.team
    if (team != null) {
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId as never,
          team_id: teams[team.key],
          role: team.role,
          is_player: team.isPlayer
        })
        .execute()
    }
    for (const role of person.roles ?? []) {
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userId as never,
          scope_type: role.on,
          scope_id: scopeOf(role.on, team?.key),
          role: role.role
        })
        .execute()
    }
    for (const followed of person.follows ?? []) {
      await setFollow(db, userId, { kind: 'team', id: teams[followed] }, true)
    }
  }

  // Guardians last, once the players they guard are on their teams.
  for (const person of SEED_PEOPLE) {
    if (person.guardianOf == null) continue
    if (family && person.key === 'G1') continue
    await linkGuardian(
      db,
      userIds[person.guardianOf],
      userIds[person.key],
      teams.hawks,
      null
    )
  }
  if (family) {
    const aunt = await createAccount(context, world, AUNT.key.toLowerCase(), {
      first: AUNT.first,
      last: AUNT.last
    })
    await db
      .updateTable('users')
      .set({ is_adult: true, age_source: 'self', age_set_at: now })
      .where('id', '=', aunt.userId as never)
      .execute()
    accounts[AUNT.key] = { ...aunt, role: AUNT.key }
    userIds[AUNT.key] = aunt.userId
    await linkGuardian(db, userIds.P, aunt.userId, teams.hawks, null)
    await linkGuardian(db, userIds.P, userIds.B, teams.hawks, null, 'family')
  }

  for (const key of ['hawks', 'eagles', 'owls'] as const) {
    for (const kind of kindsOf('team'))
      await reconcileScope(db, kind, teams[key])
  }
  for (const kind of kindsOf('division'))
    await reconcileScope(db, kind, divisionId)
  for (const kind of kindsOf('league')) await reconcileScope(db, kind, leagueId)

  return {
    world,
    nonce,
    accounts,
    ids: {
      league: leagueId,
      leagueName,
      division: divisionId,
      hawks: teams.hawks,
      hawksName: teamNames.hawks,
      eagles: teams.eagles,
      eaglesName: teamNames.eagles,
      owls: teams.owls,
      owlsName: teamNames.owls,
      hawksOwlsFinal,
      hawksOwlsNext,
      eaglesHawksNext,
      video: videoId,
      quilvio: userIds.Q
    }
  }
}

/** The browser chat scenarios' cast, as the chat seed has it. */
export async function runBrowserChat(
  context: WorldContext
): Promise<FixtureManifest> {
  return await buildBrowserChat(context, 'browser-chat', false)
}

/** The same, with Pat's family as the guardians scenario leaves it. */
export async function runBrowserChatFamily(
  context: WorldContext
): Promise<FixtureManifest> {
  return await buildBrowserChat(context, 'browser-chat-family', true)
}
