import { type Kysely, type RawBuilder, sql } from 'kysely'

import { hasExitVelocity } from '../../common/battedBall'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import { DEFAULT_HARD_HIT_MPH } from '../../common/hardHit'
import { makeId } from '../../common/ids'
import { type Database, isConnectionUnavailable } from '../db/database'
import { lockedRulesOf } from '../gameRules/lockedRules'
import { resolvedFenceDistance } from '../games/fenceDistance'
import { notifyGameChange } from '../socket/gameChanges'
import { expandedGameStatLines } from '../stats/expandedStats'
import type { ChargedPlay } from '../stats/gumboStats'
import { type PlateAppearance, rowsOf } from '../stats/plateAppearances'

export type Clock = () => Date

/**
 * How long a live game waits after a build began before it builds again.
 * Requests that arrive in the gap cost one build, of the latest generation. A
 * final game builds at once.
 */
export const BUILD_GAP_MS = 3000

/**
 * The version of this builder's counting. A stored game counted by an older
 * one is counted again (`requestOutdated`), so raise it when a change to the
 * counting has to reach the games already stored.
 */
export const COUNTING = 1

/**
 * How many stored games are asked to count again at a time. A play posted
 * meanwhile waits for what is left of its batch, so this bounds that wait.
 */
export const RECOUNT_BATCH = 25

/** The speed a division's games count a hard hit ball from, as they are now. */
const hardHitMphOf = sql<number>`coalesce(divisions.hard_hit_mph, ${DEFAULT_HARD_HIT_MPH}::integer)`

/** The owed game's own status, read by its key only where it is asked for. */
const statusOfGame = sql<string>`(select games.status from games
  where games.id = game_stats_state.game_id)`

/**
 * Optional callback between reading the game and writing the result.
 * Tests use it for "post during build" and "user deleted mid-build".
 */
export type AfterReadHook = (args: {
  db: Kysely<Database>
  gameId: string
  gen: number
}) => Promise<void>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Every positive numeric player id a play names where the stats builder can
 * charge a figure to him: the matchup, the runners, and the play events'
 * players and the men they replaced (a strikeout under 9.15(b) is charged to
 * a batter named only as a pinch hitter's `replacedPlayer`).
 */
export function namedPlayerIds(plays: unknown[]): number[] {
  const ids = new Set<number>()
  const take = (player: unknown): void => {
    if (!isRecord(player)) return
    const id = player.id
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
      ids.add(id)
    }
  }
  for (const play of plays) {
    if (!isRecord(play)) continue
    const matchup = isRecord(play.matchup) ? play.matchup : {}
    take(matchup.batter)
    take(matchup.pitcher)
    const runners = Array.isArray(play.runners) ? play.runners : []
    for (const entry of runners) {
      if (!isRecord(entry)) continue
      const details = isRecord(entry.details) ? entry.details : {}
      take(details.runner)
      take(details.responsiblePitcher)
      take(details.pitcher)
    }
    const events = Array.isArray(play.playEvents) ? play.playEvents : []
    for (const event of events) {
      if (!isRecord(event)) continue
      take(event.player)
      take(event.replacedPlayer)
    }
  }
  return [...ids]
}

/**
 * Drain every owed game. `clock()` supplies every stored timestamp and every
 * retry comparison. Those writes do not call Postgres `now()`. `isStopped`
 * ends the drain after the game in hand so a shutdown does not wait out the
 * whole queue.
 *
 * Once no owed game may build now, stored games whose counting is out of date
 * are asked for a batch at a time, until none is left: a game somebody posts
 * to never waits behind the whole history, and the history needs no second
 * poke. Each batch gives a game another process held one more try. Those
 * counted by a division's old hard-hit speed are among them only with
 * `speeds`, for a caller told that one may have changed.
 */
export async function drain(
  db: Kysely<Database>,
  clock: Clock,
  afterRead?: AfterReadHook | null,
  isStopped: () => boolean = () => false,
  speeds = false
): Promise<void> {
  await requestRecounts(db, clock)
  const skipped = new Set<string>()
  let recounted = 0
  for (;;) {
    if (isStopped()) return
    const result = await buildNext(db, clock, skipped, afterRead)
    if (result === 'empty') {
      const asked = await requestOutdated(db, clock, speeds)
      if (asked === 0) break
      recounted += asked
      console.log(`stats builder: counting ${asked} stored games again`)
      skipped.clear()
      continue
    }
    if (result.kind === 'skipped') {
      skipped.add(result.gameId)
      continue
    }
    if (isStopped()) return
  }
  if (recounted > 0)
    console.log(`stats builder: counted ${recounted} stored games again`)
}

