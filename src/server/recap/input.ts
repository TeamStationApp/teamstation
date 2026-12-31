import type { Kysely } from 'kysely'

import { type DescribedCredit, describePlay } from '../../common/describePlay'
import { eventTypeName, normalizeEventType } from '../../common/gumboEventTypes'
import type { GumboPlay } from '../../common/gumboPlay'
import { isRecordedPitch, pitchCall, pitchCode } from '../../common/pitchStrike'
import { placeholderTeamName } from '../../common/placeholderNames'
import { actionSentence } from '../../common/scoring/document'
import { NOBODY, type SaidPlayer } from '../../common/scoring/lineup'
import { SELF_PITCH } from '../../common/scoring/state'
import { movesOf, saidOfEvent } from '../../common/scoring/storedNames'
import type { Database } from '../db/database'
import { readSnapshot } from '../db/readSnapshot'
import { GAME_OVER_TYPE, isRecapPlay } from '../games/scoringActivity'
import { namedScoringGame, scoringIdsIn } from '../scoring/openRow'
import { expandedGameStatLines } from '../stats/expandedStats'
import type { GameScope, NameBook, Person } from '../users/nameBook'
import { runSpoken } from '../users/readerNames'
import {
  type FactsOptions,
  halfOf,
  type RecapFacts,
  recapFacts,
  type Score,
  scoresAfter
} from './facts'
import { recapDate, recapZone } from './zone'

type Json = Record<string, unknown>
type Side = 'away' | 'home'

const object = (value: unknown): Json =>
  value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : {}
const list = (value: unknown): Json[] =>
  Array.isArray(value) ? value.map(object) : []
const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null

/** What a recap says of a game besides its plays. */
export interface RecapHeader {
  date: string
  weekday: string
  /** The game's own venue text, as its page shows it. */
  venue?: string
  home: { name: string; score: number | null }
  away: { name: string; score: number | null }
}

/** One play, as the model is told it. */
export interface RecapPlay {
  play: number
  /** `bottom 6`. */
  inning: string
  event: string
  text: string
  batter?: string
  pitcher?: string
  credits?: string[]
  runners?: RecapRunner[]
  /** Each pitch's call, in order. */
  pitches?: string
  /** What happened while this batter was up. */
  during?: RecapDuring[]
  errors?: string[]
  score: Score
}

export interface RecapRunner {
  who: string
  from?: string
  to: string
  how?: string
}

/** Something between pitches; its sentence only when the play tells of it. */
export interface RecapDuring {
  event: string
  text?: string
}

/** The one document a model is given. */
export interface RecapInput extends RecapHeader {
  facts: RecapFacts
  plays: RecapPlay[]
}

/** A game ready to be written up. */
export interface RecapMaterial {
  input: RecapInput
  /** The scope the names came from, as ids: people the plays name, and teams. */
  scope: GameScope
}

interface GameHeader {
  header: RecapHeader
  teams: { homeTeamId: string; awayTeamId: string }
}

/** The game's header and its teams in one query, or null for no such game. */
async function gameHeader(
  db: Kysely<Database>,
  gameId: string
): Promise<GameHeader | null> {
  const row = await db
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .leftJoin('leagues as home_league', 'home_league.id', 'home.league_id')
    .leftJoin('leagues as away_league', 'away_league.id', 'away.league_id')
    .leftJoin('venue_fields', 'venue_fields.id', 'games.field_id')
    .leftJoin('venues', 'venues.id', 'venue_fields.venue_id')
    .select([
      'games.home_team_id as homeTeamId',
      'games.away_team_id as awayTeamId',
      'games.start_at as startAt',
      'games.venue as venue',
      'games.home_score as homeScore',
      'games.away_score as awayScore',
      'games.latitude as latitude',
      'games.longitude as longitude',
      'games.timezone as gameZone',
      'venues.timezone as venueZone',
      'home.name as homeName',
      'away.name as awayName',
      'home.locality as homeLocality',
      'away.locality as awayLocality',
      'home_league.locality as homeLeagueLocality',
      'away_league.locality as awayLeagueLocality'
    ])
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  if (row == null) return null
  const venue = row.venue?.trim() ?? ''
  return {
    header: {
      ...recapDate(new Date(row.startAt), recapZone(row)),
      ...(venue === '' ? {} : { venue }),
      home: { name: row.homeName, score: row.homeScore },
      away: { name: row.awayName, score: row.awayScore }
    },
    teams: { homeTeamId: row.homeTeamId, awayTeamId: row.awayTeamId }
  }
}

