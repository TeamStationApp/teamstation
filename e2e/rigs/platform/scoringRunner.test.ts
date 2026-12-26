import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  FIELDING,
  fieldLabel,
  onBase,
  pitchSelector,
  playerIn
} from './scoringRunner'

describe('the scoring runner rig', function () {
  describe('pitchSelector', function () {
    it("taps a browser's pitch button itself, not the label inside it", function () {
      // The label has pointer-events none, so a text match is never actionable.
      expect(pitchSelector('web-chromium', 'Ball')).deep.equals({
        css: '[aria-label="Ball"]:not([aria-hidden="true"] *)'
      })
    })

    it("matches a phone browser's pitch button by its text", function () {
      expect(pitchSelector('web-safari-ios', 'Called Strike')).deep.equals({
        text: '^Called Strike$'
      })
    })
  })

  describe('onBase', function () {
    // The scoreboard's accessible summary, as the app reads it out.
    const SUMMARY =
      'Visitors mx8lyf7n 0 · Hosts mx8lyf7n 0 · Top 1st · 0 balls 0 strikes 0 outs · Pitches 4 · Batter Visitor 02 right handed · Pitcher Host 01 · first base Visitor 01 · second base empty · third base empty'

    it('matches the summary naming the runner on that base', function () {
      expect(
        new RegExp(`^(?:${onBase('first', 'Visitor 01')})$`, 's').test(SUMMARY)
      ).equals(true)
    })

    it('matches a runner on third, where the summary ends', function () {
      expect(
        new RegExp(`^(?:${onBase('third', 'Visitor 03')})$`, 's').test(
          SUMMARY.replace('third base empty', 'third base Visitor 03')
        )
      ).equals(true)
    })

    it('does not match an empty base or another runner', function () {
      expect(
        new RegExp(`^(?:${onBase('second', 'Visitor 01')})$`, 's').test(SUMMARY)
      ).equals(false)
      expect(
        new RegExp(`^(?:${onBase('first', 'Visitor 02')})$`, 's').test(SUMMARY)
      ).equals(false)
    })
  })

  describe('fieldLabel', function () {
    it("is the field's short name: the first name and the last name's initial", function () {
      expect(fieldLabel('Visitor 01')).equals('^Visitor 0$')
    })
  })

  describe('FIELDING', function () {
    it("names the world's fielders by position, P to RF", function () {
      expect(FIELDING['Host 06']).equals('SS')
      expect(FIELDING['Host 08']).equals('CF')
    })
  })

  describe('playerIn', function () {
    it('names the runner on any base', function () {
      expect(playerIn('R1')).equals('Visitor 01')
      expect(playerIn('R3')).equals('Visitor 01')
    })

    it('names the fielder at a position, right field among them', function () {
      expect(playerIn('RF')).equals('Host 09')
      expect(playerIn('SS')).equals('Host 06')
    })

    it('names nobody at a position no one plays', function () {
      expect(playerIn('DH')).equals(undefined)
    })
  })
})
