import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  FRAME_MS,
  type FrameClock,
  installFrameClock
} from '../../test/frameClock'
import { afterDrawn } from './drawnStart'

describe('what waits for frames to be drawn', () => {
  let clock: FrameClock
  let moved = 0
  const move = (): void => {
    moved++
  }
  /** Lets what is handed from one thread to the other arrive. */
  const handed = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  const draw = async (count: number): Promise<void> => {
    for (let n = 0; n < count; n++) {
      clock.advance(FRAME_MS)
      await handed()
    }
  }
  beforeEach(() => {
    moved = 0
    clock = installFrameClock()
  })
  afterEach(() => {
    clock.restore()
  })

  it('runs once, after that many frames, however long none is drawn', async () => {
    afterDrawn(4, move)
    await handed()
    // A phone held up by a large commit: time goes by, and no frame.
    clock.stall(500)
    await handed()
    expect(moved).equals(0)
    // One more than on a phone: Worklets takes one to start, on the web.
    await draw(4)
    expect(moved).equals(0)
    await draw(1)
    expect(moved).equals(1)
    await draw(6)
    expect(moved).equals(1)
    expect(clock.waiting()).equals(0)
  })

  it('does nothing once dropped', async () => {
    const drop = afterDrawn(2, move)
    await draw(1)
    drop()
    await draw(5)
    expect(moved).equals(0)
    expect(clock.waiting()).equals(0)
  })
})
