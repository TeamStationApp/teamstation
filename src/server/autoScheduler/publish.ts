import type { Kysely } from 'kysely'

import type { PlannedGame } from '../../common/autoScheduler/types'
import { badRequest, conflict } from '../../common/errors'
import type { PlannedPractice } from '../../common/practiceScheduler/types'
import {
  editedGames,
  editedPractices,
  type Publication
} from '../../common/schedulePreviews'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withRolesRead } from '../db/readOnce'
import { runsOf } from '../db/runs'
import type { Clock } from '../groups/requests'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { cancelAsRescheduled, changedDivisions, type Tallies } from './cancel'
import { checkedOf, runLeagueIds } from './placementChecks'
import { lockReplaceable, practiceInputs } from './practiceInput'
import { deletePractices, insertPractices } from './practices'
import {
  asRead,
  buildsPractices,
  currentHoldings,
  editsOf,
  heldBy,
  holdingOf,
  lockGameClosures,
  lockLeaguesForWrite,
  optionsOf,
  practiceLeaguesOf,
  practicesOf,
  previewFor,
  type PreviewRow,
  previewView,
  rescheduleKey,
  snapshotOf,
  unfitPractices
} from './previews'
import {
  type ProposeOptions,
  proposePlanned,
  requireScheduleSendSupport
} from './propose'
import { gamesToReschedule } from './reschedule'
import { ruleProblem } from './rules'
import { markSchedulesChanged } from './scheduleChanges'
import {
  pendingSchedulerProposals,
  type RescheduleRef,
  ruleContext,
  runGames,
  type Snapshot,
  upcoming
} from './snapshot'

type Db = Kysely<Database>

/** One game or practice that can no longer be published as it was built. */
interface Stale {
  /** The game's key, or the practice's; the id of a team or a division. */
  gameKey: string
  problem: string
}

/** The divisions of a preview that play games: all, in one of games alone. */
const playingIds = ({ divisions }: Snapshot): string[] =>
  divisions.flatMap(({ id, playsGames }) => (playsGames === false ? [] : [id]))

/**
 * Checks an option's games against what holds the fields and teams now,
 * passing over `leaveOut`, the games and practices it takes off, and against
 * each other; and that what the build counted on is still there, with nothing
 * new beside it: no game scheduled or proposed by the Auto-Scheduler since, no
 * counted game or proposal gone, and every game it replaces still to come.
 * A game whose time has passed is stale as well.
 */
