import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { GoogleSignInHealth, TeamStationClient } from '../../common/api'
import { googleSignIn } from './googleSignIn'
import { googleSignIn as inTheApps } from './googleSignIn.native'

const KEY = 'tsGoogleSignIn'
const health = (web: boolean): GoogleSignInHealth => ({
  web,
  ios: true,
  android: true,
  androidClientId: undefined
})

/** A client that starts an attempt whose Google page is `url`. */
function clientOf(url = '#google'): {
  client: TeamStationClient
  asked: unknown[]
} {
  const asked: unknown[] = []
  return {
    client: {
      startGoogleSignIn: async (options: unknown) => {
        asked.push(options)
        return {
          requestId: 'request-1',
          clientSecret: 'secret-1',
          nonce: 'nonce-1',
          url,
          expiresAt: 1
        }
      }
    } as unknown as TeamStationClient,
    asked
  }
}

describe('signing in with Google on the web', function () {
  beforeEach(function () {
    window.sessionStorage.clear()
  })
  afterEach(function () {
    window.sessionStorage.clear()
    window.location.hash = ''
  })

  it('is offered where the server says so for the web', function () {
    expect(googleSignIn.offered(undefined)).equals(false)
    expect(googleSignIn.offered(health(false))).equals(false)
    expect(googleSignIn.offered(health(true))).equals(true)
  })

  it('keeps the attempt in this tab, then sends the page to Google', async function () {
    const { client, asked } = clientOf()
    expect(
      await googleSignIn.start(client, health(true), '/games/g1')
    ).deep.equals({ status: 'left' })
    expect(asked).deep.equals([{ platform: 'web', next: '/games/g1' }])
    expect(await googleSignIn.waiting()).deep.equals({
      requestId: 'request-1',
      clientSecret: 'secret-1',
      next: '/games/g1'
    })
    expect(window.location.hash).equals('#google')
  })

  it('lets a later attempt take the place of one that waits, and forgets it', async function () {
    window.sessionStorage.setItem(
      KEY,
      JSON.stringify({ requestId: 'older', clientSecret: 'older' })
    )
    await googleSignIn.start(clientOf().client, health(true), undefined)
    expect((await googleSignIn.waiting())?.requestId).equals('request-1')
    await googleSignIn.forget()
    expect(await googleSignIn.waiting()).equals(undefined)
    expect(window.sessionStorage.getItem(KEY)).equals(null)
  })

  it('reads nothing from what it did not write', async function () {
    for (const kept of ['not json', '{"requestId":"r"}', 'null']) {
      window.sessionStorage.setItem(KEY, kept)
      expect(await googleSignIn.waiting(), kept).equals(undefined)
    }
  })

  it('stays on the form when the server refuses to start one', async function () {
    const error = new Error('Too many')
    const client = {
      startGoogleSignIn: async () => {
        throw error
      }
    } as unknown as TeamStationClient
    expect(
      await googleSignIn.start(client, health(true), undefined)
    ).deep.equals({ status: 'failed', error })
    expect(window.location.hash).equals('')
  })

  it('goes nowhere in a browser that keeps nothing, since the return could not finish', async function () {
    const own = Object.getOwnPropertyDescriptor(window, 'sessionStorage')
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get: () => {
        throw new Error('refused')
      }
    })
    try {
      const outcome = await googleSignIn.start(
        clientOf().client,
        health(true),
        undefined
      )
      expect(outcome.status).equals('failed')
      expect(window.location.hash).equals('')
      expect(await googleSignIn.waiting()).equals(undefined)
      await googleSignIn.forget()
    } finally {
      if (own == null) Reflect.deleteProperty(window, 'sessionStorage')
      else Object.defineProperty(window, 'sessionStorage', own)
    }
  })

  it('says when a browser shows the form again as it was left', function () {
    const shown = (persisted: boolean): void => {
      const event = new window.Event('pageshow')
      Object.defineProperty(event, 'persisted', { value: persisted })
      window.dispatchEvent(event)
    }
    let back = 0
    const stop = googleSignIn.whenLeft(() => {
      back++
    })
    shown(false)
    expect(back).equals(0)
    shown(true)
    expect(back).equals(1)
    stop()
    shown(true)
    expect(back).equals(1)
  })
})

describe('signing in with Google in the apps', function () {
  it('is offered nowhere yet, whatever the server says', async function () {
    expect(inTheApps.offered(health(true))).equals(false)
    expect(
      await inTheApps.start(clientOf().client, health(true), undefined)
    ).deep.equals({ status: 'cancelled' })
    expect(await inTheApps.waiting()).equals(undefined)
    await inTheApps.forget()
    // There is nothing to listen for, and stopping is safe.
    inTheApps.whenLeft(() => undefined)()
  })
})
