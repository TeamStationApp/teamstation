import type {
  GameDetail,
  Lineup,
  RosterEntry,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { type TagChoices, tagTargets } from '../../common/eventTags'
import {
  cleanAction,
  FOLD_VERSION,
  GAME_RULES_SINCE,
  KEEPS_AT_BAT_SINCE,
  KEEPS_BASES_SINCE,
  keepsAtBat,
  OVERRIDE_SLOTS_SINCE,
  RUNNER_CHAIN_SINCE,
  type ScoringAction,
  THIRD_OUT_CHOICE_SINCE,
  usesGameRules,
  usesKeptBases,
  usesOverrideSlots,
  usesRunnerChain
} from '../../common/scoring/actions'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/scoring/gameRules'
import { gameRosterEntries } from '../../common/scoring/rosterAvailability'
import {
  sameScoringMutation,
  type ScoringMutation
} from '../../common/scoring/scoringMutation'
import {
  type EventStore,
  sameAction,
  samePlayAction,
  type SaveChange,
  ScoringSession,
  type SessionLog,
  type StoredGame
} from '../../common/scoring/session'
import { appearedIn, reconcileRoster } from '../../common/scoring/startingSetup'
import type { Side } from '../../common/scoring/state'
import { withNames } from '../../common/scoring/storedNames'
import { foldsLikeBaseball } from '../../common/servedGameRules'
import { deviceStorage } from '../platform/deviceStorage'
import {
  type DefaultLineups,
  startingSetup,
  teamsOf
} from './developmentSession'
import { holdWhenOutdated, restoreHeld } from './heldScoring'
import { LocalEventTags } from './localEventTags'
import type { PreferenceStorage } from './scoringPreferenceStore'
import { ServerClock } from './serverClock'

/** Where the scoring screen's game comes from and is kept. */
export interface ScoringSource {
  tagChoices?: (userId: string) => Promise<TagChoices>
  saveTag?: (
    game: ScoringSession,
    targetId: string,
    tag: string | null,
    userId: string
  ) => Promise<{ targetId: string; tag: string | null; revision: string }>
  /** The game outlives the screen: leaving loses only what is not saved yet. */
  persistent?: boolean
  /**
   * Keeps the clock the game's actions are stamped by in step with the
   * server's while the screen is open; the returned function stops it.
   */
  keepTime?: () => () => void
  /**
   * Opens the game. `held`, after a swap of its own: opened on the swapped
   * documents the queue wrote, never read, its saves queued behind the
   * swap. `storedFirst`, for the
   * scoring screen alone: the defaults and the first read of the plays are
   * the phone's stored ones; every other caller reads the server.
   * `offlineFirst`, for Coach Game: those two reads are the phone's stored
   * ones only while no signal is known.
   */
  open: (
    game: GameDetail,
    away: RosterEntry[],
    home: RosterEntry[],
    held?: HeldOpening,
    options?: OpenOptions
  ) => Promise<ScoringSession>
}

/**
 * A game opened from the copy a swap of this screen's own left, read from
 * nothing: the documents the queue wrote swapped (`CachingClient.queueSwap`),
 * whose saves it sends behind the swap.
 */
export interface HeldOpening {
  /** The plays as the swap leaves them, its lineups digest the swap's own. */
  events: StoredGame
  /** Both teams' default lineups, by the new sides. */
  defaults: DefaultLineups
  /**
   * The game it was swapped from opened with a stand-in side and was not
   * filled since: the next reload reads the defaults and fills it, though
   * both rosters may be read by now.
   */
  partial?: boolean
}

/**
 * The context a session opens a game with. Its rules are the game's as the
 * server served them (`rules`, when given, wins), Baseball for a detail
 * that carries none, and its starting lineups field the positions they name.
 */
function context(
  game: GameDetail,
  away: RosterEntry[],
  home: RosterEntry[],
  defaults: DefaultLineups = {},
  fillRoster = true,
  rules: GameRulesForGame = game.rules ?? BASEBALL_GAME_RULES
): Parameters<typeof ScoringSession.open>[2] {
  return {
    gamePk: game.id,
    teams: teamsOf(game),
    setup: startingSetup(game, away, home, defaults, fillRoster, rules.rules),
    fenceDistanceFt: game.fenceDistanceFt,
    rules
  }
}

/**
 * A change as the app posts it: without `rules` when the game it was folded
 * for carried none (a detail from before Game Rules, or a game the phone
 * swapped without knowing its other rules), so the server locks the rules it
 * resolves itself. The app posts only rules the server served.
 */
function servedOnly(change: SaveChange, served: boolean): SaveChange {
  if (served || change.rules === undefined) return change
  const { rules: _, ...rest } = change
  return rest
}

/** How the scoring screen, or Coach Game, opens a game. */
export interface OpenOptions {
  storedFirst?: boolean
  offlineFirst?: boolean
  /**
   * The scoring screen's open (#358): the defaults are what the device
   * stored, or none at once, the server asked behind. (The plays are read
   * stored-first: with none stored, the server is read, the one wait.)
   */
  storedOrNothing?: { gameId: string; waitMs?: number }
  /**
   * The sides whose roster the device did not have: reconciled against the
   * players their records field until the roster is read.
   */
  standInSides?: Side[]
  /** Both teams' default lineups, when the screen has just read them. */
  defaults?: DefaultLineups
  /**
   * Given the defaults a new game's lineups were made from once the roster a
   * side opened without is read. `partial` while such a side's default could
   * not be read: the next reload asks for it again. `rosters`, by team, are
   * those the sides were made from: the screen's own read may have failed.
   */
  onDefaults?: (
    defaults: DefaultLineups,
    partial: boolean,
    rosters: Record<string, RosterEntry[]>
  ) => void
}

/**
 * How long the scoring screen's open waits for a read the device has
 * nothing stored for (the roles, a roster, a default lineup): on a working
 * connection its answer comes first, and a new game starts from it; a
 * stalled server costs no more than this, and a refusal (a team whose
 * default this reader may not see) nothing (#358).
 */
export const DEFAULT_LINEUP_WAIT_MS = 1500

/**
 * Whether a game, as it was read, has begun (`begun`, of a stored one): its
 * record gives the lineups then, whatever the teams' defaults say.
 */
function hasBegun({ plays, currentPlay }: StoredGame): boolean {
  const events: unknown = currentPlay?.playEvents
  return (
    plays.length > 0 ||
    (Array.isArray(events) &&
      events.some(
        (event: { isSubstitution?: unknown } | null) =>
          event?.isSubstitution !== true
      ))
  )
}

/** What the server says of a default this reader has no business with. */
const REFUSED = ['unauthorized', 'forbidden', 'notFound']

/**
 * A team's default lineup, null when it has none or this reader may not see
 * it, and undefined when nobody answered: it may have one.
 */
async function readDefault(
  client: TeamStationClient,
  teamId: string,
  options?: Parameters<TeamStationClient['defaultLineup']>[1]
): Promise<Lineup | null | undefined> {
  try {
    return (await client.defaultLineup(teamId, options)).lineup
  } catch (caught: unknown) {
    return caught instanceof HttpError && REFUSED.includes(caught.code)
      ? null
      : undefined
  }
}

/**
 * Both teams' defaults, asked for at once beside the rosters a side waits
 * for. The function returned gives what has been read, waiting for the rest
 * no longer than the open does (`DEFAULT_LINEUP_WAIT_MS`): a side whose
 * default was not read has none in the answer.
 */
function askDefaults(
  client: TeamStationClient,
  game: GameDetail
): () => Promise<DefaultLineups> {
  const read: DefaultLineups = {}
  const ask = async (side: Side, teamId: string): Promise<void> => {
    const lineup = await readDefault(client, teamId)
    if (lineup !== undefined) read[side] = lineup
  }
  const both = Promise.all([
    ask('away', game.awayTeamId),
    ask('home', game.homeTeamId)
  ])
  return async () => {
    let stop = (): void => undefined
    await Promise.race([
      both,
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, DEFAULT_LINEUP_WAIT_MS)
        stop = () => {
          clearTimeout(timer)
        }
      })
    ])
    stop()
    return { ...read }
  }
}

