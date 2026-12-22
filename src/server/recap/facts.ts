import type { GumboPlay } from '../../common/gumboPlay'
import { boardLineOfPlays } from '../../common/scoring/boardLine'
import { pitchersInOrder } from '../stats/boxScoreOrder'
import type { ExpandedGameLine } from '../stats/expandedStats'

export interface Score {
  away: number
  home: number
}

export interface RecapBatter {
  name: string
  /** `2-for-3`. */
  line: string
  runs?: number
  rbi?: number
  doubles?: number
  triples?: number
  homeRuns?: number
  walks?: number
  strikeouts?: number
  hitByPitch?: number
  stolenBases?: number
}

export interface RecapPitcher {
  name: string
  started: boolean
  /** `4 1/3`, never `4.1`, which reads as a decimal. */
  innings: string
  hits: number
  runs: number
  walks: number
  strikeouts: number
  homeRuns?: number
}

export interface RecapBox {
  batting: RecapBatter[]
  pitching: RecapPitcher[]
}

/** What the scoring system knows of a game, so that a model counts nothing. */
export interface RecapFacts {
  /** The winning team's name, or `tie`. */
  winner: string
  walkOff: boolean
  leadChanges: number
  timesTied: number
  largestDeficitFaced: Score
  /** Null for a half that was not played. */
  runsByInning: { away: Array<number | null>; home: Array<number | null> }
  /** The half of the last play: `bottom 6`. */
  lastPlay: string
  /** A side whose lines were not kept is left out. */
  boxScore: { away?: RecapBox; home?: RecapBox }
}

export interface FactsOptions {
  /** Each side's name and its final score. */
  away: { name: string; teamId: string; score: number }
  home: { name: string; teamId: string; score: number }
  /** Every play's line for each player, or null when they are incomplete. */
  lines: readonly ExpandedGameLine[] | null
  /** What a player may be called, or undefined for one with no name to give. */
  nameOf: (gumboId: number) => string | undefined
}

/** The score after each play. One stored without its score keeps the last. */
export function scoresAfter(plays: readonly GumboPlay[]): Score[] {
  let score: Score = { away: 0, home: 0 }
  return plays.map(({ result }) => {
    score = {
      away: result.awayScore ?? score.away,
      home: result.homeScore ?? score.home
    }
    return score
  })
}

/** `bottom 6`, or as much of it as the play says. */
export function halfOf({ about }: GumboPlay): string {
  return [about.halfInning, about.inning].filter(part => part != null).join(' ')
}

/**
 * Whether the game's last play won it for the home side: in the bottom of an
 * inning, scoring, the home side not ahead before it, and the final score
 * after it. A side that takes the lead and bats on did not walk it off.
 */
function isWalkOff(
  plays: readonly GumboPlay[],
  scores: readonly Score[],
  final: Score
): boolean {
  const last = plays.at(-1)
  const after = scores.at(-1)
  const before = scores.at(-2) ?? { away: 0, home: 0 }
  return (
    last != null &&
    after != null &&
    final.home > final.away &&
    last.about.halfInning === 'bottom' &&
    after.home > before.home &&
    before.home <= before.away &&
    after.home === final.home &&
    after.away === final.away
  )
}

function inningsOf(outs: number): string {
  const whole = String(Math.floor(outs / 3))
  const part = outs % 3
  return part === 0 ? whole : `${whole} ${part}/3`
}

/** `value` under `key`, or nothing for zero. */
function some<K extends string>(
  key: K,
  value: number
): Partial<Record<K, number>> {
  const told: Partial<Record<K, number>> = {}
  if (value !== 0) told[key] = value
  return told
}

function boxOf(
  teamId: string,
  lines: readonly ExpandedGameLine[],
  mound: readonly number[],
  nameOf: FactsOptions['nameOf']
): RecapBox | undefined {
  const named = lines.flatMap(line => {
    const name = line.teamId === teamId ? nameOf(line.gumboId) : undefined
    return name == null ? [] : [{ line, name }]
  })
  const firstPa = (line: ExpandedGameLine): number =>
    line.extra.firstPa ?? Number.MAX_SAFE_INTEGER
  const place = (line: ExpandedGameLine): number => {
    const at = mound.indexOf(line.gumboId)
    return at < 0 ? mound.length : at
  }
  const batting = named
    .filter(({ line }) => line.pa > 0 || line.r > 0)
    .sort((a, b) => firstPa(a.line) - firstPa(b.line))
    .map(({ line, name }) => ({
      name,
      line: `${line.h}-for-${line.ab}`,
      ...some('runs', line.r),
      ...some('rbi', line.rbi),
      ...some('doubles', line.doubles),
      ...some('triples', line.triples),
      ...some('homeRuns', line.hr),
      ...some('walks', line.bb),
      ...some('strikeouts', line.k),
      ...some('hitByPitch', line.hbp),
      ...some('stolenBases', line.sb)
    }))
  const pitching = named
    .filter(
      ({ line }) =>
        line.pitch_bf > 0 || line.pitch_outs > 0 || line.extra.appeared
    )
    .sort((a, b) => place(a.line) - place(b.line))
    .map(({ line, name }) => ({
      name,
      started: (line.extra.gs ?? 0) > 0,
      innings: inningsOf(line.pitch_outs),
      hits: line.pitch_h,
      runs: line.pitch_r,
      walks: line.pitch_bb,
      strikeouts: line.pitch_k,
      ...some('homeRuns', line.pitch_hr)
    }))
  return batting.length === 0 && pitching.length === 0
    ? undefined
    : { batting, pitching }
}

/** A game's facts, from its plays in order and its final score. */
export function recapFacts(
  plays: GumboPlay[],
  options: FactsOptions
): RecapFacts {
  const { away, home, lines, nameOf } = options
  const scores = scoresAfter(plays)
  const largestDeficitFaced: Score = { away: 0, home: 0 }
  let leadChanges = 0
  let timesTied = 0
  let leader = 0
  let previous: Score = { away: 0, home: 0 }
  for (const score of scores) {
    if (score.away === previous.away && score.home === previous.home) continue
    previous = score
    const ahead = Math.sign(score.away - score.home)
    if (ahead === 0) timesTied += 1
    else {
      if (leader !== 0 && ahead !== leader) leadChanges += 1
      leader = ahead
    }
    largestDeficitFaced.away = Math.max(
      largestDeficitFaced.away,
      score.home - score.away
    )
    largestDeficitFaced.home = Math.max(
      largestDeficitFaced.home,
      score.away - score.home
    )
  }
  const board = boardLineOfPlays(plays)
  const mound = pitchersInOrder(plays)
  const boxScore: RecapFacts['boxScore'] = {}
  if (lines != null)
    for (const side of ['away', 'home'] as const) {
      const box = boxOf(options[side].teamId, lines, mound, nameOf)
      if (box != null) boxScore[side] = box
    }
  const last = plays.at(-1)
  return {
    winner:
      home.score === away.score
        ? 'tie'
        : home.score > away.score
          ? home.name
          : away.name,
    walkOff: isWalkOff(plays, scores, { away: away.score, home: home.score }),
    leadChanges,
    timesTied,
    largestDeficitFaced,
    runsByInning: { away: board.away.innings, home: board.home.innings },
    lastPlay: last == null ? '' : halfOf(last),
    boxScore
  }
}
