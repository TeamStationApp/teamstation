import { expect } from 'chai'
import { describe, it } from 'mocha'

import { applyAction } from '../../../src/common/scoring/apply'
import { setupOf } from '../../../src/common/scoring/state'
import { game } from '../../../src/test/scoringGames'
import {
  devicePitches,
  END_GAME_SEC,
  GAME,
  IN_PLAY_WINDOW_SEC,
  LATE_TAP_DELAY_SEC,
  plannedGame,
  type PlannedStep,
  RADAR_DELAY_SEC,
  rolesOf,
  TAP_DELAY_SEC,
  WARM_UPS,
  windowsHolding
} from './pitchSchedule'

const T0 = Date.parse('2026-12-22T18:00:00.000Z')
const sec = (ms: number): number => (ms - T0) / 1000

function planned(): ReturnType<typeof plannedGame> {
  return plannedGame(T0, rolesOf(setupOf(game())))
}

describe('the pitch schedule', function () {
  it('plans 24 pitches over four half-innings between T0 + 150 s and T0 + 520 s', function () {
    const { pitches, taps } = planned()
    expect(pitches).length(24)
    expect(pitches.map(one => one.n)).deep.equals(
      Array.from({ length: 24 }, (_, i) => i + 1)
    )
    expect([...new Set(pitches.map(one => one.half))]).deep.equals([0, 1, 2, 3])
    expect(sec(pitches[0].momentMs)).equals(150)
    for (const tap of taps) {
      expect(sec(tap.atMs)).within(150, 520)
    }
    expect(taps.map(tap => tap.atMs)).deep.equals(
      [...taps.map(tap => tap.atMs)].sort((a, b) => a - b)
    )
    expect(sec(taps.at(-1)!.atMs)).equals(END_GAME_SEC)
    expect(taps.at(-1)!.actions).deep.equals([
      { type: 'gameFlow', kind: 'endGame' }
    ])
  })

  it('ends plays 4 and 9 in strikeouts, steals second on a pitch in play 6, and picks off a runner after a foul to end the half in play 11', function () {
    const { pitches, taps, strikeouts } = planned()
    expect(strikeouts).deep.equals([4, 9])
    const steal = pitches.find(one => one.steal)!
    expect(steal.play).equals(6)
    expect(steal.secondAfter).equals(true)
    const stealTap = taps.find(tap => tap.pitch === steal)!
    expect(stealTap.actions.map(action => action.type)).deep.equals([
      'baseRunning',
      'pitch'
    ])
    const pickoff = taps.find(tap => tap.what === 'pickoff at first')!
    expect(pickoff.play).equals(11)
    expect(pickoff.pitch).equals(null)
    const before = taps[taps.indexOf(pickoff) - 1]
    expect(before.pitch?.call).equals('F')
    expect(before.play).equals(11)
    const after = taps[taps.indexOf(pickoff) + 1]
    expect(after.pitch?.half).equals(3)
    expect(
      pitches.filter(one => one.strikeThree).map(one => one.n)
    ).deep.equals([8, 17])
  })

  it('taps each pitch 2 s after its moment, and three balls in play 4.5 s after', function () {
    const { pitches } = planned()
    const late = pitches.filter(one => one.late)
    expect(late).length(3)
    for (const one of late) {
      expect(one.call).equals('X')
      expect(one.tapMs - one.momentMs).equals(LATE_TAP_DELAY_SEC * 1000)
    }
    for (const one of pitches.filter(each => !each.late))
      expect(one.tapMs - one.momentMs).equals(TAP_DELAY_SEC * 1000)
  })

  it('sends a reading 0.4 s after every pitch but one, inside that pitch’s own window, and two warm-ups between halves in no window', function () {
    const { pitches, radar } = planned()
    const unread = pitches.filter(one => one.radarMs == null)
    expect(unread.map(one => one.n)).deep.equals([9])
    // No reading, a neighbour's or a warm-up, lands in its window.
    expect(
      radar.filter(
        packet => windowsHolding([unread[0]], packet.atMs).length > 0
      )
    ).deep.equals([])
    for (const one of pitches.filter(each => each.radarMs != null)) {
      expect(one.radarMs! - one.momentMs).equals(RADAR_DELAY_SEC * 1000)
      expect(windowsHolding(pitches, one.radarMs!)).to.include(one)
      const packet = radar.find(each => each.pitch === one.n)!
      expect(packet).deep.equals({
        atMs: one.radarMs,
        pitchSpeed: one.speed,
        pitch: one.n
      })
    }
    const warmUps = radar.filter(one => one.pitch == null)
    expect(warmUps.map(one => one.pitchSpeed)).deep.equals(
      WARM_UPS.map(one => one.speed)
    )
    for (const one of warmUps) {
      expect(windowsHolding(pitches, one.atMs)).deep.equals([])
      const before = pitches.filter(each => each.tapMs < one.atMs).at(-1)!
      const following = pitches.find(each => each.tapMs > one.atMs)!
      expect(following.half).equals(before.half + 1)
    }
    expect(radar.map(one => one.atMs)).deep.equals(
      [...radar.map(one => one.atMs)].sort((a, b) => a - b)
    )
    // A ball in play's window reaches 15 s back to its late reading.
    expect(IN_PLAY_WINDOW_SEC).above(LATE_TAP_DELAY_SEC)
  })

  it('replays through the scoring engine with every action taken, and the counts the board will show', function () {
    let state = game()
    const { taps } = plannedGame(T0, rolesOf(setupOf(state)))
    for (const tap of taps) {
      for (const action of tap.actions) {
        const applied = applyAction(state, action)
        expect(
          applied.problems,
          `${tap.what}: ${JSON.stringify(action)}`
        ).deep.equals([])
        state = applied.state
      }
      if (tap.pitch == null) continue
      const { balls, strikes } = state.liveData.linescore
      expect(`${balls}-${strikes}`, `pitch ${tap.pitch.n}`).equals(
        tap.pitch.countAfter
      )
      expect(
        state.liveData.linescore.offense.second != null,
        `pitch ${tap.pitch.n}: a runner on second`
      ).equals(tap.pitch.secondAfter)
    }
    expect(state.liveData.plays.allPlays.length).equals(14)
    const types = state.liveData.plays.allPlays.map(one => one.result.eventType)
    expect(types[3]).equals('strikeout')
    expect(types[8]).equals('strikeout')
    expect(types[10]).equals('pickoff_1b')
    expect(state.final).equals(true)
  })

  it('names the players its roles give, and refuses a step with nobody to name', function () {
    const roles = rolesOf(setupOf(game()))
    const { taps } = plannedGame(T0, roles)
    const inPlay = taps.find(tap => tap.pitch?.call === 'X')!
    expect(inPlay.actions[0]).includes({ fielder: roles.defense.home.CF })
    const pickoff = taps.find(tap => tap.what === 'pickoff at first')!
    expect(pickoff.actions[0]).deep.includes({
      fielders: [roles.defense.home.P, roles.defense.home['1B']]
    })
    const nobody: PlannedStep[] = [{ kind: 'pickoff', at: 150 }]
    expect(() => plannedGame(T0, roles, nobody)).throws(
      'A pickoff with nobody on first'
    )
    const noSteal: PlannedStep[] = [
      { kind: 'pitch', moment: 150, call: 'B', speed: 60, steal: true }
    ]
    expect(() => plannedGame(T0, roles, noSteal)).throws(
      'A steal with nobody on first'
    )
    const empty = { ...roles, defense: { away: {}, home: {} } }
    expect(() => plannedGame(T0, empty, GAME.slice(1, 2))).throws(
      'Nobody plays CF'
    )
  })

  it('picks pitches 1, 8 and 15 and both sides of each strike three for the phones and the TV', function () {
    expect(devicePitches(planned().pitches).map(one => one.n)).deep.equals([
      1, 7, 8, 15, 16, 17
    ])
  })
})