/**
 * Both teams' default lineups. A default that fails to load is none, so the
 * side starts from its roster. `storedFirst`, for the scoring screen as it
 * opens: the phone's stored defaults, read from the server behind them.
 */
export async function defaultsOf(
  client: TeamStationClient,
  game: GameDetail,
  storedFirst = false,
  offlineFirst = false,
  /**
   * The scoring screen's open: what is stored or, with nothing stored, the
   * server's answer if it comes within a moment, else none.
   */
  storedOrNothing?: { gameId: string; waitMs?: number }
): Promise<DefaultLineups> {
  const load = async (teamId: string): Promise<Lineup | null> =>
    (await readDefault(client, teamId, {
      storedFirst,
      offlineFirst,
      ...(storedOrNothing == null
        ? {}
        : {
            storedOrNothing: {
              waitMs: DEFAULT_LINEUP_WAIT_MS,
              ...storedOrNothing
            }
          })
    })) ?? null
  const [away, home] = await Promise.all([
    load(game.awayTeamId),
    load(game.homeTeamId)
  ])
  return { away, home }
}

/** What the queue reads of a game to judge a save an older build queued. */
export interface OlderSaveReads {
  /** Its plays as the phone holds them, with its queued saves on top. */
  held: () => Promise<StoredGame | undefined>
  /** Its plays as the server holds them now. */
  server: () => Promise<StoredGame>
  /** The game as the phone holds it, with the rules the server served. */
  game?: () => Promise<GameDetail | undefined>
}

