import { expect } from 'chai'
import { describe, it } from 'mocha'

import { motionPage } from './motionPage'

/** A browser that runs a step's script here, and answers `data` instead when given. */
const browser = (data?: unknown): Parameters<typeof motionPage>[0] => ({
  evalBrowserScript: async ({ script }: { script: string }) => ({
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    data: data ?? (new Function(script)() as unknown)
  })
})

describe('the motion check’s page of a Mason browser', function () {
  it('answers what a script is, null for one with no value', async function () {
    const page = motionPage(browser())
    expect(await page.evaluate('({ a: [1, 2] })')).deep.equals({ a: [1, 2] })
    expect(await page.evaluate('undefined')).equals(null)
  })

  it('says what the page answered when that is no script’s value', async function () {
    let error: unknown
    await motionPage(browser(7))
      .evaluate('1')
      .catch((caught: unknown) => {
        error = caught
      })
    expect(String(error)).includes('The page answered 7')
  })
})
