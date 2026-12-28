import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { MasonPage } from '../../core/masonPage'
import { type AnswerRule, setAnswers } from './pageAnswers'

const names = ['status', 'ok', 'body', 'text'] as const
const real = names.map(name =>
  Object.getOwnPropertyDescriptor(Response.prototype, name)!
)

/** The page is this process, which has the same `Response`. */
const web = {
  evaluate: async (fn: (rules: AnswerRule[]) => void, rules: AnswerRule[]) => {
    fn(rules)
  }
} as unknown as MasonPage

const answer = (path: string, body: unknown): Response => {
  const response = new Response(JSON.stringify(body))
  Object.defineProperty(response, 'url', { value: `https://stack${path}` })
  return response
}

describe('the answers a page reads', function () {
  afterEach(function () {
    names.forEach((name, at) => {
      Object.defineProperty(Response.prototype, name, real[at])
    })
    delete (globalThis as any).__pageAnswers
  })

  it('holds an answer until the rules change, then follows the new ones', async function () {
    await setAnswers(web, [{ url: '/inbox', how: 'hold' }])
    const [held, other] = [answer('/inbox', { a: 1 }), answer('/me', { b: 2 })]
    let read: string | undefined
    const reading = held.text().then(text => {
      read = text
    })
    expect(await other.text()).equals('{"b":2}')
    await setAnswers(web, [
      { url: '/me', how: 'refuse' },
      { url: '/inbox', how: 'hold' }
    ])
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(read).equals(undefined)
    await setAnswers(web, [])
    await reading
    expect(read).equals('{"a":1}')
    expect([held.ok, held.status, held.body]).deep.equals([true, 200, null])
  })

  it('refuses an answer, and only that one', async function () {
    await setAnswers(web, [{ url: 'cursor=', how: 'refuse' }])
    const [refused, first] = [
      answer('/inbox?cursor=2', {}),
      answer('/inbox', {})
    ]
    expect(await refused.text()).equals('')
    expect([refused.ok, refused.status]).deep.equals([false, 503])
    expect(await first.text()).equals('{}')
    expect([first.ok, first.status]).deep.equals([true, 200])
  })

  it('leaves one item out of an answer', async function () {
    await setAnswers(web, [{ url: '/inbox', how: 'without', id: 'b' }])
    const page = answer('/inbox', {
      items: [{ requestId: 'a' }, { requestId: 'b' }],
      nextCursor: null
    })
    expect(JSON.parse(await page.text())).deep.equals({
      items: [{ requestId: 'a' }],
      nextCursor: null
    })
  })
})
