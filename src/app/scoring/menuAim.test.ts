import { expect } from 'chai'
import { describe, it } from 'mocha'

import { AIM_GRACE_MS, aimGrace, aimsAt } from './menuAim'

// Batter Out's row, left at x 300; the submenu's near edge at x 200, 100–300.
const from = { x: 300, y: 150 }
const edge = { x: 200, top: 100, bottom: 300 }

describe('menu aim', () => {
  it('counts a pointer between the row it left and the submenu as on its way', () => {
    expect(aimsAt(from, { x: 260, y: 160 }, edge)).equals(true)
    // Down and across, the way a diagonal to a lower out type goes.
    expect(aimsAt(from, { x: 210, y: 280 }, edge)).equals(true)
    // On the triangle's sides and corners.
    expect(aimsAt(from, from, edge)).equals(true)
    expect(aimsAt(from, { x: 200, y: 100 }, edge)).equals(true)
    expect(aimsAt(from, { x: 250, y: 125 }, edge)).equals(true)
  })

  it('does not count a pointer that heads elsewhere', () => {
    // Straight down the main panel, below the line to the submenu's foot.
    expect(aimsAt(from, { x: 300, y: 250 }, edge)).equals(false)
    // Back to the right, away from the submenu.
    expect(aimsAt(from, { x: 340, y: 150 }, edge)).equals(false)
    // Above the line to the submenu's top.
    expect(aimsAt(from, { x: 260, y: 110 }, edge)).equals(false)
    // Past the submenu's edge.
    expect(aimsAt(from, { x: 190, y: 200 }, edge)).equals(false)
  })

  it('aims at nothing while the submenu has no height', () => {
    expect(
      aimsAt(from, { x: 260, y: 150 }, { x: 0, top: 0, bottom: 0 })
    ).equals(false)
    expect(
      aimsAt(from, { x: 260, y: 150 }, { x: 200, top: 300, bottom: 100 })
    ).equals(false)
  })

  it('closes only once the pointer has rested for the grace, each move starting it again', () => {
    let now = 0
    const timers = new Map<number, { at: number; run: () => void }>()
    let next = 1
    const advance = (ms: number): void => {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue
        timers.delete(id)
        timer.run()
      }
    }
    const grace = aimGrace(
      (run, ms) => {
        const id = next++
        timers.set(id, { at: now + ms, run })
        return id
      },
      id => {
        timers.delete(id as number)
      }
    )
    let closed = 0
    const close = (): void => {
      closed++
    }
    grace.rest(close)
    advance(AIM_GRACE_MS - 1)
    // Still moving: the wait starts again.
    grace.rest(close)
    advance(AIM_GRACE_MS - 1)
    expect(closed).equals(0)
    advance(1)
    expect(closed).equals(1)
    expect(timers.size).equals(0)
    // Reaching the submenu drops the pending close.
    grace.rest(close)
    grace.clear()
    advance(AIM_GRACE_MS)
    expect(closed).equals(1)
    grace.clear()
  })

  it('waits on the host timers by default', async () => {
    const grace = aimGrace()
    const close = { ran: false }
    grace.rest(() => {
      close.ran = true
    })
    grace.clear()
    grace.rest(() => {
      close.ran = true
    })
    const deadline = Date.now() + 10 * AIM_GRACE_MS
    while (!close.ran) {
      expect(Date.now(), 'the grace never ran out').lessThan(deadline)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  })
})
