import { expect } from 'chai'
import { JSDOM } from 'jsdom'

import { paneScript, rosterPane } from './rosterPane'

describe('the roster editor’s pane in a scenario', function () {
  const drawn = (selected: string, leaving: boolean): boolean =>
    new JSDOM(
      `<div role="tab" aria-label="Lineup" aria-selected="${selected}"></div>
      <div data-testid="Roster pane" aria-hidden="${leaving}"></div>`,
      { runScripts: 'outside-only' }
    ).window.eval(paneScript('Lineup')) as boolean

  it('is there once its tab is chosen and the old one has gone', function () {
    expect(drawn('false', false)).equals(false)
    expect(drawn('true', true)).equals(false)
    expect(drawn('true', false)).equals(true)
  })

  it('is waited for on the page', async function () {
    const asked: unknown[] = []
    const page: any = {
      waitForFunction: async (...args: unknown[]) => asked.push(args)
    }
    await rosterPane(page, 'Away Team', 50)
    expect(asked).deep.equals([[paneScript('Away Team'), { timeout: 50 }]])
  })
})
