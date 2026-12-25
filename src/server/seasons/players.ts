import { type Kysely, type RawBuilder, sql, type Transaction } from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import {
  SEASON_CHOICE_MAX,
  type SeasonPlayer,
  type SeasonPlayerPage,
  type SeasonRef,
  TOO_MANY_CHOSEN
} from '../../common/seasons'
import { lockPlayerEdits } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import type { Database } from '../db/database'
import { readerNaming } from '../groups/playerNamePrivacy'
import { imageUrl } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import {
  LIVE_USER,
  type NameAsk,
  namePageOrSlug,
  type NameRow
} from '../users/namePages'
import { readerOf } from '../users/readerNames'

/**
 * Who is in a season (`szn_`): everybody who plays on a team active in one of
 * its divisions, and everybody added straight to it (`season_players`). The
 * two are put together as they are read, so a roster change is never copied.
 *
 * A person is one person however many accounts they have had: an account
 * merged into another is followed to the one that is open, so a row under the
 * closed account and a roster place under the open one are the same player.
 * Only league administrators read this list (`requireSeasonAdmin`); no
 * public read answers it, or how many are in it.
 */

/**
 * The accounts in the season, those merged into others with the ones they
 * became, each `(user_id, rostered, direct)`.
 */
function seasonAccounts(seasonId: string): RawBuilder<unknown> {
  return sql`
    with recursive listed(user_id, rostered, direct) as (
      select m.user_id, true, false from divisions d
        join division_teams dt on dt.division_id = d.id and dt.active
        join teams t on t.id = dt.team_id and t.merged_into is null
        join memberships m on m.team_id = t.id and m.is_player
        where d.season_id = ${seasonId}
      union
      select sp.user_id, false, true from season_players sp
        where sp.season_id = ${seasonId}
    ),
    followed(user_id, rostered, direct) as (
      select user_id, rostered, direct from listed
      union
      select u.merged_into, f.rostered, f.direct from followed f
        join users u on u.id = f.user_id
        where u.merged_into is not null
    )
    select user_id, rostered, direct from followed`
}

/** The id of every account in the season, open or merged into another. */
export function seasonAccountIds(seasonId: string): RawBuilder<unknown> {
  return sql`select user_id from (${seasonAccounts(seasonId)}) accounts`
}

/**
 * The people in the season, each once, under the account that is open: their
 * names and picture, whether they play on a team of the season (`rostered`)
 * and whether they were added straight to it (`direct`). `rostered: false`
 * leaves out everybody on a team.
 */
export function seasonPeople(
  seasonId: string,
  options: { rostered?: false } = {}
): RawBuilder<unknown> {
  return sql`
    select u.id, u.first_name, u.last_name, u.display_name, u.avatar_path,
      bool_or(a.rostered) as rostered, bool_or(a.direct) as direct
    from (${seasonAccounts(seasonId)}) a
    join users u on u.id = a.user_id
    where ${LIVE_USER}
    group by u.id
    ${options.rostered === false ? sql`having not bool_or(a.rostered)` : sql``}`
}

/**
 * CTEs that go from each of `userIds` to its open account (`survivors`) and
 * from there to every account that person has had (`accounts`), each beside
 * the id it was asked by. A person whose account is closed has neither.
 *
 * Its cost follows the people asked about, not the size of the accounts
 * table: each open account is looked up by its key (`offset 0` keeps the
 * planner from reading every account instead), and merged ones by the index
 * that holds them alone, which `merged_into is not null` names.
 */
export function accountsOf(userIds: readonly string[]): RawBuilder<unknown> {
  return sql`
    risen(id, asked) as (
      select asked, asked from unnest(${[...new Set(userIds)]}::text[]) asked
      union
      select u.merged_into, r.asked from risen r
        join users u on u.id = r.id
        where u.merged_into is not null
    ),
    survivors(id, asked) as (
      select open.id, r.asked from risen r cross join lateral (
        select u.id from users u where u.id = r.id and ${LIVE_USER} offset 0
      ) open
    ),
    accounts(id, asked) as (
      select id, asked from survivors
      union
      select u.id, a.asked from accounts a
        join users u on u.merged_into = a.id
        where u.merged_into is not null
    )`
}