/** What a recap of the game would be headed with now: one query. */
export async function recapHeader(
  db: Kysely<Database>,
  gameId: string
): Promise<RecapHeader | null> {
  return (await gameHeader(db, gameId))?.header ?? null
}

/**
 * Everything a model is given about a game, read in one snapshot in a fixed
 * number of queries, however long the game; null when there is no game, or
 * no play to tell of. Names are the spoken ones, with no reader.
 */
export async function recapMaterial(
  db: Kysely<Database>,
  gameId: string
): Promise<RecapMaterial | null> {
  return await runSpoken(
    async () =>
      await readSnapshot(db, async trx => {
        const game = await gameHeader(trx, gameId)
        if (game == null) return null
        const rows = await trx
          .selectFrom('events')
          .select('gumbo')
          .where('gameId', '=', gameId)
          .orderBy('atBatIndex', 'asc')
          .execute()
        const stored = rows
          .map(row => row.gumbo as GumboPlay)
          .filter(play => play.result.eventType !== GAME_OVER_TYPE)
        if (!stored.some(isRecapPlay)) return null
        const named = await namedScoringGame(
          trx,
          { plays: stored, currentPlay: null },
          { gameId, spoken: true }
        )
        const ids = scoringIdsIn(named.game)
        const known =
          ids.length === 0
            ? []
            : await trx
                .selectFrom('gumbo_ids')
                .select('gumbo_id')
                .where('gumbo_id', 'in', ids)
                .execute()
        return {
          input: recapInput({
            ...game,
            plays: named.game.plays,
            names: named.names,
            known: new Set(known.map(row => Number(row.gumbo_id)))
          }),
          scope: named.scope
        }
      })
  )
}

export interface InputOptions extends GameHeader {
  /** The stored plays in order, without the "Game over" row. */
  plays: GumboPlay[]
  /** The spoken book over the whole game: the only place a name comes from. */
  names: Pick<NameBook, 'nameOf' | 'personOf'>
  /** The players with an account, as the stats builder is given them. */
  known: ReadonlySet<number>
}

/** The document for a game, from what `recapMaterial` read. */
export function recapInput(options: InputOptions): RecapInput {
  const { header, teams, names, known } = options
  // Lines count every stored play, a change of pitcher too, as the box score's.
  const counted = expandedGameStatLines(options.plays, teams, known)
  const plays = options.plays.filter(isRecapPlay)
  const scores = scoresAfter(plays)
  // A game reopened with its score opens with the plays that carry it, one a
  // half-inning. They count in the line score and tell of nothing, and the
  // box score's lines hold only what came after them.
  const opens = plays.findIndex(
    play => play.result.eventType !== 'score_correction'
  )
  const last = scores.at(-1) ?? { away: 0, home: 0 }
  const nameOf = nameGiver(names, [header.home.name, header.away.name])
  const side = (which: Side, teamId: string): FactsOptions['home'] => ({
    name: header[which].name,
    teamId,
    score: header[which].score ?? last[which]
  })
  return {
    ...header,
    facts: recapFacts(plays, {
      away: side('away', teams.awayTeamId),
      home: side('home', teams.homeTeamId),
      lines: opens <= 0 && counted.kind === 'lines' ? counted.lines : null,
      nameOf
    }),
    plays: plays
      .map((play, at) =>
        recapPlayOf(play, scores[at], {
          nameOf,
          teams: { away: header.away.name, home: header.home.name }
        })
      )
      .slice(Math.max(opens, 0))
  }
}

/** A letter or two, as `placeholderSuffix` counts them. */
const PLACEHOLDER_SUFFIX = /^[A-Z]{1,2}$/
/** A team's first 52 of them. Past those, two letters are a surname: `WU`. */
const COMMON_SUFFIX = /^A?[A-Z]$/
/**
 * Capitals throughout, as `placeholderTeamName` writes: `HERONS`, `10U OWLS`.
 * It keeps no accent, hyphen or apostrophe, and at most ten characters.
 */