/**
 * Whether a stored play may file rows a fold before 7 leaves out: its log
 * holds a fielder's choice result, a runner other than the batter is out for
 * the third out, and the batter is not out on the play. Every play whose
 * batter's row the current fold adds is among these; a choice that puts the
 * batter out files the same rows in both and is skipped. It is a superset:
 * a choice whose answered relay filed the batter before the third out files
 * alike in both and is still held, which costs a rebuild and loses nothing.
 */
function endsHalfOnChoice(play: unknown): boolean {
  const stored = play as {
    teamStation?: { actions?: unknown }
    runners?: unknown
    matchup?: { batter?: { id?: unknown } }
  } | null
  const actions = stored?.teamStation?.actions
  if (
    !Array.isArray(actions) ||
    !actions.some(
      action =>
        (action as { type?: unknown } | null)?.type === 'result' &&
        (action as { eventType?: unknown }).eventType === 'fielders_choice'
    )
  )
    return false
  if (!Array.isArray(stored?.runners)) return false
  const batter = stored.matchup?.batter?.id
  const outs = stored.runners.map(runner => {
    const row = runner as {
      movement?: { isOut?: unknown; outNumber?: unknown }
      details?: { runner?: { id?: unknown } }
    } | null
    return row?.movement?.isOut === true
      ? {
          outNumber: row.movement.outNumber,
          batter: row.details?.runner?.id === batter
        }
      : undefined
  })
  return (
    !outs.some(out => out?.batter === true) &&
    outs.some(out => out?.outNumber === 3 && !out.batter)
  )
}

/**
 * Whether a stored game uses semantics that the queued save could not read.
 * A build below fold 9 is held where the game holds an action only fold 9
 * reads (an own-ball `U` pitch, a hit batter's `inZone`, an illegal pitch, a
 * rule reason). A game whose rules fold otherwise than Baseball's is held as a
 * whole (`olderSaveFoldsAlike`), since such a build folds every game as
 * Baseball.
 */
function foldsDiffer(stored: StoredGame, version: number): boolean {
  return [...stored.plays, stored.currentPlay].some(play => {
    if (version < THIRD_OUT_CHOICE_SINCE && endsHalfOnChoice(play)) return true
    const record = (
      play as {
        teamStation?: { actions?: unknown; requiredFeatures?: unknown }
      } | null
    )?.teamStation
    if (
      version < RUNNER_CHAIN_SINCE &&
      usesRunnerChain(record?.actions, record?.requiredFeatures)
    )
      return true
    return (
      Array.isArray(record?.actions) &&
      record.actions.some(action => {
        if (version < KEEPS_AT_BAT_SINCE && keepsAtBat(action)) return true
        if (version < KEEPS_BASES_SINCE && usesKeptBases(action)) return true
        if (version < GAME_RULES_SINCE && usesGameRules(action)) return true
        return version < OVERRIDE_SLOTS_SINCE && usesOverrideSlots(action)
      })
    )
  })
}

