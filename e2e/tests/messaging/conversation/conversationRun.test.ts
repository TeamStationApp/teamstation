import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import {
  type Check,
  CHECKS,
  checkScenario,
  skippedChecks
} from './conversationRun'

describe('conversationRun: the appearance sweeps a phone has no recipe for', function () {
  it('blocks every variants check on a phone as mason-gap:appearance-recipes', async function () {
    for (const name of [
      'light-sweep',
      'dark-sweep',
      'large-text-sweep',
      'reduced-motion-sweep',
      'reduced-transparency-sweep'
    ]) {
      for (const surface of ['ios-app', 'android-app']) {
        const ctx = {
          surface,
          attached: () => {
            throw new Error('no device is attached before the block')
          }
        } as unknown as HarnessContext
        const error = await checkScenario(name)(ctx).catch(
          (caught: unknown) => caught
        )
        expect(error, `${name}@${surface}`).instanceOf(BlockedError)
        expect((error as Error).message).match(
          /^mason-gap:appearance-recipes: needs the phone’s observed OS Settings recipes/
        )
      }
    }
  })
})

describe('conversationRun: the checks no browser runs', function () {
  /** A context that fails when a check goes on to seed or open anything. */
  const untouched = (surface: string): HarnessContext =>
    ({
      surface,
      attached: () => {
        throw new Error('it went on to the phone')
      },
      app: () => 'app.example.test'
    }) as unknown as HarnessContext

  for (const [name, reason] of [
    ['browser-without-webassembly', /^mason-gap:browser-init-script: mason#80/],
    ['large-text-sweep', /^mason-gap:browser-emulation: .*OS text scale/],
    ['reduced-transparency-sweep', /^mason-gap:browser-emulation: mason#149/],
    ['reduced-motion-sweep', /^Reduce Motion is no longer tested$/]
  ] as Array<[string, RegExp]>)
    it(`blocks ${name} at every size before anything is seeded`, async function () {
      for (const layout of ['web-wide', 'web-narrow', 'web-touch'] as const) {
        const error = await checkScenario(
          name,
          layout
        )(untouched('web-chromium')).catch((caught: unknown) => caught)
        expect(error, layout).instanceOf(BlockedError)
        expect((error as Error).message).match(reason)
      }
    })

  it('still takes such a check to a phone', async function () {
    const error = await checkScenario('browser-without-webassembly')(
      untouched('ios-app')
    ).catch((caught: unknown) => caught)
    expect(String(error)).contains('it went on to the phone')
  })
})

describe('conversationRun: the earlier checks left out of a check’s setup', function () {
  const noWasm = CHECKS['browser-without-webassembly']
  const last: Check = { method: 'E8', check: 'E8 a later check' }

  it('leaves out a check no browser runs, in the browser only', function () {
    expect(skippedChecks(last, false).get(noWasm.check)).equals('blocked check')
    expect(skippedChecks(last, true).has(noWasm.check)).equals(false)
  })

  it('runs every other check of the method first, and none of another’s', function () {
    const skipped = [...skippedChecks(last, false).keys()]
    const blocked = Object.values(CHECKS).filter(
      of => of.method === 'E8' && (of.blocked ?? of.webBlocked) != null
    )
    expect(skipped).members(blocked.map(of => of.check))
  })

  it('leaves out every other check for an API check, and never the check itself', function () {
    const all = Object.values(CHECKS).filter(of => of.method === 'E8')
    const skipped = skippedChecks({ ...noWasm, apiOnly: true }, true)
    expect([...skipped.keys()]).members(
      all.map(of => of.check).filter(check => check !== noWasm.check)
    )
    expect([...skipped.values()]).includes('not setup for an API check')
  })
})
