import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'

import { asSessionUser, TeamStationClient } from '../common/api'
import { HttpError } from '../common/errors'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { mount, press, settle, text, unmount } from '../test/gameFormDom'
import { App } from './App'
import { currentRoute, showRoute } from './navigation/useAddressBar'
import { googleSignIn } from './platform/googleSignIn'

const KEY = 'tsGoogleSignIn'

describe('Google sign-in in the app', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  let originals: PropertyDescriptorMap
  let start: typeof googleSignIn.start
  const finished: string[] = []
  const user = asSessionUser({
    id: userIdOfGumbo(101),
    displayName: 'Babe Ruth',
    isAdmin: false
  })
  const keep = (requestId: string, next?: string): void => {
    window.sessionStorage.setItem(
      KEY,
      JSON.stringify({ requestId, clientSecret: 'secret', next })
    )
  }
  beforeEach(() => {
    const api = TeamStationClient.prototype
    originals = Object.getOwnPropertyDescriptors(api)
    start = googleSignIn.start
    finished.length = 0
    window.sessionStorage.clear()
    api.whoAmI = async () => {
      throw new HttpError('unauthorized', 'Sign in')
    }
    api.myRoles = async () => ({ teams: {}, guardianOf: [] })
    api.hasNotifications = async () => false
    api.teams = async () => []
    api.health = async () =>
      ({
        status: 'ok',
        googleSignIn: { web: true, ios: false, android: false }
      }) as unknown as Awaited<ReturnType<TeamStationClient['health']>>
    api.finishGoogleSignIn = async ({ requestId, code }) => {
      finished.push(`${requestId} ${code}`)
      return {
        status: 'signedIn',
        session: {
          user,
          token: 'test-token',
          expiresAt: '2099-01-01',
          next: '/discover'
        }
      }
    }
  })
  afterEach(async () => {
    await unmount()
    googleSignIn.start = start
    window.sessionStorage.clear()
    Object.defineProperties(TeamStationClient.prototype, originals)
    showRoute({ name: 'home' }, true)
  })

  it('finishes Google’s return, its code out of the address, on the page it was for', async () => {
    keep('app-1', '/discover')
    window.history.replaceState(
      null,
      '',
      '/google-sign-in?request=app-1&code=one-time'
    )
    const addresses: string[] = []
    const replace = window.history.replaceState.bind(window.history)
    window.history.replaceState = (data, unused, url) => {
      addresses.push(String(url))
      replace(data, unused, url)
    }
    try {
      await mount(<App />)
      await settle()
    } finally {
      window.history.replaceState = replace
    }
    expect(finished).deep.equals(['app-1 one-time'])
    expect(addresses).includes('/google-sign-in')
    expect(addresses.join()).not.includes('one-time')
    expect(currentRoute()).deep.equals({ name: 'discover' })
    expect(window.sessionStorage.getItem(KEY)).equals(null)
  })

  it('puts the form in the place of a cancelled return, for the same page', async () => {
    keep('app-2', '/games/g1')
    window.history.replaceState(null, '', '/google-sign-in?error=cancelled')
    const before = window.history.length
    await mount(<App />)
    await settle()
    expect(currentRoute()).deep.equals({ name: 'signIn', next: '/games/g1' })
    expect(window.history.length).equals(before)
    expect(text()).includes('Continue with Google')
    expect(finished).deep.equals([])
  })

  it('finishes what Google answered the app itself with', async () => {
    showRoute({ name: 'signIn' }, true)
    googleSignIn.start = async () => {
      keep('app-3')
      return { status: 'returned', request: 'app-3', code: 'in-the-app' }
    }
    await mount(<App />)
    await press('Continue with Google')
    await settle()
    expect(finished).deep.equals(['app-3 in-the-app'])
    expect(currentRoute()).deep.equals({ name: 'discover' })
  })
})
