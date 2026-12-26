import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { APP_FETCH, appFetchThroughWindow } from './appFetch'

/** A page whose React tree is `tree`, under the body's first element. */
function pageOf(tree: unknown): {
  evaluate: (script: string) => Promise<unknown>
  window: { fetch: (...args: unknown[]) => unknown }
} {
  const window = { fetch: (): unknown => 'built with' }
  const host = { __reactContainer$x: { stateNode: { current: tree } } }
  const body = { querySelectorAll: () => [{}, host] }
  return {
    window,
    evaluate: async script =>
      runInNewContext(script, { document: { body }, window })
  }
}

describe("sending the app's requests through the page's own fetch", function () {
  it('finds the client wherever a component is given it, and follows a later stand-in', async function () {
    const client = { doFetch: (): unknown => 'kept' }
    const page = pageOf({
      memoizedProps: null,
      child: {
        memoizedProps: { client: 'no client', value: 3 },
        sibling: { memoizedProps: 'text', child: { memoizedProps: { client } } }
      }
    })
    await appFetchThroughWindow(page)
    page.window.fetch = (...args) => ['stood in', ...args]
    expect((client.doFetch as any)('/a', { method: 'POST' })).deep.equals([
      'stood in',
      '/a',
      { method: 'POST' }
    ])
  })

  it('takes a client a context provides', async function () {
    const client = { doFetch: (): unknown => 'kept' }
    const page = pageOf({ memoizedProps: { value: client } })
    expect(await page.evaluate(APP_FETCH)).equals(true)
    expect(client.doFetch()).equals('built with')
  })

  it('waits for the app to be drawn, and fails when no client comes', async function () {
    const answers = [false, true]
    let asked = 0
    await appFetchThroughWindow({
      evaluate: async () => answers[asked++]
    })
    expect(asked).equals(2)
    const error = await appFetchThroughWindow(pageOf(null), 0).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(String(error)).includes('holds no API client')
  })
})
