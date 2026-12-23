import { expect } from 'chai'
import { describe, it } from 'mocha'

import { WaitTimeout } from './masonPage'
import { isAssertion, isPageWaitTimeout } from './result'

/** An error with puppeteer's name and message. */
function named(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

describe('telling a failed check from a broken test', function () {
  it('takes assertions, maestro-d and Mason refusals and checkpoints as checks', function () {
    expect(
      isAssertion(named('AssertionError', 'expected 1 to equal 2'))
    ).equals(true)
    expect(isAssertion(named('MaestroError', 'Element not visible'))).equals(
      true
    )
    expect(isAssertion(new Error('Checkpoint "home" differs'))).equals(true)
    const refused = Object.assign(
      named('MasonError', 'tapOn: Failed to find element (COMMAND_FAILED)'),
      { code: 'COMMAND_FAILED' }
    )
    expect(isAssertion(refused)).equals(true)
    const gone = Object.assign(
      named('MasonError', 'daemon unavailable (DAEMON_UNAVAILABLE)'),
      { code: 'DAEMON_UNAVAILABLE' }
    )
    expect(isAssertion(gone)).equals(false)
    expect(
      isAssertion(new Error('Cannot read properties of undefined'))
    ).equals(false)
  })

  it('takes a page condition that never came as a check, and a navigation timeout as not', function () {
    expect(
      isAssertion(named('TimeoutError', 'Waiting failed: 20000ms exceeded'))
    ).equals(true)
    expect(
      isAssertion(
        named(
          'TimeoutError',
          'Waiting for selector `[data-testid="people"]` failed: Waiting failed: 30000ms exceeded'
        )
      )
    ).equals(true)
    expect(
      isAssertion(
        named('TimeoutError', 'Navigation timeout of 30000 ms exceeded')
      )
    ).equals(false)
    expect(isAssertion(new Error('Waiting failed: 20000ms exceeded'))).equals(
      false
    )
  })

  it('takes a web.waitFor that ran out on a page that answered as a check, and one whose last poll failed as not', function () {
    const message = 'web.waitFor: () => false was not true within 500 ms'
    expect(isAssertion(new WaitTimeout(message))).equals(true)
    expect(
      isAssertion(
        new WaitTimeout(
          `${message} (last error: Cannot find context)`,
          new Error('Cannot find context')
        )
      )
    ).equals(false)
    expect(isAssertion(new Error(message))).equals(false)
  })

  it('knows a page wait that ran out from any other error a wait throws', function () {
    expect(
      isPageWaitTimeout(
        named('TimeoutError', 'Waiting failed: 20000ms exceeded')
      )
    ).equals(true)
    for (const other of [
      named('TargetCloseError', 'Protocol error: Target closed'),
      named('Error', 'Execution context was destroyed'),
      named('TypeError', 'document.body is null'),
      'Waiting failed: 20000ms exceeded'
    ])
      expect(isPageWaitTimeout(other)).equals(false)
  })
})
