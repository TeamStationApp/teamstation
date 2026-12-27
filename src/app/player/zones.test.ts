import { expect } from 'chai'
import { describe, it } from 'mocha'

import { placeOnAngle } from './cardScrub'
import { gameLabel } from './gameClock'
import {
  gestureAction,
  HOLD_MS,
  STEP_SECONDS,
  stepWall,
  STILL_FRACTION,
  type Zone
} from './zones'

describe('player zones', function () {
  it('holds at half a second, still within a twentieth of the width (U17)', function () {
    expect(HOLD_MS).equals(500)
    expect(STILL_FRACTION).equals(0.05)
  })

  it('crawls on a hold of the +10 s square, and nowhere else', function () {
    const zones: Zone[] = ['seekBack', 'seekForward', 'toggle']
    expect(zones.map(zone => gestureAction(zone, 'tap'))).deep.equals([
      'seekBack',
      'seekForward',
      'toggle'
    ])
    expect(zones.map(zone => gestureAction(zone, 'hold'))).deep.equals([
      null,
      'slowForward',
      null
    ])
  })

  describe('the card’s ten-second step on the game clock', function () {
    const zero = Date.parse('2026-10-19T18:00:00Z')
    // The game window opens a minute before zero; the angle starts at zero
    // and has a 15 s hole a minute in.
    const window = { fromMs: zero - 60_000, toMs: zero + 180_000 }
    const angle = {
      spans: [
        [zero, zero + 60_000],
        [zero + 75_000, zero + 180_000]
      ] as Array<[number, number]>,
      unplaceable: false,
      live: false
    }

    it('moves the wall time across zero, before the angle starts', function () {
      const back = stepWall(zero + 4000, -STEP_SECONDS, window)
      expect(back).equals(zero - 6000)
      expect(gameLabel(back - zero)).equals('-0:06')
      expect(placeOnAngle(angle, back, () => 0)).deep.equals({
        kind: 'park',
        wallMs: back,
        reason: 'beforeStart'
      })
      const on = stepWall(back, STEP_SECONDS, window)
      expect(gameLabel(on - zero)).equals('0:00:04')
      expect(placeOnAngle(angle, on, () => 4).kind).equals('seek')
    })

    it('moves the wall time into a hole and across it, ten seconds a step', function () {
      const into = stepWall(zero + 58_000, STEP_SECONDS, window)
      expect(placeOnAngle(angle, into, () => 0)).deep.equals({
        kind: 'park',
        wallMs: zero + 68_000,
        reason: 'hole'
      })
      const across = stepWall(into, STEP_SECONDS, window)
      expect(across).equals(zero + 78_000)
      expect(placeOnAngle(angle, across, () => 63).kind).equals('seek')
    })

    it('stays inside the game window', function () {
      expect(stepWall(zero - 55_000, -STEP_SECONDS, window)).equals(
        window.fromMs
      )
      expect(stepWall(zero + 175_000, STEP_SECONDS, window)).equals(window.toMs)
    })
  })
})