const PLACEHOLDER_PREFIX =
  /^(?=(?:.*\p{Lu}){3})(?!.*\p{Ll})[\p{L}\p{N} ]{3,10}$/u

/**
 * Whether an account is a stand-in for somebody nobody named: a team's name
 * cut short, then a letter. A team renamed since, or matched to another, no
 * longer has the name its stand-ins were made from, so any name that could be
 * one of those counts. A player stored as `MOOKIE B` reads the same as one,
 * and is told by role: a stand-in must never be told as a person.
 */
function isPlaceholder(person: Person, teamNames: readonly string[]): boolean {
  const words = person.displayName.trim().split(/\s+/)
  const lastName = person.lastName?.trim() ?? words.at(-1) ?? ''
  const firstName = person.firstName?.trim() ?? words.slice(0, -1).join(' ')
  if (!PLACEHOLDER_SUFFIX.test(lastName)) return false
  return (
    (COMMON_SUFFIX.test(lastName) &&
      PLACEHOLDER_PREFIX.test(firstName.normalize('NFD'))) ||
    teamNames.some(
      name =>
        placeholderTeamName(name).toUpperCase() === firstName.toUpperCase()
    )
  )
}

/**
 * A player's spoken name by gumbo id, or undefined for one who has none to
 * give: nobody the book knows, a player withdrawn from the game, or a
 * placeholder.
 */
function nameGiver(
  names: InputOptions['names'],
  teamNames: readonly string[]
): (gumboId: number) => string | undefined {
  return gumboId => {
    const person = names.personOf(gumboId)
    const name = names.nameOf(gumboId)
    return person == null ||
      name == null ||
      name === '' ||
      isPlaceholder(person, teamNames)
      ? undefined
      : name
  }
}

interface PlayNames {
  nameOf: (gumboId: number) => string | undefined
  teams: Record<Side, string>
}

type Role = 'batter' | 'pitcher' | 'catcher' | 'runner' | 'fielder'
const ROLES: ReadonlySet<unknown> = new Set<Role>([
  'batter',
  'pitcher',
  'catcher',
  'runner',
  'fielder'
])
const FIELDING: ReadonlySet<unknown> = new Set([
  'pitcher',
  'catcher',
  'fielder'
])

const POSITIONS: ReadonlySet<unknown> = new Set([
  'P',
  'C',
  '1B',
  '2B',
  '3B',
  'SS',
  'LF',
  'LCF',
  'CF',
  'RCF',
  'RF',
  'SF',
  'DH',
  'EH',
  'PH',
  'PR'
])

const positionOf = (value: unknown): string | null =>
  POSITIONS.has(value) ? (value as string) : null

/**
 * Whether who a play holds as its pitcher is a team that pitched to itself.
 * The stand-in is stored with no id, so its name is all that tells it.
 */
const isStandIn = (id: unknown, name: unknown): boolean =>
  id == null && name === SELF_PITCH.fullName

/** Whether who a play holds is the nobody whose turn an empty spot took. */
const isNobody = (ref: Json): boolean =>
  ref.id == null && ref.fullName === NOBODY.fullName

/** Somebody a play points at: by gumbo id, or by nothing that can be said. */
type Who = (id: unknown, role: Role, position?: string | null) => string

/**
 * How a play's people are given: by the book's name, or by role and team. A
 * name typed on the play is never used, since nothing says which part of it
 * is a surname.
 */
function whoIn(play: GumboPlay, { nameOf, teams }: PlayNames): Who {
  return (id, role, position) => {
    const name = typeof id === 'number' ? nameOf(id) : undefined
    if (name != null) return name
    const team = teamOf(
      play,
      FIELDING.has(role) ? 'fielding' : 'batting',
      teams
    )
    return [
      `a ${role}`,
      ...(role === 'fielder' && position != null ? [`(${position})`] : []),
      ...(team == null ? [] : [`for ${team}`])
    ].join(' ')
  }
}

/** The name of the side at bat or in the field, when the play has a half. */
function teamOf(
  play: GumboPlay,
  which: 'batting' | 'fielding',
  teams: Record<Side, string>
): string | null {
  const half = play.about.halfInning
  if (half !== 'top' && half !== 'bottom') return null
  return teams[(half === 'top') === (which === 'batting') ? 'away' : 'home']
}

