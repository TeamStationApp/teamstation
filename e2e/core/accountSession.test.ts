import { expect } from 'chai'
import { describe, it } from 'mocha'

import { noteSignedIn, signedInAlready } from './accountSession'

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

  it('opens the account page once more when its first tap was lost to a screen sliding away', async function () {
    const lost = page('Earlier Run')
    let scrolls = 0
    lost.m.scrollUntilVisible = async () => {
      lost.steps.push('scroll')
      // The first look for Sign out finds the old screen, its account button still up.
      if (scrolls++ === 0) throw new Error('Element not found after scrolling')
    }
    lost.m.assertVisible = async ({ text }: { text: string }) => {
      if (!text.startsWith('^Account, '))
        throw new Error(`not visible: ${text}`)
    }
    expect(
      await signedInAlready(
        'web-safari-ios',
        lost.m,
        { displayName: 'Dave Roberts' },
        QUICK
      )
    ).equals(false)
    const taps = lost.steps.filter(step => step.startsWith('tap ^Account, '))
    expect(taps).has.length(2)
    // Two looks for Sign out (the lost one and the one after the re-tap), then tapSignOut's own.
    expect(lost.steps.filter(step => step === 'scroll')).has.length(3)
    expect(lost.steps).includes('tap ^Sign out$')
  })

  it('signs out a same-named account an earlier run left, since names are no identity', async function () {
    // Every seed has its own invented follower of the same name: the
    // session is another world's, and keeping it acts as the wrong account.
    const earlier = page('Grant Hartwig')
    expect(
      await signedInAlready(
        'web-safari-ios',
        earlier.m,
        { displayName: 'Grant Hartwig', email: 'follower@seed-b.example.test' },
        QUICK
      )
    ).equals(false)
    expect(earlier.steps).includes('tap ^Sign out$')
  })

  it('keeps an account this run signed in, and leaves a signed-out page alone', async function () {
    const same = page('Dave Roberts')
    const account = {
      displayName: 'Dave Roberts',
      email: 'manager@seed-a.example.test'
    }
    noteSignedIn(same.m, account)
    expect(
      await signedInAlready('web-safari-ios', same.m, account, QUICK)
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