/**
 * Whether a save of plays a build of fold `foldVersion` queued may go as it was
 * queued: whether that build folded the game as this one does. A build below
 * 4 reads an end of the half that kept its at-bat as one that dropped it, so
 * in a game that holds one it puts every later play an index low, and what
 * it wrote over cannot be told from what it added. Its save is held then;
 * a build below 5 also cannot read explicit pitcher resets, batting slots
 * or their pinch-hit replacements, nor corrections with an empty mound.
 * Missing-pitcher actions are held conservatively without replaying the log.
 * A build below 7 files no batter's row on a fielder's choice whose putout
 * made the third out, so a save it queued in a game that ends a half on one
 * is held too. A build below 8 clears the bases on an override that keeps the
 * runners (`keepBases`), so a save it queued in a game that holds one is held.
 * A build below 9 folds every game as Baseball, so its save is held in a game
 * whose rules, as the phone holds them, fold otherwise.
 * In other games the folds agree. A failed
 * read of the server throws.
 */
export async function olderSaveFoldsAlike(
  foldVersion: number | null,
  reads: OlderSaveReads
): Promise<boolean> {
  const version = foldVersion ?? 0
  if (version >= FOLD_VERSION) return true
  if (version < GAME_RULES_SINCE) {
    const rules = (await reads.game?.())?.rules
    if (rules != null && !foldsLikeBaseball(rules)) return false
  }
  const held = await reads.held()
  if (held != null && foldsDiffer(held, version)) return false
  return !foldsDiffer(await reads.server(), version)
}

/** What a rebuild reads of a game: from the phone's copy, but its plays. */
export interface GameReads {
  game: () => Promise<GameDetail | undefined>
  roster: (teamId: string) => Promise<RosterEntry[] | undefined>
  /**
   * Both teams' default lineups, as the scoring screen reads them: a game
   * whose plays are all still on the phone starts from them.
   */
  defaults: (game: GameDetail) => Promise<DefaultLineups>
  /** Its plays as the server holds them now. */
  server: () => Promise<StoredGame>
}

/** The server's game a save was scored on, as the save names it. */
export interface ScoredOn {
  mutation: ScoringMutation
  /** The digest of its lineups. */
  lineups?: string
}

/** How many actions of the game's log its plays hold. */
function actionsIn(stored: StoredGame): number {
  return [...stored.plays, stored.currentPlay].reduce<number>((count, play) => {
    const actions = (play as { teamStation?: { actions?: unknown } } | null)
      ?.teamStation?.actions
    return count + (Array.isArray(actions) ? actions.length : 0)
  }, 0)
}

/**
 * The game as this build folds it (`ScoringSession.wholeChange`) once `log`,
 * the whole session log a build kept beside a save it queued, is played on
 * the server's plays: what is sent in place of that save, whose plays an
 * older build folded and may name at other indexes. The server's log has to
 * be where `log` began, action for action; only what follows is played. One
 * that goes on past there is cut back to it, as the scorer's Undo did, only
 * where the server's game is still the one the log's saves were scored on
 * (`scoredOn`), and through a lineup change only where its lineups are too:
 * another scorer's is saved under the same identity.
 * It folds with `rules` when given (the rules a game locked, which refused
 * the save), else the phone's copy of the game's, else Baseball, and the
 * change carries the rules it folded with, but none when neither gave any.
 *
 * Null when the game or a roster is not there to read, when an action of the
 * log no longer reads, when the server's log no longer plays, is not where
 * `log` began (somebody else saved since), or refuses an action of the rest.
 * A failed read of the server throws.
 */
