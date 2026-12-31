import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asImported,
  finalGame,
  importedThenScoredGame,
  MemoryStore,
  replayContext,
  replaySetup,
  scored
} from '../../test/replayGameFixture'
import type { GumboPlay } from '../gumboPlay'
import type { ScoringAction } from './actions'
import { lineScoreOfPlays } from './linescore'
import { asReopenEffect, carriedScore, reopenEffect } from './reopenEffect'
import { ScoringSession } from './session'

const finalScore = {
  about: { atBatIndex: 0 },
  result: { eventType: 'final_score', awayScore: 2, homeScore: 6 }
}

/** The visitors change pitcher before the game. */
function pitcherChange(): ScoringAction {
  const { players, defense } = replaySetup().sides.away
  return {
    type: 'lineup',
    kind: 'substitute',
    side: 'away',
    player: players[players.length - 1],
    replaces: defense.P!,
    position: 'P'
  }
}

describe('what reopening a finished game does', function () {
  it('undoes End Game on a game TeamStation scored any of', async function () {
    const recorded = await finalGame()
    expect(reopenEffect(recorded)).equals('undo')
    expect(reopenEffect(await importedThenScoredGame())).equals('undo')
    // Nothing but End Game: ended before its first pitch.
    const unpitched = await scored([{ type: 'gameFlow', kind: 'endGame' }])
    expect(reopenEffect(unpitched)).equals('undo')
    const [first] = recorded.plays
    expect(
      reopenEffect({
        plays: recorded.plays.slice(1).map(asImported),
        currentPlay: first
      })
    ).equals('undo')
  })

  it('carries the score of a game with none, and deletes the plays of an import', async function () {
    const imported = (await finalGame()).plays.map(asImported)
    expect(reopenEffect({ plays: [], currentPlay: null })).equals('scoreOnly')
    expect(reopenEffect({ plays: [finalScore], currentPlay: null })).equals(
      'scoreOnly'
    )
    expect(reopenEffect({ plays: imported, currentPlay: null })).equals(
      'deletePlays'
    )
    expect(
      reopenEffect({ plays: [...imported, finalScore], currentPlay: null })
    ).equals('deletePlays')
  })

  it('counts lineups saved before a game as nothing scored', async function () {
    const { currentPlay } = await scored([pitcherChange()])
    expect(currentPlay).not.equals(null)
    const imported = (await finalGame()).plays.map(asImported)
    expect(reopenEffect({ plays: [], currentPlay })).equals('scoreOnly')
    expect(reopenEffect({ plays: imported, currentPlay })).equals('deletePlays')
  })

  it('reads an effect it does not know as none', function () {
    for (const effect of ['undo', 'scoreOnly', 'deletePlays'])
      expect(asReopenEffect(effect)).equals(effect)
    for (const raw of ['rewind', '', null, undefined, 3, {}])
      expect(asReopenEffect(raw)).equals(undefined)
  })
})

/** What each half scored, as `11T:2`, in order. */
const halvesOf = (plays: GumboPlay[]): string[] => {
  let away = 0
  let home = 0
  return plays.map(({ about, result }) => {
    const top = about.halfInning === 'top'
    const runs = top
      ? (result.awayScore ?? 0) - away
      : (result.homeScore ?? 0) - home
    away = result.awayScore ?? 0
    home = result.homeScore ?? 0
    return `${about.inning}${top ? 'T' : 'B'}:${runs}`
  })
}

/** The scoring screen's game, opened on nothing but the carried plays. */
async function openedOn(plays: GumboPlay[]): Promise<ScoringSession> {
  const store = new MemoryStore()
  for (const play of plays) store.plays.set(play.about.atBatIndex, play)
  const session = await ScoringSession.open(store, 'gam_carried', {
    ...replayContext(),
    gamePk: 'gam_carried'
  })
  expect(session.problem).equals(null)
  return session
}

