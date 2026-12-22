import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { AdvancedPitching } from '../../common/advancedStats'
import { isRecordedPitch } from '../../common/pitchStrike'
import {
  alwaysOnSecond,
  fixtureGames,
  playersOf,
  RELIEVER,
  variantsOf
} from '../../test/fixtureGames'
import { type ExpandedGameLine, expandedGameStatLines } from './expandedStats'
import { eventTypeCounts } from './gumboStats'
import { basesBefore, plateAppearances } from './plateAppearances'

/**
 * A pitcher's pitches are one thing however many figures count them. These
 * hold his simple line, his advanced ones and the plate appearances the splits
 * are made of to each other, and all to what the plays record, over every
 * stored game and its plays with their pitches missing, their results not
 * charged, their pitchers changed or cut short.
 */

type Plays = ReturnType<typeof fixtureGames>[number]['plays']

const teams = { homeTeamId: 'home', awayTeamId: 'away' }
const HARD = { fenceDistanceFt: 300, hardHitMph: 50 }

/**
 * The plays to change: the first of each result there is, with a runner in
 * scoring position and without one.
 */
function oneOfEach(plays: Plays): Set<number> {
  const first = new Map<string, number>()
  recordedOf(plays).forEach(({ there }, at) => {
    const kind = `${plays[at].result.eventType} ${String(there)}`
    if (!first.has(kind)) first.set(kind, at)
  })
  return new Set(first.values())
}

/** What a play's own record says of its pitches. */
interface Recorded {
  half: string
  /** Whether its result is one the lines count; one that is not may name nobody. */
  charged: boolean
  /** Who finished it, and whose its batter is when he walked. */
  pitcher: number | null
  owner: number | null
  pitches: number
  /** Whether it has no list of events, or a list without a pitch it needs. */
  noList: boolean
  noPitch: boolean
  /** Whether it began with a runner in scoring position; null, not known. */
  there: boolean | null
}

function recordedOf(plays: Plays): Recorded[] {
  const bases = basesBefore(plays)
  return plays.map((play, at) => {
    const counts = eventTypeCounts(play.result.eventType)
    const { inning, halfInning } = play.about
    const pitches = (play.playEvents ?? []).filter(
      event => event.isPitch === true && isRecordedPitch(event.details ?? {})
    ).length
    const batter = play.runners?.find(
      ({ movement, details }) =>
        (movement as { start?: unknown } | undefined)?.start == null &&
        (details?.runner as { id?: number } | undefined)?.id ===
          play.matchup?.batter?.id
    )
    const pitcher = play.matchup?.pitcher?.id ?? null
    const walk = /^(intent_)?walk$/.test(play.result.eventType)
    const responsible = batter?.details?.responsiblePitcher as
      { id?: number } | null | undefined
    const on = bases[at]
    return {
      half: `${String(inning)}:${String(halfInning)}`,
      charged: counts != null,
      pitcher,
      owner: walk ? (responsible?.id ?? pitcher) : pitcher,
      pitches: inning == null ? 0 : pitches,
      noList: counts != null && play.playEvents == null,
      noPitch:
        counts?.pa === true &&
        play.result.eventType !== 'intent_walk' &&
        pitches === 0,
      there: on == null ? null : on.has('2B') || on.has('3B')
    }
  })
}

/** The most half-innings each pitcher can have in `<13`. */
function shortHalves(recorded: Recorded[]): Map<number | null, number> {
  const halves = new Map<string, Recorded[]>()
  for (const play of recorded)
    halves.set(play.half, [...(halves.get(play.half) ?? []), play])
  const most = new Map<number | null, number>()
  for (const half of halves.values()) {
    const his = half.filter(play => play.charged || play.pitches > 0)
    if (his.length === 0) continue
    const [{ pitcher }] = his
    if (
      his.every(play => play.pitcher === pitcher) &&
      !half.some(play => play.noList || play.noPitch) &&
      half.reduce((sum, play) => sum + play.pitches, 0) <= 13
    )
      most.set(pitcher, (most.get(pitcher) ?? 0) + 1)
  }
  return most
}

type Pitcher = ExpandedGameLine & { pitching: AdvancedPitching }

function pitchersOf(plays: Plays, known: ReadonlySet<number>): Pitcher[] {
  const result = expandedGameStatLines(
    plays,
    teams,
    known,
    undefined,
    undefined,
    HARD
  )
  // A game stopped in a play that is none of a half-inning's has no lines.
  if (result.kind !== 'lines') return []
  return result.lines.map(line => ({
    ...line,
    pitching: line.advanced!.pitching
  }))
}