export async function rebuildGameEvents(
  gameId: string,
  log: SessionLog,
  reads: GameReads,
  rules?: GameRulesForGame,
  scoredOn?: ScoredOn
): Promise<SaveChange | null> {
  const actions: ScoringAction[] = []
  for (const raw of log.actions) {
    const cleaned = cleanAction(raw)
    if ('problem' in cleaned) return null
    actions.push(cleaned.action)
  }
  const game = await reads.game()
  if (game == null) return null
  const [away, home] = await Promise.all([
    reads.roster(game.awayTeamId),
    reads.roster(game.homeTeamId)
  ])
  if (away == null || home == null) return null
  const served = await reads.server()
  // Under rules it is given, the log plays at the times it was scored at, as
  // the scorer's own session played it, so two rebuilds of one log come out
  // the same (`recoverRules` compares two). It opens where the server's plays
  // end. Without them it plays now.
  let at: Date | undefined
  const playAt = (time: unknown): void => {
    if (rules == null || typeof time !== 'string') return
    const next = new Date(time)
    // Play times run forward, whatever the log says.
    if (at == null || next > at) at = next
  }
  playAt(log.times[actionsIn(served)])
  // Opened as the scoring screen opens it (`ServerScoringSource.open`): a
  // game with records is rebuilt from them, and one with none starts where
  // the scorer's own session did, from the teams' defaults.
  const server = await ScoringSession.open(
    {
      load: async () => served,
      save: async () => {
        throw new Error('A rebuild saves nothing: the queue sends it')
      }
    },
    gameId,
    context(
      game,
      away,
      home,
      await reads.defaults(game),
      false,
      rules ?? game.rules ?? BASEBALL_GAME_RULES
    ),
    {
      now: () => at ?? new Date(),
      requireCurrentSetup: true,
      reconcileSetup: (setup, state) =>
        reconcileRoster(
          setup,
          teamsOf(game),
          { away, home },
          game.guestPlayers,
          game.unrostered,
          appearedIn(state)
        )
    }
  )
  if (server.readOnly) return null
  const base = server.actions
  // Under rules it is given, a change that landed by itself before the save
  // that was refused is the log's own, though the server's read of it names
  // its players and the log does not.
  const same = rules == null ? sameAction : samePlayAction
  let shared = 0
  while (
    shared < base.length &&
    shared < actions.length &&
    same(base[shared], actions[shared])
  )
    shared++
  if (shared < base.length) {
    if (
      scoredOn == null ||
      !sameScoringMutation(scoredOn.mutation, served.scoringMutation) ||
      ((scoredOn.lineups == null ||
        scoredOn.lineups !== served.lineupsDigest) &&
        base.slice(shared).some(action => action.type === 'lineup')) ||
      server.sync(base.slice(0, shared)).length > 0
    )
      return null
    at = undefined
    playAt(log.times[shared])
  }
  for (let i = shared; i < actions.length; i++) {
    const time = log.times[i]
    playAt(time)
    const applied = server.apply(
      actions[i],
      typeof time === 'string' ? { time } : {}
    )
    if (applied.problems.length > 0) return null
  }
  return servedOnly(server.wholeChange(), (rules ?? game.rules) != null)
}

/** Scores into the server's copy of the game as it is played. */
export class ServerScoringSource implements ScoringSource {
  readonly persistent = true
  constructor(
    private readonly client: TeamStationClient,
    /** The server's clock, which every action is stamped on. */
    readonly clock = new ServerClock(
      async () => await client.serverTime(),
      deviceStorage
    ),
    /** Where plays a refused save could not send wait for a newer build. */
    private readonly storage: PreferenceStorage = deviceStorage
  ) {}

  /**
   * Who is signed in, whose plays a refused save keeps on the device: set by
   * the app. With nobody, none are kept or played again.
   */
  account: string | undefined

  keepTime(): () => void {
    return this.clock.keepTime()
  }

  /** The phone's stored choices at once, read from the server behind them. */
  async tagChoices(): Promise<TagChoices> {
    return await this.client.tagChoices({ storedFirst: true })
  }

  async saveTag(
    game: ScoringSession,
    targetId: string,
    tag: string | null
  ): Promise<{ targetId: string; tag: string | null; revision: string }> {
    return await this.client.saveEventTag(game.gameId, targetId, tag)
  }

