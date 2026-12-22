import { expect } from 'chai'
import { describe, it } from 'mocha'

import { pageClockAhead } from './pageClock'

describe("a leased browser's clock beside this machine's", function () {
  it('is read off the quickest of five answers', async function () {
    let here = 1000
    // How long each question takes to arrive, then its answer to come back.
    const trips = [
      [300, 10],
      [20, 20],
      [10, 400],
      [50, 50],
      [90, 30]
    ]
    const page = {
      evaluate: async () => {
        const [out, back] = trips.shift()!
        here += out
        const theirs = here + 5000
        here += back
        return theirs
      }
    }
    expect(await pageClockAhead(page as any, () => here)).equals(5000)
    expect(trips).deep.equals([])
  })
})
