import type { GumboPlay } from '../common/gumboPlay'
import { placeholderTeamName } from '../common/placeholderNames'
import {
  type PlayerNamePrivacy,
  spokenFormat
} from '../common/playerNamePrivacy'
import type { ScoringAction } from '../common/scoring/actions'
import type { Side } from '../common/scoring/state'
import { formatForReader } from '../server/groups/playerNamePrivacy'
import {
  type InputOptions,
  type RecapInput,
  recapInput
} from '../server/recap/input'
import {
  AWAY_PLAYERS,
  HOME_PLAYERS,
  type Player,
  REPLAY_TEAMS,
  scored
} from './replayGameFixture'

/**
 * Whole six-inning games for the recap's tests and its real-model cases,
 * scored through the engine between the replay fixture's two teams.
 */

const away = (last: string): number => idOf(AWAY_PLAYERS, last)
const home = (last: string): number => idOf(HOME_PLAYERS, last)
function idOf(players: Player[], last: string): number {
  return players.find(player => player.last === last)!.gumboId
}

const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const pitches = (calls: string): ScoringAction[] =>
  Array.from(calls, (call): ScoringAction => ({
    type: 'pitch',
    call: call as 'B' | 'C' | 'S' | 'F'
  }))
const endGame: ScoringAction = { type: 'gameFlow', kind: 'endGame' }

const walk = [...pitches('BCBBB'), close]
const strikeout = [...pitches('CFBS'), close]
const strikeouts = (count: number): ScoringAction[] =>
  Array.from({ length: count }, () => strikeout).flat()

function hit(
  eventType: 'single' | 'double' | 'triple',
  fielder: number,
  scorers: number[] = []
): ScoringAction[] {
  return [
    ...pitches('B'),
    {
      type: 'ballInPlay',
      contact: 'swing',
      launchAngle: 14,
      location: { x: 30, z: -80 },
      fielder
    },
    { type: 'result', eventType },
    ...scorers.map((runner): ScoringAction => ({
      type: 'runnerMovement',
      runner,
      to: 'home',
      reason: 'Advance'
    })),
    close
  ]
}

const homeRun: ScoringAction[] = [
  ...pitches('C'),
  {
    type: 'ballInPlay',
    contact: 'swing',
    launchAngle: 31,
    location: { x: -40, z: -128 },
    homeRunKind: 'out-of-park'
  },
  { type: 'result', eventType: 'home_run' },
  close
]

function flyOut(fielder: number): ScoringAction[] {
  return [
    {
      type: 'ballInPlay',
      contact: 'swing',
      launchAngle: 40,
      location: { x: 0, z: -90 },
      fielder
    },
    { type: 'result', eventType: 'field_out', outBy: 'catch' },
    close
  ]
}

function reachedOnError(fielder: number): ScoringAction[] {
  return [
    {
      type: 'ballInPlay',
      contact: 'swing',
      launchAngle: -6,
      location: { x: -10, z: -34 },
      fielder
    },
    { type: 'result', eventType: 'field_error' },
    { type: 'fieldingPlay', fielders: [fielder], error: fielder },
    close
  ]
}

const steal = (runner: number, to: '2B' | '3B' | 'home'): ScoringAction => ({
  type: 'baseRunning',
  kind: 'steal',
  runner,
  to
})

/** Three innings in which nobody reaches, so each order comes round again. */
const quietInnings: ScoringAction[] = Array.from({ length: 3 }, () => [
  ...strikeouts(2),
  ...flyOut(home('Outman')),
  ...strikeouts(2),
  ...flyOut(away('Bader'))
]).flat()

/**
 * The Pines win 5–4 on Smith's double, the game's last play. The lead
 * changes hands three times; Garcia reaches on Betts's error, and Hernandez
 * steals home during Pell's strikeout. Corrected, Soto is held at third on
 * Judge's double and never scores, and the Pines win 4–3.
 */
export async function walkOffGame(corrected = false): Promise<GumboPlay[]> {
  const { plays } = await scored([
    // Top of the 1st.
    ...walk,
    ...hit('double', home('Hernandez'), corrected ? [] : [away('Soto')]),
    ...strikeouts(3),
    // Bottom of the 1st.
    ...strikeout,
    ...hit('single', away('Volpe')),
    ...homeRun,
    ...strikeouts(2),
    // Top of the 2nd.
    ...reachedOnError(home('Betts')),
    ...walk,
    ...strikeouts(2),
    ...hit('single', home('Outman'), [away('Garcia')]),
    ...hit('triple', home('Hernandez'), [away('Trevino'), away('Soto')]),
    ...strikeout,
    // Bottom of the 2nd.
    ...walk,
    ...pitches('B'),
    steal(home('Hernandez'), '2B'),
    ...pitches('C'),
    steal(home('Hernandez'), '3B'),
    ...pitches('F'),
    steal(home('Hernandez'), 'home'),
    ...pitches('S'),
    close,
    ...strikeouts(2),
    ...quietInnings,
    // Top of the 6th.
    ...strikeouts(2),
    ...flyOut(home('Ohtani')),
    // Bottom of the 6th.
    ...walk,
    ...strikeout,
    ...hit('single', away('Judge')),
    ...hit(
      'double',
      away('Bader'),
      corrected ? [home('Betts')] : [home('Betts'), home('Ohtani')]
    ),
    endGame
  ])
  return plays
}