/** The open account of each of these people, whichever of theirs is asked by. */
function openAccountsOf(userIds: readonly string[]): RawBuilder<unknown> {
  return sql`with recursive ${accountsOf(userIds)} select id from survivors`
}

/** Which of these people are in the season, by the ids they were asked by. */
export async function inSeason(
  db: Kysely<Database>,
  seasonId: string,
  userIds: readonly string[]
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const { rows } = await sql<{ asked: string }>`
    with recursive ${accountsOf(userIds)}
    select a.asked from accounts a
      join season_players sp on sp.user_id = a.id
      where sp.season_id = ${seasonId}
    union
    select a.asked from accounts a
      join memberships m on m.user_id = a.id and m.is_player
      join teams t on t.id = m.team_id and t.merged_into is null
      join division_teams dt on dt.team_id = t.id and dt.active
      join divisions d on d.id = dt.division_id
      where d.season_id = ${seasonId}`.execute(db)
  return new Set(rows.map(row => row.asked))
}

/**
 * Adds these people to the season, each under their open account, in one
 * statement. Nothing is done for somebody who has a row already, under any
 * account of theirs, or who has no open account. Answers the accounts added.
 */
export async function enrollInSeason(
  trx: Transaction<Database>,
  seasonId: string,
  userIds: readonly string[]
): Promise<string[]> {
  if (userIds.length === 0) return []
  const { rows } = await sql<{ user_id: string }>`
    with recursive ${accountsOf(userIds)}
    insert into season_players (season_id, user_id)
      select ${seasonId}, s.id from survivors s
        where not exists (
          select 1 from accounts a
            join season_players sp on sp.user_id = a.id
            where a.asked = s.asked and sp.season_id = ${seasonId}
        )
      on conflict do nothing
      returning user_id`.execute(trx)
  return rows.map(row => row.user_id)
}

/**
 * Takes back what `enrollInSeason` added, under every account these people
 * have had, in one statement. Answers whom there was a row of, by the ids
 * they were asked by; a place on a team of the season is not one.
 */
export async function removeFromSeason(
  trx: Transaction<Database>,
  seasonId: string,
  userIds: readonly string[]
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const { rows } = await sql<{ asked: string }>`
    with recursive ${accountsOf(userIds)},
    gone as (
      delete from season_players
        where season_id = ${seasonId}
          and user_id in (select id from accounts)
        returning user_id
    )
    select distinct a.asked from accounts a
      join gone g on g.user_id = a.id`.execute(trx)
  return new Set(rows.map(row => row.asked))
}

/**
 * Taken by whatever changes who stands picked in a season's drafts, or reads
 * it to decide a pick: after its draft's row and before the hold on account
 * merges (`lockPlayerEdits`), so two drafts picking at once queue here and
 * never wait on each other's rows.
 */
export async function lockSeasonPicks(
  trx: Transaction<Database>,
  seasonId: string
): Promise<void> {
  await lockKeys(trx, ['season-picks:' + seasonId])
}

/**
 * The draft of the season each of these people stands picked in, by the ids
 * they were asked by and whichever account the pick was made under; the
 * earliest pick's, where there are two. `exceptDraftId`'s own picks are left
 * out. A pick stands until it is undone, published or not.
 */
export async function pickedInSeason(
  db: Kysely<Database>,
  seasonId: string,
  userIds: readonly string[],
  exceptDraftId?: string
): Promise<Map<string, SeasonRef>> {
  if (userIds.length === 0) return new Map()
  const { rows } = await sql<{ asked: string; id: string; name: string }>`
    with recursive ${accountsOf(userIds)}
    select distinct on (a.asked) a.asked, d.id, d.name from accounts a
      join draft_picks k on k.player_id = a.id and k.undone_at is null
      join league_drafts d on d.id = k.draft_id
      where d.season_id = ${seasonId}
        and d.id is distinct from ${exceptDraftId ?? null}
      order by a.asked, k.created_at, d.id`.execute(db)
  return new Map(rows.map(({ asked, id, name }) => [asked, { id, name }]))
}

