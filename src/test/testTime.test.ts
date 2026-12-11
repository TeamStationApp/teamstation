import { expect } from 'chai'
import { describe, it } from 'mocha'

import { eventually, scaledBudgetMs, testTimeScale } from './testTime'

describe('time in tests', function () {
  it('scales a fixed budget by TS_TEST_TIME_SCALE, and by 1 when it is unset or nonsense', function () {
    expect(testTimeScale({})).equals(1)
    expect(testTimeScale({ TS_TEST_TIME_SCALE: '2' })).equals(2)
    expect(testTimeScale({ TS_TEST_TIME_SCALE: '1.5' })).equals(1.5)
    for (const bad of ['0', '-2', 'fast', ''])
      expect(testTimeScale({ TS_TEST_TIME_SCALE: bad }), bad).equals(1)
    expect(scaledBudgetMs(2000, { TS_TEST_TIME_SCALE: '2' })).equals(4000)
    expect(scaledBudgetMs(2000, {})).equals(2000)
  })

  it('waits for the condition, however long it takes within the timeout', async function () {
    let reads = 0
    const value = await eventually(
      'the third read',
      async () => ++reads,
      n => n >= 3,
      { pollMs: 1 }
    )
    expect(value).equals(3)
    expect(reads).equals(3)
  })

  it('fails after the timeout, naming what it waited for and the last answer', async function () {
    let failure: Error | undefined
    try {
      await eventually(
        'the prune',
        async () => 1,
        n => n === 0,
        { timeoutMs: 30, pollMs: 5 }
      )
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals('the prune: not so after 30 ms; last 1')
  })
})
