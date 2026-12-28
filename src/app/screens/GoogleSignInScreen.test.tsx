import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type {
  GoogleFinish,
  GoogleReturn,
  Session,
  TeamStationClient
} from '../../common/api'
import { type ErrorCode, HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import {
  find,
  mount,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  recordAnalytics,
  type RecordedAnalytics
} from '../../test/recordedAnalytics'
import type { AppleAge } from '../chat/declaredAge'
import { AppleAgeOverride } from '../chat/DeclaredAgeGate'
import type { GoogleAttempt, GoogleSignIn } from '../platform/googleSignInType'
import {
  GoogleSignInScreen,
  type GoogleSignInScreenProps
} from './GoogleSignInScreen'

const WORKING = 'Signing you in…'
const OTHER_WAY = 'Sign in another way'
const LINK = 'Link and sign in'

const userId = userIdOfGumbo(51)
const session: Session = {
  token: 'session-token',
  expiresAt: '2026-11-01T00:00:00.000Z',
  user: {
    id: userId,
    displayName: 'Ichiro Suzuki',
    email: 'ichiro.suzuki@example.test',
    isAdmin: false,
    avatarUrl: null,
    gumboId: null
  }
}
const signedInAnswer: GoogleFinish = { status: 'signedIn', session }
const confirmAnswer = (
  displayName = 'Ichiro Suzuki',
  id = userId
): GoogleFinish => ({
  status: 'confirm',
  account: { userId: id, displayName, email: 'ichiro.suzuki@example.test' }
})

type Answer = () => Promise<GoogleFinish>
const refusing =
  (code: ErrorCode, message: string): Answer =>
  async () => {
    throw new HttpError(code, message)
  }

/** A promise the test settles when it chooses. */
function held(): { answer: Answer; give: (value: GoogleFinish) => void } {
  let give: (value: GoogleFinish) => void = () => undefined
  const promise = new Promise<GoogleFinish>(resolve => {
    give = resolve
  })
  return {
    answer: async () => await promise,
    give: value => {
      give(value)
    }
  }
}

let count = 0

/** One return from Google, its attempt waiting on this device, and what comes of it. */
class Visit {
  readonly request = `request-${++count}`
  readonly finishes: GoogleReturn[] = []
  readonly links: Array<[GoogleReturn, string]> = []
  readonly signed: Session[] = []
  readonly again: Array<string | undefined> = []
  forgotten = 0
  finish: Answer[] = []
  link: Answer[] = []
  attempt: GoogleAttempt | undefined = {
    requestId: this.request,
    clientSecret: 'secret-1',
    next: '/games/g1'
  }

  age: AppleAge = 'none'
  analytics: RecordedAnalytics | undefined

  private readonly google: GoogleSignIn = {
    offered: () => true,
    start: async () => ({ status: 'cancelled' }),
    waiting: async () => this.attempt,
    forget: async () => {
      this.forgotten++
      this.attempt = undefined
    },
    whenLeft: () => () => undefined
  }

  private readonly client = {
    token: 'session-token',
    finishGoogleSignIn: async (returned: GoogleReturn) => {
      this.finishes.push(returned)
      return await this.finish.shift()!()
    },
    linkGoogleSignIn: async (returned: GoogleReturn, id: string) => {
      this.links.push([returned, id])
      return await this.link.shift()!()
    }
  } as unknown as TeamStationClient

  element(props: Partial<GoogleSignInScreenProps> = {}): React.ReactElement {
    const screen = (
      <AppleAgeOverride age={this.age}>
        <GoogleSignInScreen
          client={this.client}
          request={this.request}
          code="code-1"
          google={this.google}
          onSignedIn={next => {
            this.signed.push(next)
          }}
          onSignInAgain={next => {
            this.again.push(next)
          }}
          {...props}
        />
      </AppleAgeOverride>
    )
    return this.analytics?.within(screen) ?? screen
  }

  /** What the client finishes with. */
  get returned(): GoogleReturn {
    return {
      requestId: this.request,
      clientSecret: 'secret-1',
      code: 'code-1',
      deviceUnder13: undefined
    }
  }
}

const busy = (): boolean =>
  document.querySelector('[role="progressbar"]') != null

describe('the screen Google sends somebody back to', function () {
  let visit: Visit
  beforeEach(function () {
    visit = new Visit()
  })
  afterEach(async function () {
    await unmount()
    visit.analytics?.stop()
  })

  it('signs in as soon as it opens, and forgets the attempt', async function () {
    visit.analytics = recordAnalytics()
    visit.finish = [async () => signedInAnswer]
    await mount(visit.element())
    expect(visit.finishes).deep.equals([visit.returned])
    expect(visit.signed).deep.equals([session])
    expect(visit.forgotten).equals(1)
    expect(text()).includes(WORKING)
    expect(await visit.analytics.sent()).deep.include({
      E: 'login_succeeded',
      mt: 'google'
    })
  })

  it('names the account and links nothing until it is tapped', async function () {
    const linking = held()
    visit.finish = [async () => confirmAnswer()]
    visit.link = [linking.answer]
    await mount(visit.element())
    expect(text()).includes('Link Google to your account?')
    expect(text()).includes('Ichiro Suzuki')
    expect(text()).includes('ichiro.suzuki@example.test')
    expect(visit.links).deep.equals([])
    expect(visit.signed).deep.equals([])
    await press(LINK)
    expect(visit.links).deep.equals([[visit.returned, userId]])
    expect(busy()).equals(true)
    expect(find('Cancel')!.getAttribute('aria-disabled')).equals('true')
    await act(async () => {
      linking.give(signedInAnswer)
    })
    await settle()
    expect(visit.signed).deep.equals([session])
  })

  it('asks about the account the address is on now, when it has moved', async function () {
    const other = userIdOfGumbo(17)
    visit.finish = [async () => confirmAnswer()]
    visit.link = [
      async () => confirmAnswer('Shohei Ohtani', other),
      async () => signedInAnswer
    ]
    await mount(visit.element())
    await press(LINK)
    await settle(600)
    expect(text()).includes('Shohei Ohtani')
    expect(busy()).equals(false)
    await press(LINK)
    expect(visit.links.map(([, id]) => id)).deep.equals([userId, other])
    expect(visit.signed).deep.equals([session])
  })

  it('goes back to the form for the same page when the question is cancelled', async function () {
    visit.finish = [async () => confirmAnswer()]
    await mount(visit.element())
    await press('Cancel')
    expect(visit.again).deep.equals(['/games/g1'])
    expect(visit.forgotten).equals(1)
    expect(visit.links).deep.equals([])
  })

  it('goes straight back to the form when Google was cancelled', async function () {
    await mount(
      visit.element({ request: undefined, code: undefined, error: 'cancelled' })
    )
    expect(visit.again).deep.equals(['/games/g1'])
    expect(visit.finishes).deep.equals([])
    expect(text()).not.includes('Couldn’t sign you in')
  })

  for (const [error, words] of [
    ['unverified', 'Google hasn’t verified that account’s email address'],
    ['failed', 'Google could not sign you in. Please try again.'],
    ['expired', 'That Google sign-in has expired or was already used'],
    ['anything else', 'That Google sign-in has expired or was already used']
  ])
    it(`says why, with a way on, when the address says ${error}`, async function () {
      await mount(visit.element({ request: undefined, code: undefined, error }))
      expect(text()).includes('Couldn’t sign you in')
      expect(text()).includes(words)
      expect(find('Try again')).equals(undefined)
      expect(visit.finishes).deep.equals([])
      await press(OTHER_WAY)
      expect(visit.again).deep.equals(['/games/g1'])
    })

  it('finishes only what this tab or app started', async function () {
    visit.attempt = { requestId: 'another', clientSecret: 'other' }
    await mount(visit.element())
    expect(visit.finishes).deep.equals([])
    expect(text()).includes('That Google sign-in has expired')
    await unmount()
    visit = new Visit()
    visit.attempt = undefined
    await mount(visit.element())
    expect(visit.finishes).deep.equals([])
    expect(text()).includes('That Google sign-in has expired')
    // With no page to keep, the form is the plain one.
    await press(OTHER_WAY)
    expect(visit.again).deep.equals([undefined])
  })

  for (const code of [
    'unauthorized',
    'forbidden',
    'badRequest',
    'notFound',
    'rateLimited'
  ] as const)
    it(`offers no second try after ${code}, and never asks again`, async function () {
      visit.analytics = recordAnalytics()
      visit.finish = [refusing(code, 'The server said no')]
      await mount(visit.element())
      expect(text()).includes('The server said no')
      expect(find('Try again')).equals(undefined)
      expect(
        (await visit.analytics.sent()).filter(row => row.E === 'login_failed')
      ).length(1)
      await unmount()
      await mount(visit.element())
      expect(visit.finishes).length(1)
      expect(text()).includes('The server said no')
    })

  it('can try again after an outage', async function () {
    visit.finish = [
      refusing('unavailable', 'Google is away'),
      async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- What a library might.
        throw 'no words'
      },
      async () => signedInAnswer
    ]
    await mount(visit.element())
    expect(text()).includes('Google is away')
    await press('Try again')
    await settle(600)
    expect(text()).includes('Google could not sign you in. Please try again.')
    await press('Try again')
    await settle()
    expect(visit.finishes).length(3)
    expect(visit.signed).deep.equals([session])
  })

  it('keeps the form one tap away while it waits', async function () {
    visit.finish = [held().answer]
    await mount(visit.element())
    expect(text()).includes(WORKING)
    expect(busy()).equals(true)
    await press(OTHER_WAY)
    expect(visit.again).deep.equals(['/games/g1'])
  })

  it('asks once however often it is drawn, and hands the session to the last to ask', async function () {
    const answer = held()
    visit.finish = [answer.answer]
    await mount(visit.element())
    await redraw(visit.element())
    await unmount()
    const later: Session[] = []
    await mount(
      visit.element({
        onSignedIn: next => {
          later.push(next)
        }
      })
    )
    await act(async () => {
      answer.give(signedInAnswer)
    })
    await settle()
    expect(visit.finishes).length(1)
    expect(visit.signed).deep.equals([])
    expect(later).deep.equals([session])
  })

  it('does nothing with an answer that comes after it has gone', async function () {
    const answer = held()
    visit.finish = [answer.answer]
    await mount(visit.element())
    await unmount()
    answer.give(signedInAnswer)
    await settle(0)
    expect(visit.signed).deep.equals([])
  })

  it('leaves nobody at a form that has gone too', async function () {
    await mount(
      visit.element({ request: undefined, code: undefined, error: 'failed' })
    )
    const other = find(OTHER_WAY)!
    await act(async () => {
      other.click()
      // Before the kept attempt has been read.
      await unmount()
    })
    await settle(0)
    expect(visit.again).deep.equals([])
  })

  it('waits for Apple’s word on the age, then tells the server', async function () {
    visit.age = 'pending'
    visit.finish = [
      refusing(
        'forbidden',
        "Google sign-in isn't available here. Use a sign-in code instead."
      )
    ]
    await mount(visit.element())
    expect(visit.finishes).deep.equals([])
    expect(text()).includes(WORKING)
    visit.age = { kind: 'under13' }
    await redraw(visit.element())
    await settle(600)
    expect(visit.finishes).deep.equals([
      { ...visit.returned, deviceUnder13: true }
    ])
    expect(text()).includes("Google sign-in isn't available here")
  })
})