/**
 * Gives the season's claim on a player whose pick was undone to the earliest
 * pick of theirs that still stands without one, which only drafts made
 * before a season shared its picks, or a merge of accounts, leave.
 */
export async function passClaim(
  trx: Transaction<Database>,
  seasonId: string,
  playerId: string
): Promise<void> {
  await sql`
    with recursive ${accountsOf([playerId])},
    standing as (
      select k.draft_id, k.id, k.created_at, k.season_id from accounts a
        join draft_picks k on k.player_id = a.id and k.undone_at is null
        join league_drafts d on d.id = k.draft_id
        where d.season_id = ${seasonId}
    )
    update draft_picks k set season_id = ${seasonId}
      from (
        select draft_id, id from standing
          where not exists (select 1 from standing where season_id is not null)
          order by created_at, draft_id, id limit 1
      ) next
      where k.draft_id = next.draft_id and k.id = next.id`.execute(trx)
}

/**
 * Takes people added straight to the season out of it, all or none, in the
 * same statements however many there are. Refused while a draft of the season
 * has one of them picked, or while a team of it has one who was not added;
 * nothing is done for somebody who is not in it. `refusal` words a refusal
 * about the first of them it holds for, and by default says it as it is.
 * Answers whom it took out, by the ids they were asked by.
 */
export async function takeOutOfSeason(
  trx: Transaction<Database>,
  seasonId: string,
  userIds: readonly string[],
  refusal: (userId: string, reason: string) => Promise<string> = async (
    _userId,
    reason
  ) => reason
): Promise<string[]> {
  await lockSeasonPicks(trx, seasonId)
  await lockPlayerEdits(trx)
  const picked = await pickedInSeason(trx, seasonId, userIds)
  const held = userIds.find(userId => picked.has(userId))
  if (held != null) {
    const draft = picked.get(held)!
    const { state } = await trx
      .selectFrom('league_drafts')
      .select('state')
      .where('id', '=', draft.id)
      .executeTakeFirstOrThrow()
    // A published draft's picks can no longer be undone.
    throw conflict(
      await refusal(
        held,
        state === 'published'
          ? `Picked in ${draft.name}, which is published`
          : `Picked in ${draft.name}. Undo that pick first`
      )
    )
  }
  const removed = await removeFromSeason(trx, seasonId, userIds)
  const left = userIds.filter(userId => !removed.has(userId))
  const rostered = await inSeason(trx, seasonId, left)
  const playing = left.find(userId => rostered.has(userId))
  if (playing != null)
    throw conflict(
      await refusal(playing, 'Remove them from their team instead')
    )
  return [...removed]
}

/** The season's teams each of these people plays on, by team name. */
async function teamsInSeason(
  db: Kysely<Database>,
  seasonId: string,
  userIds: readonly string[]
): Promise<Map<string, SeasonPlayer['teams']>> {
  const held = new Map<string, SeasonPlayer['teams']>()
  if (userIds.length === 0) return held
  const { rows } = await sql<{
    asked: string
    id: string
    name: string
    division: string
  }>`
    with recursive ${accountsOf(userIds)}
    select distinct a.asked, t.id, t.name, d.name as division from accounts a
      join memberships m on m.user_id = a.id and m.is_player
      join teams t on t.id = m.team_id and t.merged_into is null
      join division_teams dt on dt.team_id = t.id and dt.active
      join divisions d on d.id = dt.division_id
      where d.season_id = ${seasonId}
      order by t.name, division, t.id`.execute(db)
  for (const { asked, id, name, division } of rows)
    held.set(asked, [...(held.get(asked) ?? []), { id, name, division }])
  return held
}

