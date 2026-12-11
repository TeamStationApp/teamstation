import { expect } from 'chai'
import { describe, it } from 'mocha'

import { headerBottom } from './existingPlayerNative'

const SCREEN = { width: 1080, height: 2340 }
interface Bounds {
  x: number
  y: number
  width: number
  height: number
}
const at = (y: number, height: number): Bounds => ({
  x: 0,
  y,
  width: 1080,
  height
})

describe('the existing-player rig', function () {
  describe('headerBottom', function () {
    it("finds the app's Back under a system navigation bar's own Back", function () {
      // A phone with three-button navigation lists its bar's Back first.
      const nodes = [
        { accessibilityText: 'Back', bounds: at(2196, 144) },
        { accessibilityText: 'Back', bounds: at(97, 144) },
        { accessibilityText: 'Player sections', bounds: at(864, 168) }
      ]
      expect(
        headerBottom(nodes, [/^(?:Back)$/s, /^(?:Player sections)$/s], SCREEN)
      ).equals(241)
    })

    it('takes the lowest header in the top third', function () {
      const nodes = [
        { text: 'Back', bounds: at(97, 144) },
        { text: 'Teams', bounds: at(400, 144) }
      ]
      expect(
        headerBottom(nodes, [/^(?:Back)$/s, /^(?:Teams)$/s], SCREEN)
      ).equals(544)
    })

    it('finds none when every match is lower than the top third', function () {
      const nodes = [{ accessibilityText: 'Back', bounds: at(2196, 144) }]
      expect(headerBottom(nodes, [/^(?:Back)$/s], SCREEN)).equals(0)
    })
  })
})
