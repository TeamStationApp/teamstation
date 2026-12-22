import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { ConcurrentScoringSafariRig } from './concurrentScoringSafari'
import type { E2eContext } from './context'

class SafariRig extends ConcurrentScoringSafariRig {
  protected override readonly look = { signOutMs: 50, pollMs: 5 }

  async openScorer(): Promise<void> {
    await this.openClient('scorer-a', 0)
  }
}

const ACCOUNT_BUTTON = '^Account, (.+?)(, notifications waiting)?$'

interface Options {
  /** The email the reused label is signed in with. */
  previousEmail: string
  /** The first scroll to Sign out times out, the account button still showing. */
  scrollFailsOnce?: boolean
  /** Sign out leaves a page that draws neither the account nor the form. */
  blankAfterSignOut?: boolean
  /** Sign out leaves the session signed in. */
  survives?: boolean
}

interface Seen {
  email: string
  inputs: string[]
  links: string[]
  taps: string[]
  scrolls: Array<{ text: string; direction: string }>
  swipes: number
  signouts: number
}

/** A Safari whose site data holds `previousEmail`'s session. */
function safari(options: Options): { rig: SafariRig; state: () => Seen } {
  let email = options.previousEmail
  let signed = true
  let scrollFails = options.scrollFailsOnce === true
  const inputs: string[] = []
  const links: string[] = []
  const taps: string[] = []
  const scrolls: Array<{ text: string; direction: string }> = []
  let swipes = 0
  let signouts = 0
  const tree = (): { children: unknown[] } => ({
    children: signed
      ? [
          { text: 'Account, Scorer A' },
          { text: email },
          { text: 'Save name' },
          { text: 'Sign out' },
          { text: 'Swing in Play' }
        ]
      : options.blankAfterSignOut === true
        ? []
        : [
            { text: 'Use a password instead' },
            {
              type: 'WebView',
              children: [
                {
                  type: 'TextField',
                  bounds: { x: 0, y: 0, width: 100, height: 40 }
                },
                {
                  type: 'SecureTextField',
                  bounds: { x: 0, y: 40, width: 100, height: 40 }
                }
              ]
            }
          ]
  })
  const labels = (node: any): string[] => [
    node.text ?? '',
    ...(node.children ?? []).flatMap(labels)
  ]
  const m = {
    setOrientation: async () => {},
    stopApp: async () => {},
    launchApp: async () => {},
    openLink: async ({ link }: { link: string }) => {
      links.push(link)
    },
    // Matches the screen as it stands, as the driver does.
    assertVisible: async ({ text }: { text: string }) => {
      if (!labels(tree()).some(label => new RegExp(text).test(label)))
        throw new Error(`${text} is not visible`)
    },
    scrollUntilVisible: async ({
      element,
      direction
    }: {
      element: { text: string }
      direction: string
    }) => {
      scrolls.push({ text: element.text, direction })
      if (scrollFails) {
        scrollFails = false
        throw new Error('Sign out did not scroll into view')
      }
    },
    swipe: async () => {
      swipes++
    },
    tapOn: async ({ text }: { text: string }) => {
      taps.push(text)
      if (text === '^Sign out$' && options.survives !== true) {
        signed = false
        signouts++
      }
    },
    hierarchy: async () => tree(),
    tapOnPoint: async () => {},
    inputText: async ({ text }: { text: string }) => {
      inputs.push(text)
    },
    hideKeyboard: async () => {
      if (inputs.length === 2) {
        email = inputs[0]
        signed = true
      }
    }
  }
  const rig = new SafariRig({
    stack: { origin: 'https://score.example.test' },
    attach: async () => m
  } as unknown as E2eContext)
  rig.fixture = {
    world: 'concurrent-scoring',
    nonce: 'current',
    accounts: {
      'scorer-a': {
        email: 'current@example.test',
        password: 'fixture-placeholder',
        displayName: 'Scorer A',
        userId: 'fixture-current'
      }
    },
    ids: { game: 'fixture-game' }
  }
  return {
    rig,
    state: () => ({ email, inputs, links, taps, scrolls, swipes, signouts })
  }
}

describe('Safari scoring fixture identity', () => {
  for (const previousEmail of ['previous@example.test', 'current@example.test'])
    it(`verifies the email when the account label is reused (${previousEmail})`, async () => {
      const { rig, state } = safari({ previousEmail })
      await rig.openScorer()
      const { email, inputs, links, signouts } = state()
      assert.equal(email, 'current@example.test')
      assert.equal(signouts, previousEmail === email ? 0 : 1)
      assert.equal(inputs.length, signouts * 2)
      assert.equal(
        links.at(-1),
        'https://score.example.test/games/fixture-game/score'
      )
      assert(links.filter(link => link.endsWith('/account')).length >= 2)
    })

  it('signs another account out through the account page', async () => {
    const { rig, state } = safari({ previousEmail: 'previous@example.test' })
    await rig.openScorer()
    const { taps, scrolls, swipes, inputs, links } = state()
    // The account button opens the page, which scrolls down to Sign out.
    assert.deepEqual(
      taps.slice(0, 2),
      [ACCOUNT_BUTTON, '^Sign out$'],
      'account page, then Sign out'
    )
    assert.deepEqual(scrolls, [{ text: '^Sign out$', direction: 'DOWN' }])
    // signedOutUnlessAs moves the page clear of Safari's bar first.
    assert.equal(swipes, 1)
    // Then it signs in as the fixture.
    assert.equal(
      links.filter(link => link === 'https://score.example.test/sign-in')
        .length,
      2
    )
    assert.deepEqual(inputs, ['current@example.test', 'fixture-placeholder'])
  })

  it('re-opens the account page once when the first scroll times out', async () => {
    const { rig, state } = safari({
      previousEmail: 'previous@example.test',
      scrollFailsOnce: true
    })
    await rig.openScorer()
    const { taps, scrolls, email, signouts } = state()
    assert.equal(taps.filter(text => text === ACCOUNT_BUTTON).length, 2)
    assert.equal(scrolls.length, 2)
    assert.equal(signouts, 1)
    assert.equal(email, 'current@example.test')
  })

  it('stays on a page that has not shown the sign-in form after Sign out', async () => {
    const { rig, state } = safari({
      previousEmail: 'previous@example.test',
      blankAfterSignOut: true
    })
    await assert.rejects(
      rig.openScorer(),
      /\^Use a password instead\$ is not visible/
    )
    const { inputs, links, signouts } = state()
    assert.equal(signouts, 1)
    // Only the visit that found the earlier session, none after Sign out.
    assert.equal(links.filter(link => link.endsWith('/sign-in')).length, 1)
    assert.deepEqual(inputs, [])
  })

  it('throws when the session survives Sign out', async () => {
    const { rig, state } = safari({
      previousEmail: 'previous@example.test',
      survives: true
    })
    await assert.rejects(rig.openScorer(), /Still signed in as Scorer A/)
    assert.equal(state().inputs.length, 0)
  })
})
