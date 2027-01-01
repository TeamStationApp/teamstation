import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { GumboPlay } from '../gumboPlay'
import { leftOnBase } from './linescore'

const play = (
  atBatIndex: number,
  ...runners: Array<{ id: number; end: string; eventType: string }>
): GumboPlay =>
  ({
    about: { atBatIndex, inning: 8, halfInning: 'top' },
    result: { eventType: 'single' },
    teamStation: { version: 2, actions: [] },
    runners: runners.map(({ id, end, eventType }) => ({
      movement: { start: null, end, isOut: false },
      details: { eventType, runner: { id } }
    }))
  }) as unknown as GumboPlay

describe('the runners a half left on base', function () {
  it('counts each runner once, a placed one and one put on his base after him included', function () {
    expect(
      leftOnBase([
        play(0, { id: 1, end: '2B', eventType: 'runner_placed' }),
        play(1, { id: 2, end: '1B', eventType: 'single' })
      ])
    ).equals(2)
    expect(
      leftOnBase([
        play(0, { id: 1, end: '2B', eventType: 'runner_placed' }),
        play(1, { id: 2, end: '2B', eventType: 'runner_placed' })
      ])
    ).equals(2)
  })
})
