import { expect } from 'chai'
import { describe, it } from 'mocha'

import { signInByCookie } from './cookieSignIn'

describe('signing a browser in by its session cookie', function () {
  it("hands the browser the API's own session, for the stack's host alone", async function () {
    const asked: unknown[] = []
    const set: unknown[] = []
    const account = { email: 'scorer@example.test', password: 'invented' }
    const token = await signInByCookie(
      { stack: { origin: 'https://stack.example.test' } } as any,
      {
        setCookies: async options => {
          set.push(options)
        }
      },
      account,
      async (baseUrl, who) => {
        asked.push([baseUrl, who])
        return 'a/token'
      }
    )
    expect(token).equals('a/token')
    expect(asked).deep.equals([['https://stack.example.test/api/v1', account]])
    expect(set).deep.equals([
      {
        cookies: [
          {
            name: 'ts_session',
            value: 'a%2Ftoken',
            domain: 'stack.example.test',
            path: '/'
          }
        ]
      }
    ])
  })
})