  async open(
    game: GameDetail,
    away: RosterEntry[],
    home: RosterEntry[],
    opening?: HeldOpening,
    options?: OpenOptions
  ): Promise<ScoringSession> {
    const client = this.client
    const storedFirst = options?.storedFirst === true
    const offlineFirst = options?.offlineFirst === true
    const alone = options?.storedOrNothing
    const standIn = new Set(options?.standInSides ?? [])
    let currentGame = game
    let rosters = { away, home }
    // The teams they are of.
    let rostersOf = { away: game.awayTeamId, home: game.homeTeamId }
    let first = true
    // The defaults shape only a new game: one with records is rebuilt from
    // them, whatever the defaults say now. As the scoring screen opens,
    // every read it waits on is the phone's stored one, when it has one.
    let defaults =
      opening?.defaults ??
      options?.defaults ??
      (await defaultsOf(client, game, storedFirst, offlineFirst, alone))
    // The context for the game's teams as last read, rebuilt only when they
    // change, or once the roster a side opened without is read: every read
    // gives the one its teams call for, whether or not the session keeps
    // that read.
    let held = {
      home: game.homeTeamId,
      away: game.awayTeamId,
      // The sides that stood in and still want their default lineup. Kept
      // beside it, not in one read: a read that fails after the rosters, or
      // without a side's default, leaves it for the next.
      wanting: (opening?.partial === true
        ? ['away', 'home']
        : [...standIn]) as Side[],
      /**
       * Whether every side has been made from its roster: those that stood in
       * since, or all of them, as a swap of the screen's own hands them on.
       */
      filled: opening?.partial === true && standIn.size === 0,
      context: context(game, away, home, defaults, false)
    }
    /** The session, once there is one: the open may read the game twice. */
    const made: { session?: ScoringSession } = {}
    const store: EventStore = {
      load: async gameId => {
        let lateDefaults: (() => Promise<DefaultLineups>) | undefined
        const readTeams = async (game: GameDetail): Promise<void> => {
          currentGame = game
          if (held.wanting.length > 0) lateDefaults = askDefaults(client, game)
          // An answer given with no connection moves the rules, and no pitch
          // is taken until they are read in. Whoever manages a roster may
          // have only its full-name copy on the phone, which this read does
          // not find: a side keeps the roster it has, or goes on standing in.
          const rulesMoved =
            JSON.stringify(game.rules ?? BASEBALL_GAME_RULES) !==
            JSON.stringify(held.context.rules)
          const fresh: Side[] = []
          const read = async (
            side: Side,
            teamId: string
          ): Promise<RosterEntry[]> => {
            try {
              const roster = await client.roster(teamId)
              fresh.push(side)
              return roster
            } catch (error: unknown) {
              if (
                rulesMoved &&
                teamId === rostersOf[side] &&
                error instanceof HttpError &&
                error.code === 'offline'
              )
                return rosters[side]
              throw error
            }
          }
          const [away, home] = await Promise.all([
            read('away', game.awayTeamId),
            read('home', game.homeTeamId)
          ])
          rosters = { away, home }
          rostersOf = { away: game.awayTeamId, home: game.homeTeamId }
          // A side whose roster is read stands in no longer.
          for (const side of fresh) standIn.delete(side)
        }
        const later = !first
        if (later) await readTeams(await client.game(gameId))
        first = false
        // The first read, as the scoring screen opens, is the phone's stored
        // plays; a reload after a notice, and every other open, reads the
        // server.
        let stored =
          opening != null && !later
            ? opening.events
            : await client.gameEvents(gameId, {
                storedFirst: storedFirst && !later,
                offlineFirst: offlineFirst && !later
              })
        // On a reload or a rebase, the game read again after its plays: a
        // swap between the two reads would pair the swapped record with the
        // old teams. Read both again until they agree. (The screen checks
        // the first read itself, as it starts listening.)
        for (let tries = later ? 0 : 3; tries < 3; tries++) {
          const after = await client.game(gameId)
          if (
            after.homeTeamId === currentGame.homeTeamId &&
            after.awayTeamId === currentGame.awayTeamId
          )
            break
          await readTeams(after)
          stored = await client.gameEvents(gameId)
        }
        // Home and away were swapped: the record now names the new sides.
        const swapped =
          currentGame.homeTeamId !== held.home ||
          currentGame.awayTeamId !== held.away
        // Or the roster a side opened without is read: a new game's lineup
        // starts from it now.
        // Filled without its default, it takes that up on a later read, but
        // never under what the scorer has done since and not yet saved. A
        // game that has begun wants no default, and waits for none.
        const begun = hasBegun(stored)
        const mayFill = (): boolean =>
          !held.filled ||
          stored.plays.length > 0 ||
          stored.currentPlay != null ||
          made.session == null ||
          made.session.actions.length === 0
        const read =
          !swapped &&
          later &&
          lateDefaults != null &&
          standIn.size === 0 &&
          mayFill()
            ? begun
              ? {}
              : await lateDefaults()
            : undefined
        // Or the game's rules are not the ones the session holds (a first
        // pitch locked others, or another scorer answered first): it folds
        // with the rules read. While plays of the game wait on this device,
        // those are the rules they were scored under, whatever the game's
        // are: played again under others they could come out otherwise.
        const rules =
          (await client.scoredRules(gameId)) ??
          currentGame.rules ??
          BASEBALL_GAME_RULES
        const rulesMoved =
          JSON.stringify(rules) !== JSON.stringify(held.context.rules)
        // Asked again after the waits: the scorer may have acted during them.
        const fills = read != null && mayFill()
        if (swapped || fills || rulesMoved) {
          // New rules alone leave each side its default, or its wait for one.
          let { wanting, filled } = held
          if (swapped || fills) {
            wanting = []
            filled = true
          }
          if (swapped) defaults = await defaultsOf(client, currentGame)
          else if (fills) {
            // The same teams: a default nobody answered for this time is
            // still the one last read. One the coach has cleared is none.
            defaults = {
              away: read.away === undefined ? defaults.away : read.away,
              home: read.home === undefined ? defaults.home : read.home
            }
            if (!begun)
              wanting = held.wanting.filter(
                side => read[side] === undefined && defaults[side] == null
              )
          }
          held = {
            home: currentGame.homeTeamId,
            away: currentGame.awayTeamId,
            wanting,
            filled,
            context: context(
              currentGame,
              rosters.away,
              rosters.home,
              defaults,
              false,
              rules
            )
          }
          if (fills)
            options?.onDefaults?.(defaults, wanting.length > 0, {
              [currentGame.awayTeamId]: rosters.away,
              [currentGame.homeTeamId]: rosters.home
            })
        }
        return { ...stored, context: held.context }
      },
      contextUnder: rules => {
        held = {
          ...held,
          context: context(
            currentGame,
            rosters.away,
            rosters.home,
            defaults,
            false,
            rules
          )
        }
        return held.context
      },
      save: async (gameId, change, handoff) =>
        await client.saveGameEvents(
          gameId,
          servedOnly(change, currentGame.rules != null),
          handoff
        )
    }
    const session = await ScoringSession.open(store, game.id, held.context, {
      requireCurrentSetup: true,
      now: () => this.clock.now(),
      reconcileSetup: (setup, state, passedOver) =>
        reconcileRoster(
          setup,
          teamsOf(currentGame),
          // A side whose roster the phone did not have keeps the players
          // its records field: an empty roster would take them out of the
          // lineup and off the field. An Undo cuts a stored roster from those
          // records, and what it said of the side still holds.
          standIn.size === 0
            ? rosters
            : {
                away: standIn.has('away')
                  ? gameRosterEntries(state, 'away', false, passedOver)
                  : rosters.away,
                home: standIn.has('home')
                  ? gameRosterEntries(state, 'home', false, passedOver)
                  : rosters.home
              },
          currentGame.guestPlayers,
          currentGame.unrostered,
          appearedIn(state)
        )
    })
    made.session = session
    // What a build too old to save left of this game on the device, for the
    // person signed in, goes on now, and what this one cannot save stays
    // there for the next.
    const account = this.account
    if (account != null) {
      await restoreHeld(session, this.storage, account)
      holdWhenOutdated(session, this.storage, account)
    }
    return session
  }
}

