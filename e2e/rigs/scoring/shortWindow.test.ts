import { expect } from 'chai'
import { describe, it } from 'mocha'

import { fakeMason } from './fakeMason'
import { openShortRosters } from './shortWindow'

const SHORT = { width: 844, height: 400 }

describe('a short window on the roster sheet', function () {
  const opened = (
    control: unknown
  ): { ctx: any; did: unknown[]; steps: Array<[string, any]> } => {
    const { session, steps } = fakeMason(
      '<div aria-label="Open scoring menu"></div>'
    )
    const did: unknown[] = []
    const ctx: any = {
      stack: { origin: 'https://stack.example.test', control },
      fixture: async (name: string) => {
        did.push(['fixture', name])
        return {
          ids: { game: 'g9' },
          accounts: { scorer: { email: 'scorer@example.test' } }
        }
      },
      browser: async (size: unknown, emulation: unknown) => {
        did.push(['browser', size, emulation])
        return session
      }
    }
    return { ctx, did, steps }
  }

  it('opens, signs in and shows the game at the one size, never resized', async function () {
    const cleared: unknown[] = []
    const { ctx, did, steps } = opened({
      rateLimits: async (asked: unknown) => {
        cleared.push(asked)
      }
    })
    const r = await openShortRosters(ctx, SHORT, {}, async (_, __, account) => {
      did.push(['signIn', account.email])
      return 'token'
    })
    expect(did).deep.equals([
      ['fixture', 'scoring-field'],
      ['browser', SHORT, {}],
      ['signIn', 'scorer@example.test']
    ])
    expect(cleared).deep.equals([
      { clear: ['password', 'passwordParameters', 'emailCode'] }
    ])
    expect(
      steps.filter(([name]) => name === 'openLink').map(([, step]) => step.link)
    ).deep.equals(['https://stack.example.test/games/g9/score'])
    expect(steps.map(([name]) => name)).not.include('resize')
    // Nobody asked for the request log, so nobody can read an empty one.
    const error = await r.unexpected().then(
      () => undefined,
      (caught: unknown) => caught
    )
    expect(String(error)).includes('did not ask for observeNetwork')
  })

  it('is blocked on a stack whose rate limits it cannot clear', async function () {
    const { ctx, did } = opened(undefined)
    const error = await openShortRosters(ctx, SHORT).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(String(error)).includes('no rateLimits control')
    expect(did).deep.equals([['fixture', 'scoring-field']])
  })
})