async function recheck(
  trx: Db,
  row: PreviewRow,
  games: PlannedGame[],
  leaveOut: string[],
  clock: Clock
): Promise<Stale[]> {
  const snap = snapshotOf(row)
  const stale: Stale[] = []
  const now = clock.now()
  const divisionIds = playingIds(snap)
  const inRun = new Set(snap.divisions.map(({ id }) => id))
  const known = new Set(snap.knownGameIds)
  const fresh = (await runGames(trx, divisionIds)).filter(
    game => upcoming(game, now) && !known.has(game.id)
  )
  for (const game of fresh)
    stale.push({
      gameKey: game.id,
      problem:
        'A game was scheduled in these divisions since this preview was built.'
    })
  const proposals = await pendingSchedulerProposals(trx, divisionIds, clock)
  for (const proposal of proposals)
    if (!known.has(proposal.key))
      stale.push({
        gameKey: proposal.key,
        problem:
          'A game was proposed in these divisions since this preview was built.'
      })
  // The games it replaces must still be there to replace, and still count in
  // the run's divisions, one that plays none in this build included: Counts in
  // may have moved one to the other team's.
  if (snap.replaceGameIds.length > 0) {
    const replaced = new Map(
      (
        await trx
          .selectFrom('games')
          .select(['id', 'status', 'start_at', 'division_id'])
          .where('id', 'in', snap.replaceGameIds)
          .execute()
      ).map(game => [game.id, game])
    )
    for (const id of snap.replaceGameIds) {
      const game = replaced.get(id)
      if (
        game?.status !== 'scheduled' ||
        game.start_at.getTime() <= now.getTime() ||
        game.division_id == null ||
        !inRun.has(game.division_id)
      )
        stale.push({
          gameKey: id,
          problem:
            'A game this preview replaces was played, canceled or moved since it was built.'
        })
    }
  }
  // The games and proposals the build counted (its kept games aside).
  const counted = [
    ...new Set(
      snap.engine.fixed
        .map(game => game.key)
        .filter(key => !key.startsWith('kept:'))
    )
  ]
  const standing = new Set([
    ...proposals.map(proposal => proposal.key),
    ...(counted.length === 0
      ? []
      : await trx
          .selectFrom('games')
          .select('id')
          .where('id', 'in', counted)
          .where('status', '!=', 'cancelled')
          .execute()
    ).map(game => game.id)
  ])
  for (const key of counted)
    if (!standing.has(key))
      stale.push({
        gameKey: key,
        problem:
          'A game this preview counted on was canceled, declined or withdrawn since it was built.'
      })
  const teamIds = [
    ...new Set(games.flatMap(game => [game.homeTeamId, game.awayTeamId]))
  ]
  const merged =
    teamIds.length === 0
      ? []
      : await trx
          .selectFrom('teams')
          .select('id')
          .where('id', 'in', teamIds)
          .where('merged_into', 'is not', null)
          .execute()
  for (const team of merged)
    stale.push({
      gameKey: team.id,
      problem: 'A team in this preview has since been merged into another.'
    })
  const { holdings, headCoaches, role } = await currentHoldings(
    trx,
    row.league_id,
    snap,
    clock,
    leaveOut
  )
  const context = ruleContext(
    snap,
    [...holdings, ...games.map(holdingOf)],
    headCoaches,
    role
  )
  const checked = checkedOf(snap)
  const liveKeys = new Set(holdings.map(holding => holding.key))
  for (const game of games) {
    if (liveKeys.has(game.key)) {
      stale.push({
        gameKey: game.key,
        problem:
          'A game identifier now matches an existing booking. Recalculate this preview.'
      })
      continue
    }
    if (Date.parse(game.startAt) <= now.getTime()) {
      stale.push({ gameKey: game.key, problem: 'This game’s time has passed.' })
      continue
    }
    const problem = ruleProblem(checked(game), context)
    if (problem != null) stale.push({ gameKey: game.key, problem })
  }
  return stale
}

/**
 * Checks an option's practices, with its games planned, against the calendars
 * and settings of their leagues as they stand now, from one read for them all,
 * passing over `leaveOut`. A division that has left its league since is stale
 * itself, and its practices are checked no further.
 */
async function recheckPractices(
  trx: Db,
  actor: Actor,
  row: PreviewRow,
  games: PlannedGame[],
  practices: PlannedPractice[],
  leaveOut: string[],
  clock: Clock
): Promise<Stale[]> {
  if (practices.length === 0) return []
  const snap = snapshotOf(row)
  const built = practiceLeaguesOf(snap)
  const rows = await trx
    .selectFrom('divisions')
    .select(['id', 'league_id'])
    .where(
      'id',
      'in',
      built.flatMap(league => league.divisionIds)
    )
    .execute()
  const leagueOf = new Map(rows.map(each => [each.id, each.league_id]))
  const left = new Set(
    built.flatMap(({ leagueId, divisionIds }) =>
      divisionIds.filter(id => leagueOf.get(id) !== leagueId)
    )
  )
  const leagues = await practiceInputs(
    trx,
    actor,
    built.flatMap(({ leagueId, divisionIds }) => {
      const standing = divisionIds.filter(id => !left.has(id))
      return standing.length === 0 ? [] : [{ leagueId, divisionIds: standing }]
    }),
    clock,
    { leaveOut, runLeagueIds: runLeagueIds(snap, row.league_id) }
  )
  const unfit = await unfitPractices(
    leagues,
    practices.filter(({ divisionId }) => !left.has(divisionId)),
    { games, ...heldBy(snap) }
  )
  return [
    ...[...left].map(id => ({
      gameKey: id,
      problem: 'A division in this preview has since left its league.'
    })),
    ...unfit.map(key => ({
      gameKey: key,
      problem: 'A practice no longer fits its field, its team or its dates.'
    }))
  ]
}

/** Two teams, either way round. */
function pairOf(homeTeamId: string, awayTeamId: string): string {
  return [homeTeamId, awayTeamId].sort().join('|')
}