/**
 * Scores into memory and nowhere else: the field preview, and the tests. A
 * game opened again from the same source picks up where it was left.
 */
/**
 * A store that keeps games in memory: the field preview, and the tests. It
 * keeps what a session saves as it is sent, in the stored form, and beside
 * each game the names the saves carried (`names`); a read answers the game
 * named from them (`withNames`), as the server names it from the accounts.
 */
export function memoryStore(
  games = new Map<string, StoredGame>(),
  names = new Map<string, Map<number, string>>(),
  /**
   * Whether a save answers the whole game, every play named: work that grows
   * with the game, for a caller that reads none of it.
   */
  answers = true
): EventStore & {
  games: Map<string, StoredGame>
  names: Map<string, Map<number, string>>
} {
  const named = (gameId: string, stored: StoredGame): StoredGame => {
    const book = names.get(gameId) ?? new Map<number, string>()
    return {
      ...stored,
      plays: stored.plays.map(play => withNames(play, book)),
      currentPlay:
        stored.currentPlay == null
          ? stored.currentPlay
          : withNames(stored.currentPlay, book)
    }
  }
  return {
    games,
    names,
    load: async gameId =>
      named(gameId, games.get(gameId) ?? { plays: [], currentPlay: null }),
    save: async (gameId, change: SaveChange) => {
      const stored = games.get(gameId) ?? { plays: [], currentPlay: null }
      const book = names.get(gameId) ?? new Map<number, string>()
      for (const [id, name] of Object.entries(change.names ?? {}))
        book.set(Number(id), name)
      names.set(gameId, book)
      const plays = new Map(
        stored.plays.map(play => [play.about.atBatIndex, play])
      )
      for (const index of change.remove) plays.delete(index)
      for (const play of change.plays) plays.set(play.about.atBatIndex, play)
      const next = {
        plays: [...plays.values()].sort(
          (a, b) => a.about.atBatIndex - b.about.atBatIndex
        ),
        currentPlay:
          change.currentPlay === undefined
            ? stored.currentPlay
            : change.currentPlay
      }
      games.set(gameId, next)
      return answers ? named(gameId, next) : {}
    }
  }
}