/** A 3–3 tie: three home runs, and Pell's single that evens it. */
export async function tieGame(): Promise<GumboPlay[]> {
  const { plays } = await scored([
    // The 1st.
    ...homeRun,
    ...strikeouts(3),
    ...walk,
    ...homeRun,
    ...strikeouts(3),
    // The 2nd.
    ...hit('single', home('Ohtani')),
    ...homeRun,
    ...strikeouts(3),
    ...walk,
    ...pitches('B'),
    {
      type: 'batteryEvent',
      kind: 'wild_pitch',
      advances: [{ runner: home('Hernandez'), to: '2B' }]
    },
    ...hit('single', away('Soto'), [home('Hernandez')]),
    ...strikeouts(3),
    ...quietInnings,
    // The 6th.
    ...strikeouts(6),
    endGame
  ])
  return plays
}

/** An 8–0 win for the Hawks, with a grand slam in the 1st. */
export async function lopsidedGame(): Promise<GumboPlay[]> {
  const { plays } = await scored([
    ...walk,
    ...walk,
    ...walk,
    ...homeRun,
    ...strikeouts(3),
    ...strikeouts(3),
    ...strikeout,
    ...walk,
    ...homeRun,
    ...homeRun,
    ...strikeouts(2),
    ...strikeouts(3),
    ...homeRun,
    ...strikeouts(3),
    ...hit('single', away('Soto')),
    ...strikeouts(3),
    endGame
  ])
  return plays
}

type Json = Record<string, unknown>

/**
 * These plays with some players only typed: by name, with no id, as a person
 * or an outside scorer writes somebody TeamStation does not know.
 */
export function withTyped(
  plays: readonly GumboPlay[],
  lastNames: readonly string[]
): GumboPlay[] {
  const typed = new Map(
    [...AWAY_PLAYERS, ...HOME_PLAYERS]
      .filter(player => lastNames.includes(player.last))
      .map(({ gumboId, first, last }) => [gumboId, `${first} ${last}`])
  )
  const nameFor = (value: unknown): string | undefined =>
    typeof value === 'number' ? typed.get(value) : undefined
  const walkOver = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) return value.map(each => walkOver(each, key))
    if (value == null || typeof value !== 'object') {
      const name = nameFor(value)
      return key === 'player' && name != null ? { name } : value
    }
    const source = value as Json
    const copy: Json = Object.fromEntries(
      Object.entries(source).map(([name, each]) => [name, walkOver(each, name)])
    )
    const person = nameFor(source.id)
    if (person != null) {
      delete copy.id
      copy.fullName = person
    }
    const credited = nameFor(source.creditUserId)
    if (credited != null) {
      copy.creditUserId = null
      copy.credit = Object.assign({}, copy.credit, { name: credited })
    }
    return copy
  }
  return plays.map(play => walkOver(play) as GumboPlay)
}

/** A play as a person types it in: a title and words of their own. */
export function asManual(play: GumboPlay, words: string): GumboPlay {
  const { playEvents: _events, credits, ...rest } = play
  return {
    ...rest,
    result: { ...play.result, event: words, description: words },
    credits: credits?.map(credit => ({
      ...credit,
      label: words,
      head: words,
      suffix: words
    }))
  }
}

export interface BookOptions {
  /** By last name: the players who are only stand-ins on their team. */
  placeholders?: readonly string[]
  /** By last name: the first and last name a player is stored with instead. */
  stored?: Readonly<Record<string, readonly [string, string]>>
  /** How each team shows its players, before it is taken down for speech. */
  format?: PlayerNamePrivacy
}

/** The spoken book over both rosters, as the server makes it. */
export function recapBook(options: BookOptions = {}): InputOptions['names'] {
  const {
    placeholders = [],
    stored = {},
    format = 'firstLastInitial'
  } = options
  const people = new Map(
    (
      [
        ['away', AWAY_PLAYERS],
        ['home', HOME_PLAYERS]
      ] as Array<[Side, Player[]]>
    ).flatMap(([side, players]) =>
      players.map((player, at) => {
        const [firstName, lastName] = placeholders.includes(player.last)
          ? [
              placeholderTeamName(REPLAY_TEAMS[side].name),
              String.fromCharCode(65 + at)
            ]
          : (stored[player.last] ?? [player.first, player.last])
        return [
          player.gumboId,
          {
            userId: String(player.gumboId),
            displayName: `${firstName} ${lastName}`,
            firstName,
            lastName
          }
        ] as const
      })
    )
  )
  const labels = formatForReader(
    [...people.values()].map(({ userId, ...person }) => ({
      person: { id: userId, ...person },
      format: spokenFormat(format)
    })),
    true
  )
  return {
    nameOf: id => labels.get(String(id)),
    personOf: id => people.get(id)
  }
}

/** What a model would be given for these plays. */
export function recapInputOf(
  plays: GumboPlay[],
  options: BookOptions & { score?: null } = {}
): RecapInput {
  const last = plays.at(-1)!.result
  const score = (side: Side): number | null =>
    options.score === null
      ? null
      : ((side === 'away' ? last.awayScore : last.homeScore) ?? null)
  return recapInput({
    header: {
      date: 'April 18, 2026',
      weekday: 'Saturday',
      venue: 'Riverside Park Field 2',
      home: { name: REPLAY_TEAMS.home.name, score: score('home') },
      away: { name: REPLAY_TEAMS.away.name, score: score('away') }
    },
    teams: {
      homeTeamId: REPLAY_TEAMS.home.id,
      awayTeamId: REPLAY_TEAMS.away.id
    },
    plays: plays.filter(play => play.result.eventType !== 'final_score'),
    names: recapBook(options),
    known: new Set(
      [...AWAY_PLAYERS, ...HOME_PLAYERS].map(player => player.gumboId)
    )
  })
}
