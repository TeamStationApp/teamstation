import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type KeyboardNode, keyboardOnScreen } from './keyboard'

const app = (...children: KeyboardNode[]): KeyboardNode => ({
  type: 'Application',
  bounds: { x: 0, y: 0, width: 393, height: 852 },
  children
})

describe('keyboardOnScreen', function () {
  it('counts a keyboard drawn over the window', function () {
    expect(
      keyboardOnScreen(
        app({
          type: 'Keyboard',
          bounds: { x: 0, y: 560, width: 393, height: 292 }
        })
      )
    ).equals(true)
  })

  it("ignores iOS 27's closed keyboard parked below the window", function () {
    expect(
      keyboardOnScreen(
        app({
          type: 'Keyboard',
          bounds: { x: 0, y: 869, width: 393, height: 292 }
        })
      )
    ).equals(false)
  })

  it('counts a keyboard node without bounds, and none without a keyboard', function () {
    expect(keyboardOnScreen(app({ type: 'Keyboard' }))).equals(true)
    expect(keyboardOnScreen({ children: [{ type: 'Keyboard' }] })).equals(true)
    expect(keyboardOnScreen(app({ type: 'Button' }))).equals(false)
  })
})
