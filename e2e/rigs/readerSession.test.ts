import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../core/result'
import { withReader } from './readerSession'
import { fakeMason } from './scoring/fakeMason'

describe('a session read through Mason', function () {
  /** The fake's session, its page refused as the harness refuses it. */
  const blocked = (html: string): any => {
    const { session } = fakeMason(html)
    Object.defineProperty(session, 'page', {
      configurable: true,
      get: () => {
        throw new BlockedError('runner:needs-mason-browser')
      }
    })
    return session
  }

  it('gives a Mason browser a page that reads, and is still that session', async function () {
    const session = blocked('<p id="score">3 to 2</p>')
    expect(withReader(session)).equals(session)
    expect(
      await session.page.evaluate(
        (css: string) => document.querySelector(css)!.textContent,
        '#score'
      )
    ).equals('3 to 2')
    expect(() => session.page.on('request', () => undefined)).throws(
      /web\.network/
    )
  })

  it('leaves a page a browser has of its own', function () {
    const page = { evaluate: async () => 'its own' }
    const session: any = { page }
    expect(withReader(session).page).equals(page)
  })

  it('hides no other failure', function () {
    const session = {
      get page(): never {
        throw new Error('the browser is gone')
      }
    }
    expect(() => withReader(session as never)).throws('the browser is gone')
  })
})