/** The assessment or the draft of a season that its players are offered to. */
export interface SeasonOffer {
  kind: 'assessment' | 'draft'
  id: string
}

/** `forAssessment` or `forDraft` of the season's players, one of them or neither. */
export function seasonOfferOf(
  query: Record<string, unknown>
): SeasonOffer | undefined {
  const { forAssessment, forDraft } = query
  if (forAssessment === undefined && forDraft === undefined) return undefined
  if (forAssessment !== undefined && forDraft !== undefined)
    throw badRequest('Ask for an assessment or for a draft, not both')
  const id = forAssessment ?? forDraft
  if (typeof id !== 'string' || id === '')
    throw badRequest('Choose an assessment or a draft by its id')
  return { kind: forDraft === undefined ? 'assessment' : 'draft', id }
}

/** 404 unless the assessment or the draft is one of this season's. */
export async function requireInSeason(
  db: Kysely<Database>,
  seasonId: string,
  { kind, id }: SeasonOffer
): Promise<void> {
  const held = await db
    .selectFrom(kind === 'draft' ? 'league_drafts' : 'league_assessments')
    .select('id')
    .where('id', '=', id)
    .where('season_id', '=', seasonId)
    .executeTakeFirst()
  if (held == null) throw notFound()
}

/**
 * Whom of the season's people an assessment or a draft may add. To an
 * assessment, everybody not in it. To a draft, everybody who is on no team
 * of the season, not in the draft, and picked in none of the season's drafts:
 * a pick still standing, also in a draft that is published, by whichever
 * account of theirs.
 */
export function offeredPeople(
  seasonId: string,
  { kind, id }: SeasonOffer
): RawBuilder<unknown> {
  const taken =
    kind === 'assessment'
      ? sql`select user_id from assessment_players where assessment_id = ${id}`
      : sql`select user_id from draft_players where draft_id = ${id}
          union select k.player_id from draft_picks k
            join league_drafts d on d.id = k.draft_id
            where d.season_id = ${seasonId} and k.undone_at is null`
  return sql`
    with recursive taken(id) as (
      ${taken}
      union
      select u.merged_into from taken t join users u on u.id = t.id
        where u.merged_into is not null
    )
    select p.* from (${seasonPeople(
      seasonId,
      kind === 'draft' ? { rostered: false } : {}
    )}) p where not exists (select 1 from taken t where t.id = p.id)`
}

/** Who of those offered to add: these people, or everybody but these. */
export type SeasonChoice = { playerIds: string[] } | { exceptIds: string[] }

/**
 * What an add from the season asks for: `{ playerIds }`, or
 * `{ all: true, exceptIds }` for everybody offered at that moment.
 */
export function seasonChoiceOf(body: Record<string, unknown>): SeasonChoice {
  const { playerIds, all, exceptIds } = body
  const idsOf = (value: unknown): string[] => {
    if (
      !Array.isArray(value) ||
      value.some(id => typeof id !== 'string' || id === '')
    )
      throw badRequest('Choose each player by id')
    if (value.length > SEASON_CHOICE_MAX) throw badRequest(TOO_MANY_CHOSEN)
    return [...new Set(value as string[])]
  }
  if (all === true) {
    if (playerIds !== undefined)
      throw badRequest('Choose players or everybody, not both')
    return { exceptIds: idsOf(exceptIds ?? []) }
  }
  if ((all !== undefined && all !== false) || exceptIds !== undefined)
    throw badRequest('Only everybody can be added with exceptions')
  const chosen = idsOf(playerIds)
  if (chosen.length === 0) throw badRequest('Choose at least one player')
  return { playerIds: chosen }
}

/**
 * The ids an add from the season puts in its assessment or draft: whom it
 * offers (`offeredPeople`), narrowed to the choice, as one query to insert
 * from. Somebody chosen whom it no longer offers is left out.
 */
