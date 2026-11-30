import { expect } from 'chai'
import { describe, it } from 'mocha'

import { signedInAlready } from './accountSession'

/** A browser's page as maestro-d sees it, signed in as `name` or on the form. */
function page(name: string | undefined): { m: any; steps: string[] } {
  const steps: string[] = []
  let signedIn = name
  const m = {
    hierarchy: async () => {
      steps.push('look')
      return {
        children: (signedIn == null
          ? ['Sign in to TeamStation', 'Use a password instead']
          : [`Account, ${signedIn}`, 'Home']
        ).map(text => ({ text }))
      }
    },
    assertVisible: async ({ text }: { text: string }) => {
      throw new Error(`not visible: ${text}`)
    },
    tapOn: async ({ text }: { text: string }) => {
      steps.push(`tap ${text}`)
      if (text === '^Sign out$') signedIn = undefined
    },
    scrollUntilVisible: async () => {
      steps.push('scroll')
    },
    swipe: async () => {
      steps.push('swipe')
    }
  }
  return { m, steps }
}

const QUICK = { lookMs: 5, signOutMs: 5, pollMs: 1 }

describe('signedInAlready', function () {
  it("signs Safari out of an earlier run's account before a sign-in", async function () {
    const kept = page('Earlier Run')
    expect(
      await signedInAlready(
        'web-safari-ios',
        kept.m,
        { displayName: 'Dave Roberts' },
        QUICK
      )
    ).equals(false)
    expect(kept.steps).includes('tap ^Sign out$')
    // Clear of Safari's bar and the app's tab bar before the tap.
    expect(kept.steps.indexOf('swipe')).lessThan(
      kept.steps.indexOf('tap ^Sign out$')
    )
  })

  it('keeps the wanted account, and leaves a signed-out page alone', async function () {
    const same = page('Dave Roberts')
    expect(
      await signedInAlready(
        'web-safari-ios',
        same.m,
        { displayName: 'Dave Roberts' },
        QUICK
      )
    ).equals(true)
    expect(same.steps).deep.equals(['look'])
    const out = page(undefined)
    expect(await signedInAlready('web-safari-ios', out.m, {}, QUICK)).equals(
      false
    )
    expect(out.steps).deep.equals(['look'])
  })

  it('looks at nothing on a surface that starts clean', async function () {
    for (const surface of ['web-chromium', 'ios-app', 'web-chrome-android']) {
      const screen = page('Earlier Run')
      expect(await signedInAlready(surface as any, screen.m, {}, QUICK)).equals(
        false
      )
      expect(screen.steps).deep.equals([])
    }
  })
})