async function opensAt(
  plays: GumboPlay[],
  at: { inning: number; top: boolean; away: number; home: number }
): Promise<void> {
  const session = await openedOn(plays)
  const { linescore } = session.state.liveData
  expect({
    inning: linescore.currentInning,
    top: linescore.isTopInning,
    outs: linescore.outs,
    away: linescore.teams.away.runs,
    home: linescore.teams.home.runs
  }).deep.equals({ outs: 0, ...at })
  // The next pitch goes in: nothing is over.
  expect(session.apply({ type: 'pitch', call: 'C' }).problems).deep.equals([])
  session.close()
}

const innings = (
  away: Array<number | undefined>,
  home: Array<number | undefined>
): unknown => ({
  innings: away.map((runs, index) => ({
    num: index + 1,
    away: runs == null ? {} : { runs },
    home: home[index] == null ? {} : { runs: home[index] }
  }))
})

describe('the score a reopened game carries', function () {
  it('opens in the last half that was played', async function () {
    const away = [1, 0, 2, 0, 0, 1]
    const batted = carriedScore({
      linescore: innings(away, [3, 0, 0, 4, 1, 1]),
      awayScore: 4,
      homeScore: 9
    })
    expect(batted).has.length(12)
    expect(batted.map(play => play.about.halfOuts)).deep.equals([
      ...Array.from({ length: 11 }, () => 3),
      0
    ])
    await opensAt(batted, { inning: 6, top: false, away: 4, home: 9 })
    const line = lineScoreOfPlays(batted)
    expect(line.away.runs).deep.equals(away)
    expect(line.home.runs).deep.equals([3, 0, 0, 4, 1, 1])

    // The home side was ahead and did not bat last.
    const ahead = carriedScore({
      linescore: innings(away, [3, 0, 0, 4, 2, undefined]),
      awayScore: 4,
      homeScore: 9
    })
    expect(ahead).has.length(11)
    await opensAt(ahead, { inning: 6, top: true, away: 4, home: 9 })
    expect(lineScoreOfPlays(ahead).home.runs).deep.equals([3, 0, 0, 4, 2])
  })

  it('carries extra innings', async function () {
    const extra = carriedScore({
      linescore: innings([0, 0, 0, 0, 0, 0, 2], [0, 0, 0, 0, 0, 0, 3]),
      awayScore: 2,
      homeScore: 3
    })
    await opensAt(extra, { inning: 7, top: false, away: 2, home: 3 })
    expect(halvesOf(extra).slice(-2)).deep.equals(['7T:2', '7B:3'])
  })

  it('ends on the game’s own totals, whatever its innings add up to', async function () {
    const uneven = carriedScore({
      linescore: innings([1, 1], [0, 0]),
      awayScore: 5,
      homeScore: 7
    })
    await opensAt(uneven, { inning: 2, top: false, away: 5, home: 7 })
    const unscored = carriedScore({
      linescore: innings([1], [0]),
      awayScore: null,
      homeScore: null
    })
    await opensAt(unscored, { inning: 1, top: false, away: 0, home: 0 })
  })

  it('keeps its runs in the inning that carries them when the scorer moves the game on to the one it stands in', async function () {
    const store = new MemoryStore()
    for (const play of carriedScore({
      linescore: null,
      awayScore: 5,
      homeScore: 3
    }))
      store.plays.set(play.about.atBatIndex, play)
    const session = await ScoringSession.open(store, 'gam_carried', {
      ...replayContext(),
      gamePk: 'gam_carried'
    })
    const apply = (action: ScoringAction): void => {
      expect(session.apply(action).problems).deep.equals([])
    }
    apply({ type: 'gameFlow', kind: 'override', inning: 6, top: true })
    const lines: unknown[] = []
    for (const inning of [7, 8, 9]) {
      while (session.state.liveData.linescore.currentInning < inning)
        apply({ type: 'pitch', call: 'C' })
      await session.flush()
      expect(session.problem).equals(null)
      const { innings } = lineScoreOfPlays(
        [...store.plays.values()].filter(
          play => (play.about.inning ?? 0) < inning
        )
      )
      lines.push(
        innings.map(({ num, away, home }) => [num, away.runs, home.runs])
      )
    }
    session.close()
    const played = [
      [1, 5, 3],
      [6, 0, 0],
      [7, 0, 0],
      [8, 0, 0]
    ]
    expect(lines).deep.equals([2, 3, 4].map(count => played.slice(0, count)))
  })

  it('announces the changes the side at bat makes to its fielders in the first half scored', async function () {
    const swap = (player: number, other: number): ScoringAction[] => [
      {
        type: 'lineup',
        kind: 'position',
        side: 'away',
        position: 'P',
        player
      },
      {
        type: 'lineup',
        kind: 'position',
        side: 'away',
        position: 'SS',
        player: other
      }
    ]
    const strike: ScoringAction = { type: 'pitch', call: 'C' }
    /** Each half's announcements, the visitors swapped before or at bat. */
    const said = async (
      plays: GumboPlay[],
      pregame: boolean
    ): Promise<string[]> => {
      const store = new MemoryStore()
      for (const play of plays) store.plays.set(play.about.atBatIndex, play)
      const session = await ScoringSession.open(store, 'gam_carried', {
        ...replayContext(),
        gamePk: 'gam_carried'
      })
      const { P, SS } = session.state.liveData.boxscore.teams.away.defense
      const apply = (action: ScoringAction): void => {
        expect(session.apply(action).problems).deep.equals([])
      }
      if (!pregame) apply(strike)
      swap(SS!, P!).forEach(apply)
      while (session.state.liveData.linescore.isTopInning) apply(strike)
      apply(strike)
      await session.flush()
      expect(session.problem).equals(null)
      const stored = [...store.plays.values(), store.current]
      session.close()
      return stored.flatMap(play =>
        (
          (play?.playEvents ?? []) as Array<{
            isSubstitution?: boolean
            details: { eventType: string }
          }>
        )
          .filter(event => event.isSubstitution === true)
          .map(
            event =>
              `${String(play?.about.halfInning)}: ${event.details.eventType}`
          )
      )
    }
    const carried = carriedScore({
      linescore: null,
      awayScore: 0,
      homeScore: 0
    })
    const atBat = await said([], false)
    expect(atBat).deep.equals([
      'bottom: pitching_substitution',
      'bottom: defensive_switch'
    ])
    expect(await said(carried, false)).deep.equals(atBat)
    // Before its first pitch they are the lineups it starts with.
    expect(await said([], true)).deep.equals([])
    expect(await said(carried, true)).deep.equals([])
  })

  it('reads the older line score of runs alone', async function () {
    const bottom = carriedScore({
      linescore: { away: { runs: [1, 0, 2] }, home: { runs: [0, 4, 1] } },
      awayScore: 3,
      homeScore: 5
    })
    expect(halvesOf(bottom)).deep.equals([
      '1T:1',
      '1B:0',
      '2T:0',
      '2B:4',
      '3T:2',
      '3B:1'
    ])
    await opensAt(bottom, { inning: 3, top: false, away: 3, home: 5 })
    const top = carriedScore({
      linescore: { away: { runs: [1, 0, 2] }, home: { runs: [0, 4] } },
      awayScore: 3,
      homeScore: 4
    })
    await opensAt(top, { inning: 3, top: true, away: 3, home: 4 })
  })

  it('opens in the top of the 1st with no inning to go by', async function () {
    for (const linescore of [
      null,
      undefined,
      'none',
      { innings: [] },
      { away: { runs: [] }, home: { runs: [] } },
      // A total a side, from before a line score had innings.
      { away: { runs: [2] }, home: { runs: [6] } }
    ]) {
      const plays = carriedScore({ linescore, awayScore: 2, homeScore: 6 })
      expect(plays, JSON.stringify(linescore)).has.length(1)
      await opensAt(plays, { inning: 1, top: true, away: 2, home: 6 })
    }
  })

  it('numbers an inning that does not, and passes over one nobody batted in', function () {
    const plays = carriedScore({
      linescore: {
        innings: [
          { away: { runs: 1 }, home: { runs: 2 } },
          null,
          { num: 3, away: { runs: 0 } }
        ]
      },
      awayScore: 1,
      homeScore: 2
    })
    expect(halvesOf(plays)).deep.equals(['1T:1', '1B:2', '3T:0'])
  })
})
