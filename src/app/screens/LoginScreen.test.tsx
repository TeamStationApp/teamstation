import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type {
  GoogleSignInHealth,
  Session,
  TeamStationClient
} from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import {
  fill,
  find,
  mount,
  press,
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
import type {
  GoogleSignIn,
  GoogleStartOutcome
} from '../platform/googleSignInType'
import { LoginScreen, type LoginScreenProps } from './LoginScreen'

const GOOGLE = 'Continue with Google'
const SEND = 'Send me a sign-in code'
const ON: GoogleSignInHealth = {
  web: true,
  ios: true,
  android: true,
  androidClientId: undefined
}

const session: Session = {
  token: 'session-token',
  expiresAt: '2026-11-01T00:00:00.000Z',
  user: {
    id: userIdOfGumbo(1),
    displayName: 'Ichiro Suzuki',
    email: 'ichiro.suzuki@example.test',
    isAdmin: false,
    avatarUrl: null,
    gumboId: null
  }
}

/** A promise the test settles when it chooses. */
function held<T>(): {
  wait: () => Promise<T>
  give: (value: T) => Promise<void>
  fail: (error: unknown) => Promise<void>
} {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((_resolve, _reject) => {
    resolve = _resolve
    reject = _reject
  })
  const settled = async (act_: () => void): Promise<void> => {
    await act(async () => {
      act_()
    })
    await settle()
  }
  return {
    wait: async () => await promise,
    give: async value => {
      await settled(() => {
        resolve(value)
      })
    },
    fail: async error => {
      await settled(() => {
        reject(error)
      })
    }
  }
}

function googleOf(
  start: () => Promise<GoogleStartOutcome>,
  offered = true
): { google: GoogleSignIn; starts: unknown[]; back: () => void } {
  const starts: unknown[] = []
  const waiting = new Set<() => void>()
  return {
    google: {
      offered: health => offered && health?.web === true,
      start: async (_client, health, next) => {
        starts.push({ health, next })
        return await start()
      },
      waiting: async () => undefined,
      forget: async () => undefined,
      whenLeft: back => {
        waiting.add(back)
        return () => {
          waiting.delete(back)
        }
      }
    },
    starts,
    back: () => {
      for (const again of waiting) again()
    }
  }
}

async function show(
  props: Partial<LoginScreenProps> & { api?: Partial<TeamStationClient> } = {},
  {
    age = 'none',
    analytics
  }: { age?: AppleAge; analytics?: RecordedAnalytics } = {}
): Promise<void> {
  const { api, ...rest } = props
  const form = (
    <AppleAgeOverride age={age}>
      <LoginScreen
        client={
          {
            health: async () => ({ googleSignIn: ON }),
            ...api
          } as unknown as TeamStationClient
        }
        onSignedIn={() => undefined}
        {...rest}
      />
    </AppleAgeOverride>
  )
  await mount(analytics?.within(form) ?? form)
}

const disabled = (label: string): boolean =>
  find(label)?.getAttribute('aria-disabled') === 'true'
const labels = (): string[] =>
  [...document.querySelectorAll('[role="button"]')].map(
    node => node.textContent ?? ''
  )
const leaves = (): string[] =>
  [...document.querySelectorAll('[dir="auto"]')].map(
    node => node.textContent ?? ''
  )
const spinning = (): boolean =>
  document.querySelector('[role="progressbar"]') != null

describe('the sign-in form', function () {
  let analytics: RecordedAnalytics | undefined
  afterEach(async function () {
    await unmount()
    analytics?.stop()
    analytics = undefined
  })

  it('offers Google below the e-mail button, once the server says it does', async function () {
    const health = held<{ googleSignIn: GoogleSignInHealth }>()
    await show({
      api: { health: health.wait as unknown as TeamStationClient['health'] },
      google: googleOf(async () => ({ status: 'left' })).google
    })
    expect(labels()).deep.equals([SEND, 'Use a password instead'])
    expect(leaves()).not.includes('or')
    await health.give({ googleSignIn: ON })
    expect(labels()).deep.equals([SEND, GOOGLE, 'Use a password instead'])
    expect(leaves()).includes('or')
    expect(find(GOOGLE)!.querySelectorAll('svg path')).length(4)
  })

  it('shows nothing of Google on a server that offers it nowhere', async function () {
    await show({
      api: {
        health: (async () => ({})) as unknown as TeamStationClient['health']
      }
    })
    expect(labels()).deep.equals([SEND, 'Use a password instead'])
  })

  it('asks Google for the page the sign-in is for, and waits while the page leaves', async function () {
    const { google, starts, back } = googleOf(async () => ({ status: 'left' }))
    analytics = recordAnalytics()
    await show({ google, next: '/games/g1' }, { analytics })
    await fill('E-mail address', 'ichiro.suzuki@example.test')
    expect(disabled(SEND)).equals(false)
    await press(GOOGLE)
    expect(starts).deep.equals([{ health: ON, next: '/games/g1' }])
    expect(spinning()).equals(true)
    expect(disabled(SEND)).equals(true)
    expect(await analytics.sent()).deep.include({
      E: 'login_started',
      mt: 'google'
    })
    // Back from Google's page by hand: the form can be used again.
    await act(async () => {
      back()
    })
    await settle()
    expect(spinning()).equals(false)
    expect(disabled(SEND)).equals(false)
    expect(find(GOOGLE)).not.equals(undefined)
  })

  it('hands on what Google answered the app with', async function () {
    const returned: string[][] = []
    await show({
      google: googleOf(async () => ({
        status: 'returned',
        request: 'request-1',
        code: 'code-1'
      })).google,
      onGoogleReturn: (...answer) => {
        returned.push(answer)
      }
    })
    await press(GOOGLE)
    expect(returned).deep.equals([['request-1', 'code-1']])
    await settle()
    expect(spinning()).equals(false)
  })

  it('goes back to the form with no word when Google was cancelled', async function () {
    await show({
      google: googleOf(async () => ({ status: 'cancelled' })).google
    })
    await press(GOOGLE)
    await settle()
    expect(spinning()).equals(false)
    expect(text()).not.includes('could not')
  })

  it('says why Google could not be asked, and takes it back on the next try', async function () {
    const outcomes: GoogleStartOutcome[] = [
      { status: 'failed', error: new Error('Too many tries') },
      { status: 'failed', error: 'no words' },
      { status: 'left' }
    ]
    analytics = recordAnalytics()
    await show(
      { google: googleOf(async () => outcomes.shift()!).google },
      { analytics }
    )
    await press(GOOGLE)
    await settle()
    expect(text()).includes('Too many tries')
    expect(await analytics.sent()).deep.include({
      E: 'login_failed',
      mt: 'google',
      ec: 'internal'
    })
    await press(GOOGLE)
    await settle()
    expect(text()).includes('Google could not sign you in. Please try again.')
    await press(GOOGLE)
    await settle(600)
    expect(text()).not.includes('Google could not sign you in')
  })

  it('waits for Apple’s word on the age before Google can be asked', async function () {
    const { google } = googleOf(async () => ({ status: 'left' }))
    await show({ google }, { age: 'pending' })
    expect(disabled(GOOGLE)).equals(true)
    await unmount()
    await show({ google }, { age: { kind: 'under13' } })
    expect(disabled(GOOGLE)).equals(false)
  })

  it('signs in with an e-mailed code, holding Google meanwhile', async function () {
    const code = held<{ requestId: string; clientSecret: string }>()
    const signed: Session[] = []
    const calls: unknown[] = []
    await show({
      api: {
        requestEmailCode: async (email, options) => {
          calls.push([email, options?.next])
          return await code.wait()
        },
        signInWithCode: async (email, typed) => {
          calls.push([email, typed])
          return session
        }
      },
      next: '/games/g1',
      google: googleOf(async () => ({ status: 'left' })).google,
      onSignedIn: next => {
        signed.push(next)
      }
    })
    expect(disabled(SEND)).equals(true)
    await fill('E-mail address', ' ichiro.suzuki@example.test ')
    await press(SEND)
    expect(disabled(GOOGLE)).equals(true)
    await code.give({ requestId: 'r', clientSecret: 's' })
    expect(text()).includes('A six-digit code is on its way')
    expect(disabled(GOOGLE)).equals(false)
    expect(disabled('Sign in')).equals(true)
    await fill('Sign-in code', ' 123456 ')
    await press('Sign in')
    expect(calls).deep.equals([
      ['ichiro.suzuki@example.test', '/games/g1'],
      ['ichiro.suzuki@example.test', '123456']
    ])
    expect(signed).deep.equals([session])
  })

  it('signs in by itself when the mailed link is tapped elsewhere', async function () {
    this.timeout(8000)
    const answers: Array<Session | undefined> = [undefined, session]
    const signed: Session[] = []
    await show({
      api: {
        requestEmailCode: async () => ({ requestId: 'r', clientSecret: 's' }),
        claimSignIn: async () => answers.shift()
      },
      onSignedIn: next => {
        signed.push(next)
      }
    })
    await fill('E-mail address', 'ichiro.suzuki@example.test')
    await press(SEND)
    await settle(3100)
    expect(signed).deep.equals([])
    await settle(3000)
    expect(signed).deep.equals([session])
  })

  it('signs in with a password, and says when it is wrong', async function () {
    const answers: Array<() => Promise<Session>> = [
      async () => {
        throw new Error('Wrong e-mail or password')
      },
      async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- What a library might.
        throw 'no words'
      },
      async () => session
    ]
    const signed: Session[] = []
    await show({
      api: { signInWithPassword: async () => await answers.shift()!() },
      onSignedIn: next => {
        signed.push(next)
      }
    })
    await press('Use a password instead')
    await fill('E-mail address', 'ichiro.suzuki@example.test')
    expect(disabled('Sign in')).equals(true)
    await fill('Password', 'a password')
    await press('Sign in')
    await settle()
    expect(text()).includes('Wrong e-mail or password')
    await press('Sign in')
    await settle()
    expect(text()).includes('Something went wrong')
    await press('Sign in')
    expect(signed).deep.equals([session])
    // Back to the code, with the password gone and the address kept.
    await press('Use a sign-in code')
    await settle(600)
    expect(document.querySelector('[aria-label="Password"]')).equals(null)
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="E-mail address"]')!
        .value
    ).equals('ichiro.suzuki@example.test')
  })

  it('takes Enter for the button its step shows', async function () {
    const asked: string[] = []
    const enter = async (label: string): Promise<void> => {
      const input = document.querySelector(`[aria-label="${label}"]`)!
      await act(async () => {
        input.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true
          })
        )
      })
      await settle()
    }
    await show({
      api: {
        requestEmailCode: async () => {
          asked.push('send')
          return { requestId: 'r', clientSecret: 's' }
        },
        signInWithCode: async () => {
          asked.push('code')
          return session
        },
        signInWithPassword: async () => {
          asked.push('password')
          return session
        }
      }
    })
    await enter('E-mail address')
    expect(asked).deep.equals([])
    await fill('E-mail address', 'ichiro.suzuki@example.test')
    await enter('E-mail address')
    await enter('E-mail address')
    await enter('Sign-in code')
    await press('Use a password instead')
    await enter('E-mail address')
    await enter('Password')
    expect(asked).deep.equals(['send', 'code', 'code', 'password', 'password'])
  })

  it('leads to discovery where it is given one', async function () {
    let opened = 0
    await show({
      onDiscover: () => {
        opened++
      }
    })
    await press('Discover leagues, divisions and teams')
    expect(opened).equals(1)
  })
})
