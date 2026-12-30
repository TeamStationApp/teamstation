import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { CHECKS, checkScenario, skippedChecks } from './conversationRun'

/** What a sweep stops with on `surface`, where nothing can be attached. */
async function stopped(name: string, surface: string): Promise<Error> {
  const ctx = {
    surface,
    attached: () => {
      throw new Error('attached')
    }
  } as unknown as HarnessContext
  try {
    await checkScenario(name)(ctx)
  } catch (error) {
    return error as Error
  }
  throw new Error('the scenario ran')
}

const SWEEPS = [
  'light-sweep',
  'dark-sweep',
  'large-text-sweep',
  'reduced-transparency-sweep'
]

describe('conversationRun: the appearance sweeps on a phone', function () {
  it('blocks every sweep on Android', async function () {
    for (const name of SWEEPS) {
      const error = await stopped(name, 'android-app')
      expect(error, name).instanceOf(BlockedError)
      expect(error.message).match(
        /^mason-gap:appearance-recipes: no Android bench phone is marked/
      )
    }
  })

  it('blocks reduced transparency alone on an iPhone', async function () {
    for (const name of SWEEPS.slice(0, 3))
      expect((await stopped(name, 'ios-app')).message, name).equals('attached')
    const error = await stopped('reduced-transparency-sweep', 'ios-app')
    expect(error).instanceOf(BlockedError)
    expect(error.message).match(/^mason-gap:reduced-transparency: /)
  })
})

describe('conversationRun: the checks a scenario skips', function () {
  it('runs a sweep alone on a phone, and after the others in a browser', function () {
    const others = SWEEPS.filter(name => name !== 'dark-sweep').map(
      name => CHECKS[name].check
    )
    const phone = skippedChecks('dark-sweep', true)
    expect([...phone.keys()]).to.have.members(others)
    expect([...new Set(phone.values())]).deep.equals(['a sweep of its own'])
    expect(skippedChecks('dark-sweep', false).size).equals(0)
  })

  it('skips only the blocked checks and an API check’s others elsewhere', function () {
    for (const [name, check] of Object.entries(CHECKS)) {
      if (check.method === 'variants') continue
      const expected = Object.values(CHECKS)
        .filter(
          other =>
            other.method === check.method &&
            other.check !== check.check &&
            (other.blocked != null || check.apiOnly === true)
        )
        .map(other => other.check)
      for (const native of [true, false])
        expect([...skippedChecks(name, native).keys()], name).to.have.members(
          expected
        )
    }
  })
})