/**
 * Ask for stored games to be counted again, at most `RECOUNT_BATCH`, and
 * answer how many were asked for. None already owed is asked for: one that
 * keeps failing has its own retry, and holds up nobody else.
 *
 * First the games whose last build was not by `COUNTING`: an older one's, an
 * older builder's during a deploy (it leaves `counted_generation` behind), or
 * none. Its index lists them, so once history is counted this is one probe.
 *
 * Then, with `speeds` and for what is left of the batch, those with a radar's
 * exit velocity counted by a speed that is no longer their division's. That
 * reads every such game there is and its division, however few are out of
 * date, so it is left for when a speed may have changed.
 */
export async function requestOutdated(
  db: Kysely<Database>,
  clock: Clock,
  speeds: boolean
): Promise<number> {
  const now = clock()
  const ask = async (outdated: RawBuilder<unknown>): Promise<number> => {
    const { rows } = await sql`
      update game_stats_state
      set requested_generation = game_stats_state.requested_generation + 1,
          status = 'pending',
          attempts = 0,
          retry_at = null,
          requested_at = ${now}
      from (${outdated}) outdated
      where game_stats_state.game_id = outdated.game_id
      returning game_stats_state.game_id
    `.execute(db)
    return rows.length
  }
  // `skip locked`: a game whose state another process is writing is about to
  // be current, or is found next time.
  const recounted = await ask(sql`
    select game_id from game_stats_state
    where (case when counted_generation = built_generation then counting else 0 end)
        < ${COUNTING}::integer
      and requested_generation <= built_generation
    limit ${RECOUNT_BATCH}
    for update skip locked
  `)
  if (!speeds || recounted >= RECOUNT_BATCH) return recounted
  return (
    recounted +
    (await ask(sql`
      select state.game_id from game_stats_state state
      join games on games.id = state.game_id
      left join divisions on divisions.id = games.division_id
      where state.hard_hit_mph is not null
        and state.hard_hit_mph <> ${hardHitMphOf}
        and state.requested_generation <= state.built_generation
      limit ${RECOUNT_BATCH - recounted}
      for update of state skip locked
    `))
  )
}

/**
 * Ask for a build of every game migration 151 listed in
 * `game_stats_recount`: the games whose locked rules do not fold like
 * Baseball, which an older builder counted as Baseball. The migration asks
 * for nothing itself, since an older builder still running would build the
 * request by the old counting; only this builder turns the list into
 * requests, and only its build of a game takes the game off the list. A
 * listed game already owed is not asked again, and a listed game since
 * deleted leaves the list. One statement, over a list that only shrinks.
 */
export async function requestRecounts(
  db: Kysely<Database>,
  clock: Clock
): Promise<void> {
  const now = clock()
  await sql`
    with gone as (
      delete from game_stats_recount r
      where not exists (select 1 from games where games.id = r.game_id)
    )
    insert into game_stats_state
      (game_id, requested_generation, status, attempts, retry_at, requested_at)
    select r.game_id, 1, 'pending', 0, null, ${now}
    from game_stats_recount r
    join games on games.id = r.game_id
    on conflict (game_id) do update
    set requested_generation = game_stats_state.requested_generation + 1,
        status = 'pending',
        attempts = 0,
        retry_at = null,
        requested_at = ${now}
    where game_stats_state.requested_generation
      <= game_stats_state.built_generation
  `.execute(db)
}

/**
 * The advisory key a build holds for its game's whole transaction, taken with
 * `hashtext` before it touches any of the game's rows. Whoever else writes a
 * game's stats rows takes it first too, so the two never lock them in
 * opposite orders.
 */
export function gameStatsLock(gameId: string): string {
  return `game_stats:${gameId}`
}

type BuildResult =
  | 'empty'
  | { kind: 'skipped'; gameId: string }
  | { kind: 'done' }
  | { kind: 'failed' }

