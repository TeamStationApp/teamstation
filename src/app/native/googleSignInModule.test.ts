import Module from 'node:module'

import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

const ADDRESS = 'https://accounts.example.test/authorize?state=abc'
const RETURN = 'teamstation://google-sign-in?request=gsi_1&code=abc'

describe('the phones’ Google sign-in module', function () {
  // React Native's own source is not JavaScript Node can read, so a stand-in
  // with only `NativeModules` is what the wrapper imports.
  const paths = [
    require.resolve('react-native'),
    require.resolve('./googleSignInModule')
  ]
  const original = paths.map(path => require.cache[path])
  const modules: Record<string, unknown> = {}
  let calls: unknown[][] = []
  let openGoogleSheet: typeof import('./googleSignInModule').openGoogleSheet
  let openGoogleTab: typeof import('./googleSignInModule').openGoogleTab
  let requestGoogleIdToken: typeof import('./googleSignInModule').requestGoogleIdToken

  before(async function () {
    const reactNative = new Module(paths[0])
    reactNative.exports = { NativeModules: modules }
    for (const path of paths) Reflect.deleteProperty(require.cache, path)
    require.cache[paths[0]] = reactNative
    ;({ openGoogleSheet, openGoogleTab, requestGoogleIdToken } =
      await import('./googleSignInModule'))
  })
  after(function () {
    paths.forEach((path, index) => {
      if (original[index] != null) require.cache[path] = original[index]
      else Reflect.deleteProperty(require.cache, path)
    })
  })
  beforeEach(function () {
    calls = []
  })

  /** Stands in for the native module: each method answers, or rejects with, `outcome`. */
  function answering(outcome: unknown): void {
    const method = async (...args: unknown[]): Promise<unknown> => {
      calls.push(args)
      if (outcome instanceof Error) throw outcome
      return outcome
    }
    modules.TSGoogleSignIn = { open: method, requestIdToken: method }
  }
  const coded = (code: unknown): Error =>
    Object.assign(new Error('Google sign-in could not be shown'), { code })

  it('opens the sheet with the build’s scheme and reads how it ended', async function () {
    answering({ status: 'returned', url: RETURN })
    expect(await openGoogleSheet(ADDRESS, 'teamstation')).deep.equals({
      status: 'returned',
      url: RETURN
    })
    expect(calls).deep.equals([[ADDRESS, 'teamstation']])
    answering({ status: 'cancelled' })
    expect(await openGoogleSheet(ADDRESS, 'teamstation')).deep.equals({
      status: 'cancelled'
    })
  })

  it('asks for an ID token with the client and nonce', async function () {
    answering({ status: 'token', idToken: 'header.claims.signature' })
    expect(await requestGoogleIdToken('web-client', 'nonce-1')).deep.equals({
      status: 'token',
      idToken: 'header.claims.signature'
    })
    expect(calls).deep.equals([['web-client', 'nonce-1']])
    for (const status of ['cancelled', 'unavailable']) {
      answering({ status })
      expect(await requestGoogleIdToken('web-client', 'nonce-1')).deep.equals({
        status
      })
    }
  })

  it('opens a Custom Tab with the address alone', async function () {
    answering(null)
    expect(await openGoogleTab(ADDRESS)).deep.equals({ status: 'opened' })
    expect(calls).deep.equals([[ADDRESS]])
  })

  it('names the code of a refusal, whatever was thrown', async function () {
    for (const [thrown, reason] of [
      [coded('busy'), 'busy'],
      [coded(7), 'failed'],
      [new Error('no code'), 'failed']
    ] as const) {
      answering(thrown)
      const failure = { status: 'failed', reason }
      expect(await openGoogleSheet(ADDRESS, 'teamstation')).deep.equals(failure)
      expect(await requestGoogleIdToken('web-client', 'nonce-1')).deep.equals(
        failure
      )
      expect(await openGoogleTab(ADDRESS)).deep.equals(failure)
    }
  })

  it('fails on an answer it cannot read', async function () {
    const failure = { status: 'failed', reason: 'bad_answer' }
    for (const answer of [
      null,
      {},
      { status: 'returned' },
      { status: 'token' }
    ]) {
      answering(answer)
      expect(await openGoogleSheet(ADDRESS, 'teamstation')).deep.equals(failure)
      expect(await requestGoogleIdToken('web-client', 'nonce-1')).deep.equals(
        failure
      )
    }
  })

  it('fails in a build without the module, or without the method', async function () {
    const failure = { status: 'failed', reason: 'no_module' }
    for (const absent of [undefined, {}]) {
      modules.TSGoogleSignIn = absent
      expect(await openGoogleSheet(ADDRESS, 'teamstation')).deep.equals(failure)
      expect(await requestGoogleIdToken('web-client', 'nonce-1')).deep.equals(
        failure
      )
      expect(await openGoogleTab(ADDRESS)).deep.equals(failure)
    }
  })
})
