import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  endLanding,
  isLanding,
  onLandingEnd,
  startLanding
} from './seekLanding'

describe('which players are landing a seek', function () {
  it('says a player lands from its start to its end, and nothing for another', function () {
    const player = {}
    const other = {}
    expect(isLanding(player)).equals(false)
    startLanding(player)
    expect(isLanding(player)).equals(true)
    expect(isLanding(other)).equals(false)
    endLanding(player)
    expect(isLanding(player)).equals(false)
  })

  it('tells each listener of a player at the end of each of its landings, until it unsubscribes', function () {
    const player = {}
    const other = {}
    const heard: string[] = []
    const stopA = onLandingEnd(player, () => heard.push('a'))
    onLandingEnd(player, () => heard.push('b'))
    onLandingEnd(other, () => heard.push('other'))
    // No landing under way: nothing to end.
    endLanding(player)
    expect(heard).deep.equals([])
    startLanding(player)
    endLanding(player)
    expect(heard).deep.equals(['a', 'b'])
    stopA()
    startLanding(player)
    endLanding(player)
    expect(heard).deep.equals(['a', 'b', 'b'])
    // A player nobody listens to ends quietly.
    const lone = {}
    startLanding(lone)
    endLanding(lone)
    expect(isLanding(lone)).equals(false)
  })

  it('lets a listener unsubscribe itself while it is told', function () {
    const player = {}
    let heard = 0
    const stop = onLandingEnd(player, () => {
      heard += 1
      stop()
    })
    startLanding(player)
    endLanding(player)
    startLanding(player)
    endLanding(player)
    expect(heard).equals(1)
  })
})