/** Build one owed game (or skip/fail). Exported for the mid-build poke test. */
export async function buildNext(
  db: Kysely<Database>,
  clock: Clock,
  skipped: ReadonlySet<string> = new Set(),
  afterRead?: AfterReadHook | null
): Promise<BuildResult> {
  const now = clock()
  // `built_at` holds when the game's last build began, since every build
  // stores this `now`.
  const gapStart = new Date(now.getTime() - BUILD_GAP_MS)
  // Object box so catch can read the pick; a `let` assigned only inside the
  // transaction callback is narrowed to `null`/`never` by control-flow analysis.
  const picked = { gameId: null as string | null, gen: 0 }

  try {
    const outcome = await db.transaction().execute(async trx => {
      // Walked in `requested_at` order down the owed index, stopping at the
      // first game that may build. No join: a game's status is looked up
      // only for one still inside its gap, so a seeded history of thousands
      // owed costs what one owed game does.
      let query = trx
        .selectFrom('game_stats_state')
        .select(['game_id', 'requested_generation'])
        .whereRef('requested_generation', '>', 'built_generation')
        .where(eb =>
          eb.or([eb('retry_at', 'is', null), eb('retry_at', '<=', now)])
        )
        .where(eb =>
          eb.or([
            eb('built_at', 'is', null),
            eb('built_at', '<=', gapStart),
            eb(statusOfGame, '=', 'final')
          ])
        )
        .orderBy('requested_at', 'asc')
        .orderBy('game_id', 'asc')
        .limit(1)

      if (skipped.size > 0) {
        query = query.where('game_id', 'not in', [...skipped])
      }

      const owed = await query.executeTakeFirst()
      if (owed == null) return 'empty' as const

      const gameId = owed.game_id
      const gen = Number(owed.requested_generation)
      picked.gameId = gameId
      picked.gen = gen

      const lock = await sql<{ locked: boolean }>`
        select pg_try_advisory_xact_lock(
          hashtext(${gameStatsLock(gameId)})
        ) as locked
      `.execute(trx)
      if (!lock.rows[0]?.locked) {
        return { kind: 'skipped' as const, gameId }
      }

      const game = await trx
        .selectFrom('games')
        .leftJoin('divisions', 'divisions.id', 'games.division_id')
        .select([
          'games.home_team_id',
          'games.away_team_id',
          'games.currentPlay',
          'games.locked_rules',
          'games.locked_at',
          resolvedFenceDistance.as('fenceDistanceFt'),
          hardHitMphOf.as('hardHitMph')
        ])
        .where('games.id', '=', gameId)
        .executeTakeFirst()
      if (game == null) {
        throw new Error(`game ${gameId} not found`)
      }
      // The rules the game's plays were folded by: the same reader the fold
      // and the playback boxes use, so they never disagree about a game.
      const rules = lockedRulesOf(gameId, game) ?? BASEBALL_GAME_RULES

      const eventRows = await trx
        .selectFrom('events')
        .select(['gumbo', 'atBatIndex'])
        .where('gameId', '=', gameId)
        .orderBy('atBatIndex', 'asc')
        .execute()
      // Reopened at-bats retain their event identity and annotations. Their
      // previous completed result is no longer part of the game's statistics.
      const openIndex = (game.currentPlay as CurrentPlay | null)?.about
        ?.atBatIndex
      const plays = eventRows
        .filter(row => row.atBatIndex !== openIndex)
        .map(row => row.gumbo as GumboPlay)

      const counting = {
        fenceDistanceFt: Number(game.fenceDistanceFt),
        hardHitMph: Number(game.hardHitMph)
      }
      // Kept only where it decided something: a game with no reading counts
      // the same at any speed.
      const hardHitMph = hasExitVelocity(plays) ? counting.hardHitMph : null

      const named = namedPlayerIds(plays)
      const knownUsers = new Set<number>()
      if (named.length > 0) {
        const users = await trx
          .selectFrom('gumbo_ids')
          .select('gumbo_id')
          .where('gumbo_id', 'in', named)
          .execute()
        for (const user of users) knownUsers.add(user.gumbo_id)
      }

      if (afterRead != null) {
        await afterRead({ db: trx, gameId, gen })
      }

      const teams = {
        homeTeamId: game.home_team_id,
        awayTeamId: game.away_team_id
      }
      const started = Date.now()

      if (plays.length === 0) {
        await trx
          .deleteFrom('game_player_stats')
          .where('game_id', '=', gameId)
          .execute()
        await trx
          .deleteFrom('game_team_stats')
          .where('game_id', '=', gameId)
          .execute()
        await writePlateAppearances(trx, gameId, [])
        await recounted(trx, gameId)
        await updateState(trx, gameId, gen, {
          status: 'built',
          detail: null,
          builtAt: now,
          hardHitMph
        })
        console.log(
          `stats builder: game ${gameId} gen ${gen} built 0 rows in ${Date.now() - started} ms`
        )
        return { kind: 'done' as const }
      }

      const charges: ChargedPlay[] = []
      const result = expandedGameStatLines(
        plays,
        teams,
        knownUsers,
        play => {
          charges.push(play)
        },
        rules,
        counting
      )
      if (result.kind === 'incomplete') {
        // Still this counting's answer: a later post asks for the game again.
        await recounted(trx, gameId)
        await updateState(trx, gameId, gen, {
          status: 'incomplete',
          detail: result.detail,
          builtAt: now,
          hardHitMph
        })
        console.log(
          `stats builder: game ${gameId} gen ${gen} incomplete: ${result.detail}`
        )
        return { kind: 'done' as const }
      }

      await trx
        .deleteFrom('game_player_stats')
        .where('game_id', '=', gameId)
        .execute()
      await trx
        .deleteFrom('game_team_stats')
        .where('game_id', '=', gameId)
        .execute()
      for (const line of result.lines) {
        await trx
          .insertInto('game_player_stats')
          .values({
            id: makeId('gamePlayerStats'),
            game_id: gameId,
            gumbo_id: line.gumboId,
            team_id: line.teamId,
            pa: line.pa,
            ab: line.ab,
            h: line.h,
            singles: line.singles,
            doubles: line.doubles,
            triples: line.triples,
            hr: line.hr,
            bb: line.bb,
            k: line.k,
            r: line.r,
            rbi: line.rbi,
            hbp: line.hbp,
            ci: line.ci,
            sf: line.sf,
            sh: line.sh,
            sb: line.sb,
            cs: line.cs,
            pitch_bf: line.pitch_bf,
            pitch_outs: line.pitch_outs,
            pitch_h: line.pitch_h,
            pitch_hr: line.pitch_hr,
            pitch_bb: line.pitch_bb,
            pitch_hbp: line.pitch_hbp,
            pitch_k: line.pitch_k,
            pitch_r: line.pitch_r,
            pitch_er: line.pitch_er,
            extra: JSON.stringify(line.extra),
            advanced: JSON.stringify(line.advanced),
            computed_at: now.toISOString()
          })
          .execute()
      }
      // A Team line has no gumbo id: it is the team's own row.
      const teamLines = result.teamLines ?? []
      for (const line of teamLines) {
        await trx
          .insertInto('game_team_stats')
          .values({
            game_id: gameId,
            team_id: line.teamId,
            pitch_r: line.pitch_r,
            pitch_er: line.pitch_er,
            extra: JSON.stringify(line.extra),
            computed_at: now.toISOString()
          })
          .execute()
      }
      await writePlateAppearances(trx, gameId, rowsOf(plays, charges))
      await recounted(trx, gameId)
      await updateState(trx, gameId, gen, {
        status: 'built',
        detail: null,
        builtAt: now,
        hardHitMph
      })
      console.log(
        `stats builder: game ${gameId} gen ${gen} built ${result.lines.length} rows and ${teamLines.length} Team lines in ${Date.now() - started} ms`
      )
      return { kind: 'done' as const }
    })
    return outcome
  } catch (error) {
    if (picked.gameId == null) throw error
    // No connection says nothing about the game: it stays owed, with no attempt
    // counted, and whoever drains asks again.
    if (isConnectionUnavailable(error)) throw error
    console.error(`stats builder: game ${picked.gameId} failed`, error)
    const message = error instanceof Error ? error.message : String(error)
    await markFailed(db, picked.gameId, picked.gen, message, clock)
    return { kind: 'failed' }
  }
}