/**
 * The listed games a publication places again: those whose own key it
 * placed first, then one more for each further game of the same two teams
 * that it places or an admin added, never a game it only moved.
 */
async function placedAgain(
  trx: Db,
  refs: RescheduleRef[],
  games: PlannedGame[]
): Promise<RescheduleRef[]> {
  if (refs.length === 0) return []
  const rows = await trx
    .selectFrom('schedule_preview_games')
    .select(['preview_id', 'game_key', 'home_team_id', 'away_team_id'])
    .where(eb =>
      eb.or(
        refs.map(ref =>
          eb.and([
            eb('preview_id', '=', ref.previewId),
            eb('game_key', '=', ref.gameKey)
          ])
        )
      )
    )
    .execute()
  // A game the same build only moved (`replaced:`) re-places nothing.
  const spare = new Map<string, number>()
  for (const game of games.filter(item => !item.key.startsWith('replaced:'))) {
    const pair = pairOf(game.homeTeamId, game.awayTeamId)
    spare.set(pair, (spare.get(pair) ?? 0) + 1)
  }
  const keys = new Set(games.map(game => game.key))
  const take = (pair: string): boolean => {
    const left = spare.get(pair) ?? 0
    if (left === 0) return false
    spare.set(pair, left - 1)
    return true
  }
  const ordered = [
    ...rows.filter(item =>
      keys.has(
        rescheduleKey({ previewId: item.preview_id, gameKey: item.game_key })
      )
    ),
    ...rows.filter(
      item =>
        !keys.has(
          rescheduleKey({ previewId: item.preview_id, gameKey: item.game_key })
        )
    )
  ]
  return ordered
    .filter(item => take(pairOf(item.home_team_id, item.away_team_id)))
    .map(item => ({ previewId: item.preview_id, gameKey: item.game_key }))
}

/** Marks these listed games resolved, those of each preview at once. */
export async function resolveListed(
  trx: Db,
  refs: RescheduleRef[],
  clock: Clock
): Promise<void> {
  const keys = new Map<string, string[]>()
  for (const ref of refs)
    keys.set(ref.previewId, [...(keys.get(ref.previewId) ?? []), ref.gameKey])
  for (const [previewId, gameKeys] of keys)
    for (const run of runsOf(gameKeys))
      await trx
        .updateTable('schedule_preview_games')
        .set({ resolved_at: clock.now() })
        .where('preview_id', '=', previewId)
        .where('game_key', 'in', run)
        .where('resolved_at', 'is', null)
        .execute()
}

/**
 * Publishes one option of an open preview, once: it rechecks every game and
 * practice, takes the replaced ones off the schedules, proposes the option's
 * games as their divisions and puts its practices on the calendar, resolves
 * the listed games it placed again, and marks the changed divisions for a
 * separate send to team staff. Both kinds are published or neither. A preview
 * already published answers with what it published. `options` choose how the
 * games are proposed (`ProposeOptions`), never what is proposed, and say
 * whether the app shows practices: one that does not may not publish or
 * replace them.
 */
