import { expect } from 'chai'
import { describe, it } from 'mocha'

import { chooseControlCopy, type ControlCopy } from './controlCopy'

const copy = (over: Partial<ControlCopy>): ControlCopy => ({
  x: 100,
  y: 200,
  onScreen: true,
  reached: true,
  shows: true,
  ...over
})

describe('chooseControlCopy', function () {
  it('taps the newest copy on the screen that a tap reaches', function () {
    expect(chooseControlCopy([copy({ y: 300 }), copy({ y: 400 })])).deep.equals(
      { tap: { x: 100, y: 400 } }
    )
  })

  it('never taps a mounted copy off the screen, and taps the one that is on it', function () {
    expect(
      chooseControlCopy([
        copy({ y: 700 }),
        copy({ y: 1650, onScreen: false, reached: false })
      ])
    ).deep.equals({ tap: { x: 100, y: 700 } })
  })

  it('passes over a copy something lies over', function () {
    expect(
      chooseControlCopy([copy({ y: 500 }), copy({ y: 600, reached: false })])
    ).deep.equals({ tap: { x: 100, y: 500 } })
  })

  it('scrolls the newest copy that shows when no copy is reached on the screen', function () {
    expect(
      chooseControlCopy([
        copy({ onScreen: false, reached: false }),
        copy({ y: 1650, onScreen: false, reached: false, shows: false })
      ])
    ).deep.equals({ scroll: 0 })
  })

  it('taps nothing when no copy shows', function () {
    expect(
      chooseControlCopy([
        copy({ onScreen: false, reached: false, shows: false })
      ])
    ).equals(null)
    expect(chooseControlCopy([])).equals(null)
  })
})