/**
 * The game is built by this counting: it leaves migration 151's rebuild
 * list, in the same transaction as the build it records.
 */
async function recounted(db: Kysely<Database>, gameId: string): Promise<void> {
  await db
    .deleteFrom('game_stats_recount')
    .where('game_id', '=', gameId)
    .execute()
}

/** A game's plate appearances, in place of the ones it had. */
export async function writePlateAppearances(
  db: Kysely<Database>,
  gameId: string,
  rows: PlateAppearance[]
): Promise<void> {
  await db
    .deleteFrom('plate_appearances')
    .where('game_id', '=', gameId)
    .execute()
  if (rows.length === 0) return
  await db
    .insertInto('plate_appearances')
    .values(
      rows.map(row => ({
        id: makeId('plateAppearance'),
        game_id: gameId,
        is_pa: row.isPa,
        at_bat_index: row.atBatIndex,
        inning: row.inning,
        half_inning: row.halfInning,
        batter_gumbo_id: row.batterGumboId,
        pitcher_gumbo_id: row.pitcherGumboId,
        batting_team_id: row.battingTeamId,
        pitching_team_id: row.pitchingTeamId,
        outs_before: row.outsBefore,
        on_first: row.onFirst,
        on_second: row.onSecond,
        on_third: row.onThird,
        first_pitch: row.firstPitch,
        pitches: row.pitches,
        first_pitch_thrown: row.firstPitchThrown,
        pitches_thrown: row.pitchesThrown,
        ab: row.ab,
        h: row.h,
        singles: row.singles,
        doubles: row.doubles,
        triples: row.triples,
        hr: row.hr,
        bb: row.bb,
        k: row.k,
        hbp: row.hbp,
        ci: row.ci,
        sf: row.sf,
        sh: row.sh,
        rbi: row.rbi,
        outs_made: row.outsMade
      }))
    )
    .execute()
}