export function chosenPeople(
  seasonId: string,
  offer: SeasonOffer,
  choice: SeasonChoice
): RawBuilder<unknown> {
  const among =
    'playerIds' in choice
      ? sql`o.id in (${openAccountsOf(choice.playerIds)})`
      : sql`o.id not in (${openAccountsOf(choice.exceptIds)})`
  return sql`select o.id from (${offeredPeople(seasonId, offer)}) o where ${among}`
}

/** 409 when somebody chosen one by one has left the season since. */
export async function requireChosenInSeason(
  db: Kysely<Database>,
  seasonId: string,
  choice: SeasonChoice
): Promise<void> {
  if (!('playerIds' in choice)) return
  const held = await inSeason(db, seasonId, choice.playerIds)
  if (held.size < choice.playerIds.length)
    throw conflict('A player you chose is no longer in this season')
}

interface PlayerRow extends NameRow {
  avatar_path: string | null
  direct: boolean
}

/**
 * Whom of the players of a league's seasons, assessments and drafts its
 * administrator reads in full: everybody, so that they can tell two players
 * apart, also one on none of the league's teams. Callers ask only for such
 * an administrator, never for an assessor or a head coach, and this is the
 * one place that says so: `undefined` would leave it to whom they may read in full anywhere
 * (`mayViewFullNames`). A machine, and a read whose names go to a model,
 * still read short names (`fullNamesFor`).
 */
export function adminReadsInFull(userIds: string[]): string[] | undefined {
  return userIds
}

/**
 * A page of the season's players by name, each once, with the season's teams
 * they play on and whether they were added straight to it. The first page of
 * the whole list says how many there are; a search does not. With `offer`,
 * only those that assessment or draft may add (`offeredPeople`). A whole slug
 * answers the one player of them it names.
 */
export async function seasonPlayerPage(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings | null,
  seasonId: string,
  ask: NameAsk,
  offer?: SeasonOffer
): Promise<SeasonPlayerPage> {
  const page = await namePageOrSlug<PlayerRow>(
    db,
    actor,
    offer == null ? seasonPeople(seasonId) : offeredPeople(seasonId, offer),
    ask,
    adminReadsInFull
  )
  const teams = await teamsInSeason(
    db,
    seasonId,
    page.rows.map(row => row.id)
  )
  return {
    items: page.rows.map(row => ({
      userId: row.id,
      name: page.naming.names.get(row.id) ?? '',
      avatarUrl: space == null ? null : imageUrl(space, row.avatar_path),
      teams: teams.get(row.id) ?? [],
      added: row.direct
    })),
    nextCursor: page.nextCursor,
    prevCursor: null,
    anchorId: null,
    counts: null,
    total: page.total
  }
}

/** One player of the season as its list shows them, by an id of theirs. */
export async function seasonPlayer(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings | null,
  seasonId: string,
  userId: string
): Promise<SeasonPlayer | undefined> {
  const { rows } = await sql<{
    id: string
    first_name: string | null
    last_name: string | null
    display_name: string
    avatar_path: string | null
    added: boolean
  }>`
    with recursive ${accountsOf([userId])}
    select u.id, u.first_name, u.last_name, u.display_name, u.avatar_path,
      exists (
        select 1 from season_players sp
          where sp.season_id = ${seasonId}
            and sp.user_id in (select id from accounts)
      ) as added
      from survivors s join users u on u.id = s.id`.execute(db)
  if (rows.length === 0) return undefined
  const [row] = rows
  const person = {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    displayName: row.display_name
  }
  const [{ names }, teams] = await Promise.all([
    readerNaming(db, [{ person }], readerOf(actor), {
      readsFull: adminReadsInFull([row.id])
    }),
    teamsInSeason(db, seasonId, [row.id])
  ])
  return {
    userId: row.id,
    name: names.get(row.id) ?? '',
    avatarUrl: space == null ? null : imageUrl(space, row.avatar_path),
    teams: teams.get(row.id) ?? [],
    added: row.added
  }
}
