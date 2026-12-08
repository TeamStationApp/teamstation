import { makeId } from '../../../common/ids'
import { createDm, leaveDm } from '../../chat/dms'
import { reconcileScope } from '../../chat/reconciler'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * The conversation scenarios' adults. The two Jordans share the short name
 * "Jordan A", which the mention picker must tell apart.
 */
const PEOPLE = {
  viewer: { first: 'Nora', last: 'Whitfield' },
  peer: { first: 'Elliot', last: 'Marsh' },
  jordanAvery: { first: 'Jordan', last: 'Avery' },
  jordanAbbott: { first: 'Jordan', last: 'Abbott' },
  switcher: { first: 'Priya', last: 'Calder' },
  holder: { first: 'Theo', last: 'Lindqvist' },
  locked: { first: 'Mara', last: 'Okafor' },
  former: { first: 'Silas', last: 'Brennick' },
  coach: { first: 'Dana', last: 'Rowell' },
  guardian: { first: 'Ines', last: 'Halvorsen' }
}

/** The authorization probe's minor, a youth player. */
const YOUTH = { first: 'Torin', last: 'Halvorsen' }

function day(offset: number): string {
  return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
}

/** The year and month of birth `years` and one month before today's month. */
function bornBefore(years: number): {
  birth_year: number
  birth_month: number
} {
  const now = new Date()
  const months = now.getUTCFullYear() * 12 + now.getUTCMonth() - years * 12 - 1
  return { birth_year: Math.floor(months / 12), birth_month: (months % 12) + 1 }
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
 * - `readOnly`: the division's announcements, where only division staff post;
 *   the viewer is in it through the Herons.
 * - `locked`: the Lantern Larks' Members chat, of the holder and a person
 *   who has never opened chat: its history is written before that person
 *   has a key, so it stays locked until the holder grants it.
 * - `switch`: the peer's direct conversation with the switcher, a fourth
 *   Heron.
 * - `former`: the holder's direct conversation with the former member, who
 *   met the holder on the Driftwood Dippers and has left it.
 * - The authorization probe: the youth (a minor) plays for the Tidewater
 *   Terns, which the coach made, in the Bayside Youth Baseball league's
 *   division; the guardian is the youth's, an included adult. The coach is
 *   the youth's staff, so #351's pair rule lets the coach name the youth.
 *   The league is no SafeSport LAO until the probe makes it one; then the
 *   MAAPP rule refuses the coach's DM with the youth alone.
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
  accounts.youth = await createAccount(context, world, 'youth', YOUTH)
  await db
    .updateTable('users')
    .set({
      is_adult: false,
      ...bornBefore(15),
      age_source: 'self',
      age_set_at: new Date()
    })
    .where('id', '=', accounts.youth.userId as never)
    .execute()
  const league = makeId('league')
  const division = makeId('division')
  await db
    .insertInto('leagues')
    .values({ id: league, name: `Bayside Adult Baseball ${nonce}` })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: 'Spring League',
      year: Number(day(0).slice(0, 4)),
      starts_on: day(-30),
      ends_on: day(120)
    })
    .execute()
  const youthLeague = makeId('league')
  const youthDivision = makeId('division')
  await db
    .insertInto('leagues')
    .values({ id: youthLeague, name: `Bayside Youth Baseball ${nonce}` })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: youthDivision,
      league_id: youthLeague,
      name: 'Spring Youth League',
      year: Number(day(0).slice(0, 4)),
      starts_on: day(-30),
      ends_on: day(120)
    })
    .execute()
  const team = async (
    name: string,
    creator: FixtureAccount,
    members: FixtureAccount[],
    inDivision: boolean,
    home = { league, division }
  ): Promise<string> => {
    const created = await createTeam(
      db,
      { name: `${name} ${nonce}`, externalIds: [] },
      { userId: creator.userId, isAdmin: false }
    )
    await db
      .updateTable('teams')
      .set({ league_id: home.league })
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
    if (inDivision)
      await db
        .insertInto('division_teams')
        .values({ division_id: home.division, team_id: created.id })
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
  const {
    viewer,
    peer,
    jordanAvery,
    jordanAbbott,
    switcher,
    holder,
    locked,
    former,
    coach,
    guardian,
    youth
  } = accounts
  const herons = await team(
    'Harbor Herons',
    peer,
    [viewer, jordanAvery, jordanAbbott, switcher],
    true
  )
  const quails = await team('Quarry Quails', peer, [viewer], true)
  const cranes = await team('Cedar Cranes', peer, [viewer], false)
  const larks = await team('Lantern Larks', holder, [locked], false)
  const dippers = await team('Driftwood Dippers', holder, [former], false)
  const terns = await team('Tidewater Terns', coach, [youth], true, {
    league: youthLeague,
    division: youthDivision
  })
  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: guardian.userId,
      related_user_id: youth.userId,
      kind: 'guardian'
    })
    .execute()
  await reconcileScope(db, 'divisionAnnouncements', division)
  const announcements = await db
    .selectFrom('chat_conversations')
    .select(['id'])
    .where('kind', '=', 'divisionAnnouncements')
    .where('scope_id', '=', division)
    .executeTakeFirstOrThrow()
  const dm = await createDm(db, peer.userId, [viewer.userId])
  const switchDm = await createDm(db, peer.userId, [switcher.userId])
  const formerDm = await createDm(db, holder.userId, [former.userId])
  await leaveDm(db, formerDm.conversationId, former.userId)
  return {
    world,
    nonce,
    accounts,
    ids: {
      league,
      division,
      herons,
      quails,
      cranes,
      larks,
      dippers,
      terns,
      youthLeague,
      youthDivision,
      group: await conversationOf(herons),
      empty: await conversationOf(quails),
      attention: await conversationOf(cranes),
      locked: await conversationOf(larks),
      readOnly: announcements.id,
      dm: dm.conversationId,
      switch: switchDm.conversationId,
      former: formerDm.conversationId
    }
  }
}
