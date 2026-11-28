import { makeId } from '../../../common/ids'
import { createDm } from '../../chat/dms'
import { reconcileScope } from '../../chat/reconciler'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * The conversation scenarios' people, all adults. The two Jordans share
 * the short name "Jordan A", which the mention picker must tell apart.
 */
const PEOPLE = {
  viewer: { first: 'Nora', last: 'Whitfield' },
  peer: { first: 'Elliot', last: 'Marsh' },
  jordanAvery: { first: 'Jordan', last: 'Avery' },
  jordanAbbott: { first: 'Jordan', last: 'Abbott' },
  switcher: { first: 'Priya', last: 'Calder' },
  holder: { first: 'Theo', last: 'Lindqvist' },
  locked: { first: 'Mara', last: 'Okafor' }
}

function day(offset: number): string {
  return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
}

async function markAdult(
  context: WorldContext,
  account: FixtureAccount
): Promise<void> {
  await context.db
    .updateTable('users')
    .set({ is_adult: true, age_source: 'self', age_set_at: new Date() })
    .where('id', '=', account.userId as never)
    .execute()
}

/**
 * The conversation, history-anchor and reactions scenarios' people and
 * chats, under this run's nonce. Nothing here is encrypted: each person's
 * chat keys are made when a scenario first starts a chat engine for them,
 * and the history (the reader anchor, long, incoming, outgoing and photo
 * posts) is written then by those engines.
 *
 * - `group`: the Harbor Herons' Members chat: the viewer, the peer and the
 *   two Jordans.
 * - `dm`: the peer's direct conversation with the viewer.
 * - `empty`: the Quarry Quails' Members chat, which nobody has posted in.
 * - `attention`: the Cedar Cranes' Members chat, the attention loop's room
 *   (the viewer and the peer).
 * - `readOnly`: the season's announcements, where only season staff post;
 *   the viewer is in it through the Herons.
 * - `locked`: the Lantern Larks' Members chat, of the holder and a person
 *   who has never opened chat: its history is written before that person
 *   has a key, so it stays locked until the holder grants it.
 * - `switch`: the peer's direct conversation with the switcher, a fourth
 *   Heron.
 */
export async function runConversation(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'conversation'
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE)) {
    accounts[role] = await createAccount(context, world, role, person)
    await markAdult(context, accounts[role])
  }
  const league = makeId('league')
  const season = makeId('season')
  await db
    .insertInto('leagues')
    .values({ id: league, name: `Bayside Adult Baseball ${nonce}` })
    .execute()
  await db
    .insertInto('seasons')
    .values({
      id: season,
      league_id: league,
      name: 'Spring League',
      year: Number(day(0).slice(0, 4)),
      starts_on: day(-30),
      ends_on: day(120)
    })
    .execute()
  const team = async (
    name: string,
    creator: FixtureAccount,
    members: FixtureAccount[],
    inSeason: boolean
  ): Promise<string> => {
    const created = await createTeam(
      db,
      { name: `${name} ${nonce}`, externalIds: [] },
      { userId: creator.userId, isAdmin: false }
    )
    await db
      .updateTable('teams')
      .set({ league_id: league })
      .where('id', '=', created.id)
      .execute()
    if (members.length > 0)
      await db
        .insertInto('memberships')
        .values(
          members.map(member => ({
            id: makeId('membership'),
            user_id: member.userId as never,
            team_id: created.id,
            role: 'member' as const,
            is_player: true
          }))
        )
        .execute()
    if (inSeason)
      await db
        .insertInto('season_teams')
        .values({ season_id: season, team_id: created.id })
        .execute()
    await reconcileScope(db, 'teamMembers', created.id)
    return created.id
  }
  const conversationOf = async (teamId: string): Promise<string> => {
    const row = await db
      .selectFrom('chat_conversations')
      .select(['id'])
      .where('kind', '=', 'teamMembers')
      .where('scope_type', '=', 'team')
      .where('scope_id', '=', teamId)
      .executeTakeFirstOrThrow()
    return row.id
  }
  const { viewer, peer, jordanAvery, jordanAbbott, switcher, holder, locked } =
    accounts
  const herons = await team(
    'Harbor Herons',
    peer,
    [viewer, jordanAvery, jordanAbbott, switcher],
    true
  )
  const quails = await team('Quarry Quails', peer, [viewer], true)
  const cranes = await team('Cedar Cranes', peer, [viewer], false)
  const larks = await team('Lantern Larks', holder, [locked], false)
  await reconcileScope(db, 'seasonAnnouncements', season)
  const announcements = await db
    .selectFrom('chat_conversations')
    .select(['id'])
    .where('kind', '=', 'seasonAnnouncements')
    .where('scope_id', '=', season)
    .executeTakeFirstOrThrow()
  const dm = await createDm(db, peer.userId, [viewer.userId])
  const switchDm = await createDm(db, peer.userId, [switcher.userId])
  return {
    world,
    nonce,
    accounts,
    ids: {
      league,
      season,
      herons,
      quails,
      cranes,
      larks,
      group: await conversationOf(herons),
      empty: await conversationOf(quails),
      attention: await conversationOf(cranes),
      locked: await conversationOf(larks),
      readOnly: announcements.id,
      dm: dm.conversationId,
      switch: switchDm.conversationId
    }
  }
}
