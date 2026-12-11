import { expect } from 'chai'
import { describe, it } from 'mocha'

import { sessionOf } from './offlineSpec'

const account = { email: 'scorekeeper@example.test', password: 'unused' }

/** The API's answer while the account's password is being verified. */
const busy = Object.assign(
  new Error('Password verification is busy. Please try again'),
  { code: 'unavailable' }
)

describe('the offline specs’ API sessions', function () {
  it('signs an account in once for two reads made side by side (L57)', async function () {
    let signIns = 0
    let running = 0
    const signIn = async (): Promise<string> => {
      signIns++
      // The stack refuses a second verification of the account while one runs.
      if (running > 0) throw busy
      running++
      await new Promise(resolve => setTimeout(resolve, 20))
      running--
      return 'token'
    }
    const origin = 'https://parallel.example.test'
    const tokens = await Promise.all([
      sessionOf(origin, account, signIn),
      sessionOf(origin, account, signIn)
    ])
    expect(tokens).deep.equals(['token', 'token'])
    expect(signIns).equals(1)
  })

  it('tries again while password verification is busy', async function () {
    let signIns = 0
    const signIn = async (): Promise<string> => {
      signIns++
      if (signIns === 1) throw busy
      return 'token'
    }
    expect(
      await sessionOf('https://busy.example.test', account, signIn)
    ).equals('token')
    expect(signIns).equals(2)
  })

  it('signs in afresh after a sign-in that failed', async function () {
    let signIns = 0
    const signIn = async (): Promise<string> => {
      signIns++
      if (signIns === 1) throw new Error('wrong password')
      return 'token'
    }
    const origin = 'https://failed.example.test'
    const failure = await sessionOf(origin, account, signIn).catch(
      (error: unknown) => (error as Error).message
    )
    expect(failure).equals('wrong password')
    expect(await sessionOf(origin, account, signIn)).equals('token')
    expect(signIns).equals(2)
  })
})
