import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { checkScenario } from './conversationRun'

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