export async function publishPreview(
  db: Db,
  actor: Actor,
  previewId: string,
  optionIndex: number,
  clock: Clock,
  {
    supportsPractices = true,
    ...options
  }: ProposeOptions & { supportsPractices?: boolean } = {}
): Promise<Publication> {
  return await atomic(db, async trx => {
    await lockKeys(trx, [`schedule-preview:${previewId}`])
    const row = await previewFor(trx, actor, previewId, { forUpdate: true })
    const snap = snapshotOf(row)
    // One that only takes old practices off says so too.
    const withPractices =
      buildsPractices(snap) || (snap.replacePracticeIds?.length ?? 0) > 0
    if (withPractices) requireScheduleSendSupport(supportsPractices)
    const leagueIds = runLeagueIds(snap, row.league_id)
    const practicesIn = (of: PreviewRow, index: number): PlannedPractice[] =>
      editedPractices(practicesOf(of)?.options[index] ?? {}, editsOf(of), index)
    // One publication of each of its leagues at a time, so each sees the last.
    await lockLeaguesForWrite(trx, actor, leagueIds)
    const counts = async (current: PreviewRow): Promise<Publication> => {
      const preview = await previewView(trx, current, clock, {
        practices: false
      })
      return {
        preview,
        scheduled: preview.published.filter(game => game.state === 'scheduled')
          .length,
        awaiting: preview.published.filter(game => game.state === 'awaiting')
          .length,
        removed: current.removed_games ?? 0,
        ...(withPractices && {
          practices: {
            scheduled: practicesIn(current, current.published_option ?? 0)
              .length,
            removed: current.removed_practices ?? 0
          }
        })
      }
    }
    if (row.status === 'published') return await counts(row)
    // The answer is made from it: a row's practices can be megabytes, and it
    // is held until the write ends.
    const read = asRead(row)
    if (row.status === 'building')
      throw conflict('The device has not finished this schedule')
    if (row.status === 'discarded')
      throw conflict('This preview was replaced by a newer one')
    const option = optionsOf(row)[optionIndex]
    if (option == null) throw badRequest('Choose one of the preview’s options')
    const games = editedGames(option, editsOf(row), optionIndex)
    const practices = practicesIn(row, optionIndex)
    const fields = await lockGameClosures(trx, leagueIds, [
      ...games,
      ...practices
    ])
    // One that has started or changed since the build stays, and counts.
    const replaced = await lockReplaceable(
      trx,
      leagueIds,
      snap.divisions.map(({ id }) => id),
      snap.replacePracticeIds ?? [],
      clock.now()
    )
    const leaveOut = [...snap.replaceGameIds, ...replaced.map(({ id }) => id)]
    const stale = [
      ...(await recheck(trx, row, games, leaveOut, clock)),
      ...(await recheckPractices(
        trx,
        actor,
        row,
        games,
        practices,
        leaveOut,
        clock
      ))
    ]
    if (stale.length > 0)
      throw conflict(
        'Something changed since this preview was built. Build it again.',
        { stale }
      )
    // Every game checks the same people's rights, and reads the same teams,
    // divisions, fields and accounts, none of which a publication changes: each
    // is read once.
    const published = await withRolesRead(trx, async () => {
      const tallies: Tallies = new Map()
      // Only the games still scheduled are replaced; a rainout since is not.
      const removed = await cancelAsRescheduled(
        trx,
        snap.replaceGameIds,
        clock,
        actor.userId,
        tallies
      )
      await deletePractices(trx, replaced)
      await proposePlanned(
        trx,
        actor,
        row.id,
        snap,
        games,
        clock,
        tallies,
        options
      )
      await insertPractices(
        trx,
        practices,
        fields,
        { schedule_preview_id: row.id },
        clock.now()
      )
      // Once for the practices of every league, removed and new.
      await refreshFieldWarnings(
        trx,
        [
          ...replaced.map(practice => practice.field_id),
          ...practices.map(practice => practice.fieldId)
        ],
        clock,
        [],
        'record',
        leagueIds
      )
      // A full build places again every game of its divisions that one of its
      // leagues lists and that it was built with; one listed since stays
      // listed. A partial build resolves the listed games it places again: one
      // listed game for each game of the same two teams, whether the engine
      // placed it or an admin added it by hand.
      const builtWith = new Set(
        snap.reschedules.map(ref => `${ref.previewId}\u0000${ref.gameKey}`)
      )
      const resolve =
        row.mode === 'full'
          ? (
              await gamesToReschedule(trx, leagueIds, clock, {
                divisionIds: playingIds(snap)
              })
            ).filter(game =>
              builtWith.has(`${game.previewId}\u0000${game.gameKey}`)
            )
          : await placedAgain(trx, snap.reschedules, games)
      await resolveListed(trx, resolve, clock)
      const changes = {
        status: 'published' as const,
        published_option: optionIndex,
        published_at: clock.now(),
        removed_games: removed.length,
        ...(withPractices && { removed_practices: replaced.length })
      }
      await trx
        .updateTable('schedule_previews')
        .set(changes)
        .where('id', '=', row.id)
        .execute()
      await markSchedulesChanged(
        trx,
        [
          ...changedDivisions(tallies),
          ...replaced.flatMap(practice => practice.division_id ?? []),
          ...practices.map(practice => practice.divisionId)
        ],
        clock.now()
      )
      return changes
    })
    return await counts({ ...read, ...published })
  })
}
