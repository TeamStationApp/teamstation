import { expect } from 'chai'
import { describe, it } from 'mocha'

import { screenBox } from './screenBox'

const APP = { x: 0, y: 0, width: 393, height: 852 }

describe('the screen a phone tree is drawn on', () => {
  it('is an iOS tree’s Application, though a scroll content runs far past it', () => {
    // A long list scrolled to its end: its content starts ten thousand
    // points above the screen.
    const content = { x: 0, y: -10093, width: 393, height: 10945 }
    expect(
      screenBox([
        { type: 'Other', bounds: content },
        { type: 'Application', bounds: APP },
        { type: 'Window', bounds: APP }
      ])
    ).deep.equals(APP)
    expect(
      screenBox([
        { type: 'Other', bounds: content },
        { type: 'Window', bounds: APP }
      ])
    ).deep.equals(APP)
  })

  it('is the largest box where there is no Application: an unbounded root over a system bar', () => {
    const navBar = { x: 0, y: 2196, width: 1080, height: 144 }
    const full = { x: 0, y: 0, width: 1080, height: 2340 }
    expect(
      screenBox([{ type: 'Root' }, { bounds: navBar }, { bounds: full }])
    ).deep.equals(full)
  })

  it('is nothing in a tree with no box', () => {
    expect(screenBox([{ type: 'Root' }])).equals(undefined)
  })
})
