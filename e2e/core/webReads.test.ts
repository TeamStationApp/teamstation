import { expect } from 'chai'
import { describe, it } from 'mocha'

import { fakeWeb, here } from '../rigs/umpires/web.test'
import * as settingsScreens from '../tests/account/settings/settingsScreens'
import { isWaitTimeout } from './masonPage'
import { isAssertion } from './result'
import {
  brokenRead,
  exists,
  expression,
  waitForCss,
  waitForExpression
} from './webReads'

/** What `run` throws, or undefined when it does not. */
async function thrown(run: Promise<unknown>): Promise<any> {
  return await run.then(
    () => undefined,
    (error: unknown) => error
  )
}

describe('webReads: the generic page readers', function () {
  describe('waitForCss', function () {
    it('resolves once an element is in the page, drawn or not', async function () {
      const web = fakeWeb('')
      const answer = web.m.evalBrowserScript
      web.m.evalBrowserScript = async (step: { script: string }) => {
        if (web.clock.now >= 500)
          web.dom.window.document.body.innerHTML = '<i id="a"></i>'
        return await answer(step)
      }
      await waitForCss(web, '#a')
      expect(web.clock.now).equals(500)
    })

    it('resolves visible for a drawn element and hidden for a missing or undrawn one', async function () {
      const cases: Array<[string, number, number, boolean]> = [
        ['visible', 10, 10, true],
        ['hidden', 10, 10, false],
        ['collapse', 10, 10, false],
        ['visible', 0, 10, false],
        ['visible', 10, 0, false]
      ]
      for (const [visibility, width, height, drawn] of cases) {
        const web = fakeWeb(`<i id="a" style="visibility: ${visibility}"></i>`)
        const node = web.dom.window.document.getElementById('a')!
        const rect: Partial<DOMRect> = { x: 0, y: 0, width, height }
        node.getBoundingClientRect = () => rect as DOMRect
        const name = `${visibility} ${width}x${height}`
        for (const read of [web, here(web)]) {
          const seen = await thrown(
            waitForCss(read, '#a', { visible: true, timeout: 500 })
          )
          const unseen = await thrown(
            waitForCss(read, '#a', { hidden: true, timeout: 500 })
          )
          expect(seen === undefined, name).equals(drawn)
          expect(unseen === undefined, name).equals(!drawn)
          await waitForCss(read, '#a')
        }
      }
      await waitForCss(fakeWeb(''), '#missing', { hidden: true })
      await waitForCss(here(fakeWeb('')), '#missing', { hidden: true })
    })

    it('rejects with a WaitTimeout at its deadline, after at most 1 + timeout / 250 reads', async function () {
      const web = fakeWeb('')
      const error = await thrown(waitForCss(web, '#a', { timeout: 1000 }))
      expect(isWaitTimeout(error)).equals(true)
      expect(String(error)).contains('was not true within 1000 ms')
      expect(web.clock.now).equals(1000)
      const reads = web.calls.filter(([name]) => name === 'evalBrowserScript')
      expect(reads.length).at.most(1 + 1000 / 250)

      const late = fakeWeb('')
      await thrown(waitForCss(late, '#a'))
      expect(late.clock.now).equals(30000)
    })
  })

  it('exists answers whether an element matches now', async function () {
    const web = fakeWeb('<i id="a"></i>')
    expect(await exists(web, '#a')).equals(true)
    expect(await exists(web, '#b')).equals(false)
    expect(await exists(here(web), '#a')).equals(true)
  })

  it('expression answers a value, and null for undefined', async function () {
    const web = fakeWeb('<p>1</p><p>2</p>')
    expect(
      await expression(
        web,
        '({ count: document.querySelectorAll("p").length })'
      )
    ).deep.equals({ count: 2 })
    expect(await expression(web, 'window.nothingHere')).equals(null)
  })

  it('expression gives up on a page that never answers, naming its bound', async function () {
    const web = fakeWeb('')
    const bounds: unknown[] = []
    web.m.evalBrowserScript = async (step: { timeout?: number }) => {
      bounds.push(step.timeout)
      return await new Promise(() => {})
    }
    const error = await thrown(expression(web, '1', 20))
    expect(error.message).contains('the page did not answer within 20 ms')
    expect(isAssertion(error)).equals(false)
    expect(bounds).deep.equals([20])
  })

  it('waitForExpression resolves once the expression is truthy, and rejects with a WaitTimeout when it never is', async function () {
    const web = fakeWeb('<p>1</p>')
    const answer = web.m.evalBrowserScript
    web.m.evalBrowserScript = async (step: { script: string }) => {
      if (web.clock.now >= 500)
        web.dom.window.document.body.innerHTML = '<p>1</p><p>2</p>'
      return await answer(step)
    }
    await waitForExpression(web, 'document.querySelectorAll("p").length === 2')
    expect(web.clock.now).equals(500)

    const never = fakeWeb('')
    const error = await thrown(
      waitForExpression(never, 'document.title === "x"', { timeout: 1000 })
    )
    expect(isWaitTimeout(error)).equals(true)
    expect(error.lastError).equals(undefined)
    expect(String(error)).contains('document.title === "x"')
    expect(never.clock.now).equals(1000)
  })

  it('a broken expression read throws expression: …, the test breaking', async function () {
    const web = fakeWeb('')
    web.m.evalBrowserScript = async () => {
      throw Object.assign(new Error('Execution context was destroyed'), {
        name: 'MasonError',
        code: 'COMMAND_FAILED'
      })
    }
    const error = await thrown(expression(web, 'window.counters'))
    expect(error.message).equals('expression: Execution context was destroyed')
    expect(isAssertion(error)).equals(false)
    expect(brokenRead('cookies', 'gone').message).equals('cookies: gone')
  })

  it('settingsScreens re-exports the same readers, so no account spec changes', function () {
    expect(settingsScreens.waitForCss).equals(waitForCss)
    expect(settingsScreens.exists).equals(exists)
    expect(settingsScreens.expression).equals(expression)
  })
})
