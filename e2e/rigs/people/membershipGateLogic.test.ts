import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  signInCodeOf,
  signInFromNobody,
  signInPath
} from './membershipGateLogic'

describe('the membership gate’s logic', function () {
  it('reads the sign-in link’s path out of a plain-text body', function () {
    expect(
      signInPath(
        'Your code is 123456.\nOr open https://stack.example.test/signin/abc_DEF-123 to sign in.'
      )
    ).equals('/signin/abc_DEF-123')
  })

  it('reads a browser-only link out of an HTML body', function () {
    expect(
      signInPath(
        '<p><a href="https://seat.example.test/signin-browser/tok_9-x">Sign in</a></p>'
      )
    ).equals('/signin-browser/tok_9-x')
  })

  it('drops the server an app link names', function () {
    expect(
      signInPath(
        'https://links.example.test/signin/tok123?server=https%3A%2F%2Fstack.example.test'
      )
    ).equals('/signin/tok123')
  })

  it('answers undefined when there is no sign-in link', function () {
    expect(signInPath('Welcome to https://example.test/teams/1')).equals(
      undefined
    )
    expect(signInPath('')).equals(undefined)
  })

  it('reads the code from a sign-in subject and nothing else', function () {
    expect(signInCodeOf('123456 is your TeamStation sign-in code')).equals(
      '123456'
    )
    expect(signInCodeOf('Be Cody D’s guardian on TeamStation')).equals(
      undefined
    )
  })

  it('signs whoever the browser keeps out before signing in', async function () {
    const calls: string[] = []
    const phone = { name: 'phone' }
    const account = await signInFromNobody(
      phone,
      async () => {
        calls.push('sign in')
        return 'follower'
      },
      async (m, name) => {
        calls.push(`sign out ${String(name)} on ${(m as typeof phone).name}`)
      }
    )
    expect(calls).deep.equals(['sign out undefined on phone', 'sign in'])
    expect(account).equals('follower')
  })
})