/**
 * Records a build as the game's latest, and tells the game's viewers to read
 * its box score again. The notice is part of the build's own transaction, so
 * it is heard once the new figures can be read, and never for a build that
 * rolls back.
 */
async function updateState(
  db: Kysely<Database>,
  gameId: string,
  gen: number,
  next: {
    status: 'built' | 'incomplete'
    detail: string | null
    builtAt: Date
    hardHitMph: number | null
  }
): Promise<void> {
  // One statement, so a poke that commits during the update cannot be
  // overwritten with built. Still advance built_generation for the gen we
  // processed, and leave status pending when more work is owed.
  const stored = await sql`
    update game_stats_state
    set built_generation = ${gen},
        status = case
          when requested_generation = ${gen} then ${next.status}
          else 'pending'
        end,
        detail = case
          when requested_generation = ${gen} then ${next.detail}
          else null
        end,
        built_at = ${next.builtAt},
        counting = ${COUNTING},
        counted_generation = ${gen},
        hard_hit_mph = ${next.hardHitMph}
    where game_id = ${gameId}
      and built_generation < ${gen}
  `.execute(db)
  if (stored.numAffectedRows !== 1n) return
  await notifyGameChange(db, { game: gameId, kind: 'boxScore' })
}

async function markFailed(
  db: Kysely<Database>,
  gameId: string,
  gen: number,
  message: string,
  clock: Clock
): Promise<void> {
  const now = clock()
  const row = await db
    .selectFrom('game_stats_state')
    .select(['attempts', 'requested_generation'])
    .where('game_id', '=', gameId)
    .executeTakeFirst()
  // A concurrent poke raised requested_generation; leave that pending row alone.
  if (row == null || Number(row.requested_generation) !== gen) return
  const attempts = Number(row.attempts ?? 0) + 1
  const delayMinutes = Math.min(2 ** (attempts - 1), 60)
  const retryAt = new Date(now.getTime() + delayMinutes * 60_000)
  await db
    .updateTable('game_stats_state')
    .set({
      status: 'failed',
      detail: message,
      attempts,
      retry_at: retryAt
    })
    .where('game_id', '=', gameId)
    .where('requested_generation', '=', gen)
    .execute()
  console.error(
    `stats builder: game ${gameId} failed (${attempts}): ${message}`
  )
}

/**
 * The earliest future moment a game still owed may build, or null: its
 * `retry_at`, or for a game not yet final the end of the gap after its last
 * build began, whichever is later.
 */
export async function earliestRetryAt(
  db: Kysely<Database>,
  clock: Clock
): Promise<Date | null> {
  const now = clock()
  const gapStart = new Date(now.getTime() - BUILD_GAP_MS)
  // The gap holds only a game built in the last few seconds and not final;
  // its status is looked up for that game alone. A game never built has a
  // null `built_at`, which must read as false here, or the null would make
  // `and` ask every such game's status.
  const inGap = sql<boolean>`(coalesce(game_stats_state.built_at > ${gapStart}, false)
    and ${statusOfGame} <> 'final')`
  const opens = sql<Date | null>`greatest(
    game_stats_state.retry_at,
    case when ${inGap}
      then game_stats_state.built_at + make_interval(secs => ${BUILD_GAP_MS / 1000})
    end
  )`
  const row = await db
    .selectFrom('game_stats_state')
    .select(eb => eb.fn.min(opens).as('next'))
    .whereRef('requested_generation', '>', 'built_generation')
    .where(eb => eb.or([eb('retry_at', '>', now), eb(inGap, '=', true)]))
    .executeTakeFirst()
  if (row?.next == null) return null
  return new Date(row.next)
}

/** How many games are still owed (pending a build or a retry). */
export async function owedCount(db: Kysely<Database>): Promise<number> {
  const row = await db
    .selectFrom('game_stats_state')
    .select(eb => eb.fn.countAll<string>().as('n'))
    .whereRef('requested_generation', '>', 'built_generation')
    .executeTakeFirst()
  return Number(row?.n ?? 0)
}