function recapPlayOf(
  play: GumboPlay,
  score: Score,
  names: PlayNames
): RecapPlay {
  const who = whoIn(play, names)
  const type = normalizeEventType(play.result.eventType)
  const credits = creditsOf(play, who, names)
  const runners = list(play.runners).map(runner => runnerOf(runner, type, who))
  const events = list(play.playEvents)
  const pitches = events.flatMap(event => {
    const call = event.isPitch === true ? callOf(object(event.details)) : null
    return call == null ? [] : [call]
  })
  const during = events.flatMap(event => duringOf(play, event, who))
  const errors = errorsOf(play, names)
  const matchup = object(play.matchup)
  const batter = matchup.batter == null ? null : object(matchup.batter)
  const pitcher = matchup.pitcher == null ? null : object(matchup.pitcher)
  return {
    play: play.about.atBatIndex,
    inning: halfOf(play),
    event: type,
    text: describePlay({ eventType: type, credits }),
    ...(batter == null || isNobody(batter)
      ? {}
      : { batter: who(batter.id, 'batter') }),
    ...(pitcher == null || isStandIn(pitcher.id, pitcher.fullName)
      ? {}
      : { pitcher: who(pitcher.id, 'pitcher') }),
    ...(credits.length === 0
      ? {}
      : { credits: credits.map(credit => credit.label) }),
    ...(runners.length === 0 ? {} : { runners }),
    ...(pitches.length === 0 ? {} : { pitches: pitches.join(', ') }),
    ...(during.length === 0 ? {} : { during }),
    ...(errors.length === 0 ? {} : { errors }),
    score
  }
}

/** How a batted ball that made an out is called, by Gumbo's trajectory. */
const OUTS_BY_TRAJECTORY: Record<string, string> = {
  ground_ball: 'Ground out',
  line_drive: 'Line out',
  fly_ball: 'Fly out',
  popup: 'Pop out',
  bunt_grounder: 'Bunt ground out',
  bunt_line_drive: 'Bunt line out',
  bunt_popup: 'Bunt pop out'
}

function headOf(play: GumboPlay, eventType: string): string {
  if (eventType === 'run') return 'Run'
  if (eventType === 'field_out')
    for (const event of list(play.playEvents)) {
      const { trajectory } = object(event.hitData)
      const head =
        typeof trajectory === 'string'
          ? OUTS_BY_TRAJECTORY[trajectory]
          : undefined
      if (head != null) return head
    }
  return eventTypeName(eventType)
}

const isErrorType = (eventType: string): boolean => eventType.includes('error')

/**
 * The play's credits in the server's own words: what each was for, who, where
 * they played and who assisted, never the wording stored with it. An error
 * names the team alone.
 */
function creditsOf(
  play: GumboPlay,
  who: Who,
  names: PlayNames
): DescribedCredit[] {
  return list(play.credits).map(credit => {
    const eventType = normalizeEventType(text(credit.eventType) ?? '')
    const head = headOf(play, eventType)
    const person = object(credit.credit)
    if (isErrorType(eventType)) {
      const team = teamOf(play, 'fielding', names.teams)
      return {
        eventType,
        label: team == null ? head : `${head} by ${team}`,
        credit: null
      }
    }
    if (
      (credit.creditUserId == null && text(person.name) == null) ||
      (person.role === 'pitcher' && isStandIn(credit.creditUserId, person.name))
    )
      return { eventType, label: head, credit: null }
    const role: Role = ROLES.has(person.role)
      ? (person.role as Role)
      : 'fielder'
    const position = positionOf(person.position)
    const name = who(credit.creditUserId, role, position)
    const placed = (label: string, at: string | null): string =>
      at == null || label.includes(`(${at})`) ? label : `${label} (${at})`
    const assists = list(credit.assists).map(assist => {
      const at = positionOf(assist.position)
      return placed(who(assist.creditUserId, 'fielder', at), at)
    })
    const word = credit.assistWord === 'to' ? 'to' : 'from'
    return {
      eventType,
      label:
        `${head}: ${placed(name, position)}` +
        (assists.length === 0
          ? ''
          : ` ${word} ${assists.join(word === 'to' ? ' to ' : ', ')}`),
      credit: { name, role, position }
    }
  })
}