/** Every way in which this game's figures, its pitchers' `lines`, disagree. */
function problemsOf(
  plays: Plays,
  lines: Pitcher[],
  known: ReadonlySet<number>
): string[] {
  const problems: string[] = []
  const recorded = recordedOf(plays)
  const short = shortHalves(recorded)
  const check = (line: Pitcher, what: string, holds: boolean): void => {
    if (!holds) problems.push(`${line.gumboId}: ${what}`)
  }
  for (const line of lines) {
    const { extra, pitching, gumboId } = line
    const { risp } = pitching
    const his = recorded.filter(play =>
      [play.pitcher, play.owner].includes(gumboId)
    )
    check(
      line,
      `#P there ${risp.pitches} of ${extra.pitches}`,
      risp.pitches == null ||
        extra.pitches == null ||
        risp.pitches <= extra.pitches
    )
    // No list, or no pitch in one that needs it, of a play that began there.
    const hidden = his.some(
      play =>
        play.there !== false &&
        (play.noPitch || (play.noList && play.pitcher === gumboId))
    )
    check(
      line,
      `#P there ${risp.pitches} with some not known`,
      !hidden || (risp.pitches == null && risp.strikes == null)
    )
    check(
      line,
      `<13 ${pitching.shortInnings} of ${short.get(gumboId) ?? 0}`,
      pitching.shortInnings <= (short.get(gumboId) ?? 0)
    )
    check(
      line,
      `P/IP of ${pitching.ipPitches} of ${extra.pitches}`,
      his.some(play => play.noPitch)
        ? pitching.ipPitches === 0 && extra.lbfp == null
        : pitching.ipPitches === (extra.pitches ?? 0)
    )
  }

  // The splits' rows add up to the line, and those with a runner in scoring
  // position to the line there. A play that is not charged has no row.
  const rows = plateAppearances(plays, teams, known)
  const everyPitch = !recorded.some(play => !play.charged && play.pitches > 0)
  for (const line of lines) {
    const { extra, gumboId } = line
    const pitched = rows.filter(row => row.pitcherGumboId === gumboId)
    const batted = rows.filter(row => row.isPa && row.batterGumboId === gumboId)
    const there = (row: (typeof rows)[number]): boolean =>
      row.onSecond === true || row.onThird === true
    const sum = (
      of: typeof rows,
      key: 'pitchesThrown' | 'outsMade' | 'h'
    ): number => of.reduce((total, row) => total + row[key], 0)
    const batting = line.advanced!.batting.risp
    const pitching = line.pitching.risp
    const same: Array<[string, number, number | null]> = [
      ['outs', sum(pitched, 'outsMade'), line.pitch_outs],
      ['BF', pitched.filter(row => row.isPa).length, line.pitch_bf],
      [
        'BF there',
        pitched.filter(row => row.isPa && there(row)).length,
        pitching.bf
      ],
      ['PA there', batted.filter(there).length, batting.pa],
      ['H there', sum(batted.filter(there), 'h'), batting.h]
    ]
    if (everyPitch && extra.pitches != null)
      same.push(['#P', sum(pitched, 'pitchesThrown'), extra.pitches])
    if (everyPitch && pitching.pitches != null)
      same.push([
        '#P there',
        sum(pitched.filter(there), 'pitchesThrown'),
        pitching.pitches
      ])
    for (const [what, split, whole] of same)
      check(
        line,
        `rows' ${what} ${split} not ${String(whole)}`,
        split === whole
      )
  }

  // With a runner always there, the whole line is the line there.
  const always = pitchersOf(alwaysOnSecond(plays), known)
  if (basesBefore(plays)[0] == null) return problems
  for (const line of always) {
    const { extra, pitching, gumboId } = line
    const { risp } = pitching
    const unknown = recorded.some(
      play => play.noPitch && [play.pitcher, play.owner].includes(gumboId)
    )
    const same: Array<[string, unknown, unknown]> = [
      ['#P', risp.pitches, unknown ? null : extra.pitches],
      ['S', risp.strikes, unknown ? null : extra.strikes],
      ['K-L', risp.kl, extra.kl],
      ['BF', risp.bf, line.pitch_bf],
      ['SO', risp.k, line.pitch_k],
      ['pitches of batters faced', risp.bfPitches, pitching.bfPitches],
      ['FPS', risp.fps, pitching.fps],
      ['swings known', risp.swingKnown, pitching.swingKnown],
      ['SM', risp.swingMisses, pitching.swingMisses]
    ]
    for (const [what, there, whole] of same)
      check(
        line,
        `always there, ${what} ${String(there)} not ${String(whole)}`,
        there === whole
      )
  }
  return problems
}

describe('a play’s pitches, over every stored game', function () {
  for (const { name, plays } of fixtureGames())
    it(`are the same to every figure of them: ${name}`, function () {
      const known = playersOf(plays)
      const changed = oneOfEach(plays)
      const wrong = new Map<string, string[]>()
      let [counted, short, relieved] = [0, 0, 0]
      for (const game of [
        { name: 'as stored', plays },
        ...variantsOf(plays, changed)
      ]) {
        const lines = pitchersOf(game.plays, known)
        if (lines.length > 0) counted++
        for (const line of lines) {
          short += line.pitching.shortInnings
          if (line.gumboId === RELIEVER) relieved += line.extra.pitches ?? 0
        }
        const problems = problemsOf(game.plays, lines, known)
        if (problems.length > 0) wrong.set(game.name, problems)
      }
      expect(
        Object.fromEntries([...wrong].slice(0, 12)),
        `${wrong.size}`
      ).deep.equals({})
      // Each game is counted, and has what is compared.
      expect(counted).greaterThan(changed.size * 8)
      if (plays.some(play => (play.playEvents ?? []).length > 0)) {
        expect(relieved).greaterThan(0)
        if (plays.length > 20) expect(short).greaterThan(0)
      }
    })
})
