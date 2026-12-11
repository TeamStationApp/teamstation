import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  noteSignedIn,
  signedInAlready,
  signedOutUnlessAs,
  signInUnlessSignedIn,
  tapSignOut
} from './accountSession'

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

  it('signs out a same-named account of another seed, though this run signed a different address in', async function () {
    const other = page('Grant Hartwig')
    noteSignedIn(other.m, {
      displayName: 'Grant Hartwig',
      email: 'follower@seed-a.example.test'
    })
    expect(
      await signedInAlready(
        'web-safari-ios',
        other.m,
        { displayName: 'Grant Hartwig', email: 'follower@seed-b.example.test' },
        QUICK
      )
    ).equals(false)
    expect(other.steps).includes('tap ^Sign out$')
  })

  it('forgets what this run signed in once the page is signed out', async function () {
    const account = {
      displayName: 'Grant Hartwig',
      email: 'follower@seed-a.example.test'
    }
    const kept = page('Grant Hartwig')
    noteSignedIn(kept.m, account)
    // A spec's own sign-out of whoever is signed in.
    expect(await signedOutUnlessAs(kept.m, undefined, QUICK)).equals(false)
    // Another seed's same-named session then takes its place.
    const again = page('Grant Hartwig')
    kept.m.hierarchy = again.m.hierarchy
    kept.m.tapOn = again.m.tapOn
    expect(
      await signedInAlready('web-safari-ios', kept.m, account, QUICK)
    ).equals(false)
    expect(again.steps).includes('tap ^Sign out$')
  })

  it('forgets what this run signed in when a spec signs out through tapSignOut itself', async function () {
    const account = {
      displayName: 'Grant Hartwig',
      email: 'follower@seed-a.example.test'
    }
    const kept = page('Grant Hartwig')
    noteSignedIn(kept.m, account)
    await tapSignOut(kept.m, '^Sign out$')
    // Another seed's same-named follower is signed in after it, not by ctx.signIn.
    const again = page('Grant Hartwig')
    kept.m.hierarchy = again.m.hierarchy
    kept.m.tapOn = again.m.tapOn
    expect(
      await signedInAlready('web-safari-ios', kept.m, account, QUICK)
    ).equals(false)
    expect(again.steps).includes('tap ^Sign out$')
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

describe('signInUnlessSignedIn', function () {
  const account = {
    displayName: 'Grant Hartwig',
    email: 'follower@seed-a.example.test'
  }

  it("signs in, notes the account, and keeps it for this run's next sign-in", async function () {
    const screen = page(undefined)
    let signIns = 0
    const signIn = async (): Promise<void> => {
      signIns++
      screen.m.hierarchy = page('Grant Hartwig').m.hierarchy
    }
    await signInUnlessSignedIn('web-safari-ios', screen.m, account, signIn)
    expect(signIns).equals(1)
    await signInUnlessSignedIn('web-safari-ios', screen.m, account, signIn)
    expect(signIns).equals(1)
  })

  it('notes nothing when the sign-in throws', async function () {
    const screen = page(undefined)
    const left = page('Grant Hartwig')
    const failing = async (): Promise<void> => {
      screen.m.hierarchy = left.m.hierarchy
      screen.m.tapOn = left.m.tapOn
      throw new Error('the form refused')
    }
    let failure: unknown
    try {
      await signInUnlessSignedIn('web-safari-ios', screen.m, account, failing)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('the form refused')
    // Not noted: the same-named session it left is signed out, not kept.
    expect(
      await signedInAlready('web-safari-ios', screen.m, account, QUICK)
    ).equals(false)
    expect(left.steps).includes('tap ^Sign out$')
  })
})