/** Why a runner moved, for the reasons the play's own type does not say. */
const HOW_BY_REASON: Record<string, string> = {
  r_adv_throw: 'advanced on the throw',
  r_doubled_off: 'doubled off',
  r_out_stretching: 'out stretching',
  r_rundown: 'out in a rundown',
  r_out_appeal: 'out on appeal',
  r_interference: 'interference'
}

const BASES: Record<string, string> = {
  '1B': '1st',
  '2B': '2nd',
  '3B': '3rd',
  '4B': 'home',
  score: 'home'
}
const baseOf = (value: unknown): string | null =>
  typeof value === 'string' ? (BASES[value] ?? null) : null

function runnerOf(runner: Json, playType: string, who: Who): RecapRunner {
  const movement = object(runner.movement)
  const details = object(runner.details)
  const from = baseOf(movement.start)
  // A batter put out on the way to first made no base: a strikeout, a fly.
  const out = baseOf(movement.outBase)
  const outAt = from == null && out === '1st' ? null : out
  const type = normalizeEventType(text(details.eventType) ?? playType)
  const how =
    type !== playType
      ? eventTypeName(type)
      : HOW_BY_REASON[text(details.movementReason) ?? '']
  return {
    who: who(object(details.runner).id, from == null ? 'batter' : 'runner'),
    ...(from == null ? {} : { from }),
    to:
      movement.isOut === true
        ? outAt == null
          ? 'out'
          : `out at ${outAt}`
        : movement.end === 'score'
          ? 'scored'
          : (baseOf(movement.end) ?? 'left the bases'),
    ...(how == null ? {} : { how })
  }
}

const CALLS: Record<string, string> = {
  C: 'called strike',
  S: 'swinging strike',
  W: 'swinging strike',
  F: 'foul',
  L: 'foul bunt',
  M: 'missed bunt',
  U: 'hit by own batted ball',
  T: 'foul tip',
  O: 'foul tip',
  I: 'intentional ball',
  P: 'pitchout',
  H: 'hit by pitch'
}
const CALL_KINDS = { ball: 'ball', strike: 'strike', inPlay: 'in play' }

function callOf(details: Json): string | null {
  if (!isRecordedPitch(details)) return null
  const known = CALLS[pitchCode(details) ?? '']
  if (known != null) return known
  const kind = pitchCall(details)
  return kind == null ? null : CALL_KINDS[kind]
}

/** What happens between pitches that a recap may need. */
const DURING =
  /^(?:stolen_base|caught_stealing|pickoff|wild_pitch$|passed_ball$|balk$|forced_balk$|error$|other_advance$|defensive_indiff$|runner_placed$)/

/**
 * An event of the at-bat. Its sentence is made from its stored `said`, with
 * each person from the book or by role; one stored without it gives its type
 * alone, and the play's runners say where it moved them.
 */
function duringOf(play: GumboPlay, event: Json, who: Who): RecapDuring[] {
  const type = normalizeEventType(text(object(event.details).eventType) ?? '')
  if (event.isPitch === true || !DURING.test(type)) return []
  const said = saidOfEvent(event)
  if (said?.kind !== 'action') return [{ event: type }]
  const lead =
    said.lead?.role === 'pitcher' &&
    typeof said.lead.player === 'object' &&
    isStandIn(null, said.lead.player.name)
      ? undefined
      : said.lead
  const name = (player: SaidPlayer): string =>
    who(
      typeof player === 'number' ? player : null,
      player === lead?.player ? lead.role : 'runner'
    )
  return [
    {
      event: type,
      text: actionSentence(name, type, lead, movesOf(play, event.index))
    }
  ]
}

const ERRORS: Record<string, string> = {
  f_fielding_error: 'Fielding error',
  f_throwing_error: 'Throwing error',
  f_error: 'Error'
}

/** Each error once, by the team, however many runners it moved. */
function errorsOf(play: GumboPlay, names: PlayNames): string[] {
  const team = teamOf(play, 'fielding', names.teams)
  const seen = new Set<string>()
  return list(play.runners).flatMap(runner =>
    list(runner.credits).flatMap(credit => {
      const said = ERRORS[text(credit.credit) ?? '']
      const key = JSON.stringify([
        said,
        object(credit.player).id ?? null,
        object(credit.position).code ?? credit.position ?? null
      ])
      if (said == null || seen.has(key)) return []
      seen.add(key)
      return [team == null ? said : `${said} by ${team}`]
    })
  )
}
