import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { MasonPage } from '../../core/masonPage'
import { HarnessError } from '../../core/result'
import { type OfflineDevice, setOfflineMode } from './offlineMode'
import { stubGlobal } from './port/stubGlobal'

describe('setOfflineMode', function () {
  let restore = (): void => undefined

  afterEach(function () {
    restore()
  })

  /** A browser whose page's `fetch` is `answer`, run in this realm. */
  function browser(answer: () => Promise<unknown>): {
    steps: unknown[]
    m: OfflineDevice
    web: Pick<MasonPage, 'evaluate'>
  } {
    const steps: unknown[] = []
    restore = stubGlobal('fetch', async (path: string) => {
      steps.push(['fetch', path])
      return await answer()
    })
    return {
      steps,
      m: {
        setNetworkConditions: async conditions => steps.push(conditions),
        blockNetwork: async options => steps.push(options),
        clearNetworkMocks: async () => steps.push('clear')
      },
      web: { evaluate: async (fn: any, ...args: any[]) => await fn(...args) }
    }
  }

  it('blocks the API as well as going offline, sees a request refused, and undoes both', async function () {
    const { steps, m, web } = browser(async () => {
      throw new TypeError('Failed to fetch')
    })
    await setOfflineMode(m, web, true)
    await setOfflineMode(m, web, false)
    expect(steps).deep.equals([
      { patterns: ['/api/'] },
      { offline: true },
      ['fetch', '/api/v1/me'],
      'clear',
      { offline: false }
    ])
  })

  it('fails when the server still answers the page', async function () {
    const { m, web } = browser(async () => ({ status: 401 }))
    const error = await setOfflineMode(m, web, true).then(
      () => undefined,
      (caught: unknown) => caught
    )
    expect(error).instanceOf(HarnessError)
    expect(String(error)).includes('answered 401')
  })
})
