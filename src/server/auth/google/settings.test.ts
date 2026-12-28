import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asServerConfig } from '../../serverConfigSchema'
import {
  GOOGLE_ISSUER,
  googleSignInHealth,
  type GoogleSignInSettings,
  googleSignInSettings
} from './settings'

const credentials = {
  clientId: 'web-client.example.test',
  clientSecret: 'placeholder-secret'
}

/** The settings a server reads from this section of its configuration. */
function settingsOf(section?: object): GoogleSignInSettings | undefined {
  return googleSignInSettings(asServerConfig({ googleSignIn: section }))
}

describe('Google sign-in settings', function () {
  it('has none without the section, or with either credential blank', function () {
    expect(settingsOf()).equals(undefined)
    for (const blank of ['', '  ']) {
      expect(settingsOf({ ...credentials, clientId: blank })).equals(undefined)
      expect(settingsOf({ ...credentials, clientSecret: blank })).equals(
        undefined
      )
    }
  })

  it('has every platform off until it is switched on, each by itself', function () {
    const off = { web: false, ios: false, android: false }
    expect(settingsOf(credentials)).deep.equals({
      ...credentials,
      issuer: GOOGLE_ISSUER,
      ...off
    })
    for (const platform of ['web', 'ios', 'android'])
      expect(settingsOf({ ...credentials, [platform]: true })).deep.equals({
        ...credentials,
        issuer: GOOGLE_ISSUER,
        ...off,
        [platform]: true
      })
  })

  it('takes a stand-in over https, or over http on this machine alone', function () {
    for (const issuer of [
      'https://issuer.example.test',
      'http://127.0.0.1:4010'
    ])
      expect(settingsOf({ ...credentials, issuer })?.issuer).equals(issuer)
    for (const issuer of [
      'http://issuer.example.test',
      'http://127.0.0.1.example.test',
      'http://192.0.2.10',
      'https://user:password@issuer.example.test',
      'ftp://127.0.0.1',
      'accounts.google.com',
      ''
    ])
      expect(() => settingsOf({ ...credentials, issuer }), issuer).throws(
        'googleSignIn.issuer must be an https address, or http on 127.0.0.1'
      )
  })
  it("tells an app where it is offered, and Android's client only where Google itself answers", function () {
    const off = { web: false, ios: false, android: false }
    const on = { ...credentials, android: true }
    expect(googleSignInHealth(undefined)).deep.equals(off)
    expect(
      googleSignInHealth(settingsOf({ ...credentials, web: true, ios: true }))
    ).deep.equals({ web: true, ios: true, android: false })
    expect(googleSignInHealth(settingsOf(on))).deep.equals({
      ...off,
      android: true,
      androidClientId: credentials.clientId
    })
    expect(
      googleSignInHealth(
        settingsOf({ ...on, issuer: 'https://issuer.example.test' })
      )
    ).deep.equals({ ...off, android: true })
  })
})