/**
 * Scores into memory and nowhere else: the field preview, and the tests. A
 * game opened again from the same source picks up where it was left.
 */
export class DevelopmentScoringSource implements ScoringSource {
  readonly persistent = false
  readonly store = memoryStore()
  readonly tags = new LocalEventTags()

  async tagChoices(userId: string): Promise<TagChoices> {
    for (const [gameId, stored] of this.store.games) {
      this.tags.retain(
        gameId,
        [
          ...stored.plays.filter(
            play =>
              play.about.atBatIndex !== stored.currentPlay?.about.atBatIndex
          ),
          ...(stored.currentPlay == null ? [] : [stored.currentPlay])
        ]
          .flatMap(tagTargets)
          .map(target => target.id)
      )
    }
    return this.tags.choices(userId)
  }

  async saveTag(
    game: ScoringSession,
    targetId: string,
    tag: string | null,
    userId: string
  ): Promise<{ targetId: string; tag: string | null; revision: string }> {
    const label = this.tags.save(userId, game.gameId, targetId, tag)
    const stored = this.store.games.get(game.gameId)
    if (stored != null)
      this.store.games.set(game.gameId, {
        plays: stored.plays.map(play => this.tags.decorate(game.gameId, play)),
        currentPlay:
          stored.currentPlay == null
            ? null
            : this.tags.decorate(game.gameId, stored.currentPlay)
      })
    return { targetId, tag: label, revision: this.tags.revision }
  }

  async open(
    game: GameDetail,
    away: RosterEntry[],
    home: RosterEntry[]
  ): Promise<ScoringSession> {
    return await ScoringSession.open(
      this.store,
      game.id,
      context(game, away, home),
      { requireCurrentSetup: true }
    )
  }
}
