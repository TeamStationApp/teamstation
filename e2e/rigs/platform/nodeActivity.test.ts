import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isAssertion } from '../../core/result'
import { fakeNetwork } from '../scoring/fakeNetwork'
import {
  type FakeWeb,
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import {
  bodyText,
  drawnLabels,
  fillField,
  location,
  loginsRead,
  titleInHeader,
  waitForCss,
  waitForLocation,
  waitForRows,
  waitForText
} from './nodeActivity'

const URL_OF_TAB = 'https://stack.example.test/node/users?tab=sessions'

/** Runs `check` as Mason runs a read, and once in Node so coverage counts it. */
async function both(
  html: string,
  check: (web: MeshSession) => Promise<void>,
  prepare: (web: FakeWeb) => void = () => undefined
): Promise<void> {
  for (const how of [(web: FakeWeb) => web, here]) {
    const web = fakeWeb(html, URL_OF_TAB)
    prepare(web)
    await check(meshSession(how(web)))
  }
}

/** What `wait` rejected with. */
async function failure(wait: Promise<unknown>): Promise<Error> {
  return await wait.then(
    () => new Error('it did not fail'),
    (error: unknown) => error as Error
  )
}

describe('the node activity rig', function () {
  it('reads where the page is, and waits for it', async function () {
    await both('', async web => {
      expect(await location(web)).deep.equals({
        pathname: '/node/users',
        search: '?tab=sessions'
      })
      await waitForLocation(web, at => at.pathname === '/node/users', 'users')
      const error = await failure(
        waitForLocation(web, at => at.pathname === '/', 'Home opens', 1)
      )
      expect(isAssertion(error)).equals(true)
      expect(String(error)).contains('Home opens (at /node/users?tab=sessions)')
    })
  })

  it('reads the text the page shows, and waits for it', async function () {
    await both('<p>Tim Raines</p>', async web => {
      expect(await bodyText(web)).equals('Tim Raines')
      await waitForText(web, 'Raines')
      expect(isAssertion(await failure(waitForText(web, 'Retry', 1)))).equals(
        true
      )
    })
  })

  it('waits for an element: a missing one is a failed check', async function () {
    await both('<input aria-label="Name">', async web => {
      await waitForCss(web, 'input[aria-label="Name"]')
      const error = await failure(waitForCss(web, '#gone', 1))
      expect(isAssertion(error)).equals(true)
      expect(String(error)).contains('#gone is on the page')
    })
  })

  it('waits for an element drawn later', async function () {
    const web = meshSession(fakeWeb(''))
    setTimeout(() => {
      web.dom.window.document.body.innerHTML = '<i id="late"></i>'
    }, 50)
    await waitForCss(web, '#late', 5_000)
  })

  it('a wait whose last read threw is the test breaking, not a failed check', async function () {
    const web = meshSession(fakeWeb('<i id="a"></i>'))
    web.m.evalBrowserScript = async () => {
      throw new Error('the page is gone')
    }
    const error = await failure(waitForCss(web, '#a', 1))
    expect(isAssertion(error)).equals(false)
    expect(String(error)).contains('web.evaluate: the page is gone')
  })

  it('fills a field, erasing what it held first', async function () {
    const steps = async (html: string): Promise<unknown[]> => {
      const all: unknown[] = []
      await both(
        html,
        async web => {
          web.m.eraseText = async (value: unknown) => {
            web.calls.push(['eraseText', value])
          }
          await fillField(web, 'Find a person', 'raines')
          all.push(web.calls.filter(([name]) => name !== 'evalBrowserScript'))
        },
        web => {
          web.dom.window.HTMLElement.prototype.scrollIntoView = () => undefined
        }
      )
      return all
    }
    const css =
      'input[aria-label="Find a person"], textarea[aria-label="Find a person"]'
    const tapped = ['tapOn', { css, timeout: 15_000 }]
    const typed = ['inputText', { text: 'raines' }]
    const erased = [tapped, ['eraseText', { characters: 8 }], typed]
    expect(
      await steps('<input aria-label="Find a person" value="Tim">')
    ).deep.equals([erased, erased])
    // An empty field, and one gone by the read, have nothing to erase.
    for (const html of ['<input aria-label="Find a person">', ''])
      expect(await steps(html)).deep.equals([
        [tapped, typed],
        [tapped, typed]
      ])
  })

  it('reads the labels of the rows drawn', async function () {
    const rows =
      '<div aria-label="Login time 1"></div><div aria-label="Login time 2"></div><div aria-label="Session start 1"></div>'
    await both(rows, async web => {
      const logins = ['Login time 1', 'Login time 2']
      expect(await drawnLabels(web, 'Login time')).deep.equals(logins)
      expect(await waitForRows(web, 'Login time')).deep.equals(logins)
      expect(await drawnLabels(web, 'Account')).deep.equals([])
    })
  })

  it('knows a title in the header from one below it, faded or missing', async function () {
    const drawnAt =
      (top: number, height = 20) =>
      (web: FakeWeb): void => {
        web.dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
          ({ top, height, bottom: top + height }) as unknown as DOMRect
      }
    const page = (opacity: number): string =>
      `<style>* { opacity: 1 }</style><section style="opacity: ${opacity}"><div>User Management</div></section>`
    const cases: Array<[string, string, (web: FakeWeb) => void, boolean]> = [
      ['in the header', page(1), drawnAt(30), true],
      ['below the header', page(1), drawnAt(200), false],
      ['above the window', page(1), drawnAt(-30), false],
      ['with no height', page(1), drawnAt(30, 0), false],
      ['in a faded parent', page(0.2), drawnAt(30), false],
      ['missing', '<div>Node administration</div>', drawnAt(30), false]
    ]
    for (const [name, html, prepare, expected] of cases)
      await both(
        html,
        async web => {
          expect(await titleInHeader(web, 'User Management'), name).equals(
            expected
          )
        },
        prepare
      )
  })

  it('counts every login the page has read, and not a page still on its way', async function () {
    const net = fakeNetwork()
    const logins = 'https://stack.example.test/api/v1/node/logins'
    const page = (...ids: string[]): string =>
      JSON.stringify({ items: ids.map(id => ({ id })) })
    expect(await loginsRead(net)).deep.equals([])
    net.send('GET', `${logins}?limit=2`).answer(200, page('a', 'b'))
    net.send('GET', `${logins}?cursor=0`).answer(500, '{}')
    const last = net.send('GET', `${logins}?cursor=1`)
    expect(await loginsRead(net)).deep.equals(['a', 'b'])
    last.answer(200, page('c'))
    expect(await loginsRead(net)).deep.equals(['a', 'b', 'c'])
    net.send('GET', `${logins}?cursor=2`).answer(200, '{}')
    expect(await loginsRead(net)).deep.equals(['a', 'b', 'c'])
  })
})
