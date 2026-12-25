import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import type { HarnessContext } from '../../core/spec'
import {
  type FakeWeb,
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import { wheelLabels } from './namePrivacyLogic'
import {
  PHONE_WINDOW,
  type PrivacyWeb,
  type RolePage,
  withPrivacyWeb
} from './namePrivacyWeb'

const ORIGIN = 'https://stack.example.test'

/** What a scenario asked of its fake harness. */
interface Asked {
  browsers: unknown[][]
  signedIn: string[]
  checkpoints: unknown[][]
  sessions: MeshSession[]
}

/** Runs `run` over `web`: every browser it asks for is a mesh browser on it. */
async function privacy(
  web: FakeWeb,
  run: (privacyWeb: PrivacyWeb) => Promise<void>
): Promise<Asked> {
  const asked: Asked = {
    browsers: [],
    signedIn: [],
    checkpoints: [],
    sessions: []
  }
  web.m.waitForAnimationToEnd = async () => {
    web.calls.push(['waitForAnimationToEnd', undefined])
  }
  const ctx = {
    stack: { origin: `${ORIGIN}/` },
    fixture: async () => ({ world: 'name-privacy', ids: {}, accounts: {} }),
    browser: async (...args: unknown[]) => {
      asked.browsers.push(args)
      const session = meshSession(web, 'people/name-privacy/fake')
      asked.sessions.push(session)
      return session
    },
    signIn: async (role: string) => {
      asked.signedIn.push(role)
    },
    checkpoint: async (...args: unknown[]) => {
      asked.checkpoints.push(args)
    }
  } as unknown as HarnessContext
  await withPrivacyWeb(ctx, run)
  return asked
}

/** What `act` throws on the coach's page over `web`. */
async function thrownBy(
  web: FakeWeb,
  act: (page: RolePage) => Promise<void>
): Promise<unknown> {
  let thrown: unknown
  await privacy(web, async privacyWeb => {
    const coach = await privacyWeb.as('coach')
    thrown = await act(coach).then(
      () => undefined,
      (error: unknown) => error
    )
  })
  return thrown
}

/** Makes every read of the page from now on throw, as a page gone away does. */
function breakReads(web: FakeWeb): void {
  web.m.evalBrowserScript = async () => {
    throw new Error('the page went away')
  }
}

/** Expects `error` to be the wait itself, ended by a read that threw. */
function expectBroken(error: unknown): void {
  expect(isWaitTimeout(error)).equals(true)
  expect(String(error)).contains('the page went away')
}

const STOP = 1
const SHEET = `<div id="sheet"><p>Show players as</p><i aria-label="Show players as: ${wheelLabels()[STOP]}"></i></div>`

/** Closes the wheel's sheet when Use is tapped, as the settings page does. */
function closingOnUse(web: FakeWeb, onUse?: () => void): FakeWeb {
  web.m.tapOn = async (value: { text?: string }) => {
    web.calls.push(['tapOn', value])
    if (value.text !== 'Use') return
    if (onUse != null) onUse()
    else web.dom.window.document.getElementById('sheet')?.remove()
  }
  return web
}

describe('the name privacy web rig', function () {
  const { error: consoleError } = console
  let printed: unknown[][] = []

  beforeEach(function () {
    printed = []
    console.error = (...args: unknown[]) => {
      printed.push(args)
    }
  })

  afterEach(function () {
    console.error = consoleError
  })

  it('opens one phone-sized touch browser per role, signs it in, and closes it', async function () {
    const web = fakeWeb('<p>Alex Lee</p>')
    const asked = await privacy(web, async privacyWeb => {
      const coach = await privacyWeb.as('coach')
      expect(await privacyWeb.as('coach')).equals(coach)
      await privacyWeb.as('parent')
      await coach.open('/teams/t_1', 'Alex Lee')
      await coach.shot('roster', [{ text: 'Alex Lee' }])
    })
    expect(asked.browsers).deep.equals([
      [PHONE_WINDOW, { touch: PHONE_WINDOW }],
      [PHONE_WINDOW, { touch: PHONE_WINDOW }]
    ])
    expect(asked.signedIn).deep.equals(['coach', 'parent'])
    expect(
      web.calls
        .filter(([name]) => name === 'openLink')
        .map(([, value]) => value)
    ).deep.equals([
      { link: `${ORIGIN}/` },
      { link: `${ORIGIN}/` },
      { link: `${ORIGIN}/teams/t_1` }
    ])
    expect(asked.checkpoints).deep.equals([
      ['roster', { expect: [{ text: 'Alex Lee' }] }, web.m]
    ])
    expect(web.calls.filter(([name]) => name === 'close')).lengthOf(2)
    // The rig never took the page a mesh browser does not have.
    for (const session of asked.sessions) expect(() => session.page).to.throw()
  })

  it('reads the text shown, and opens the current address again', async function () {
    const address = `${ORIGIN}/games/g_1?tab=boxScore`
    for (const how of [(web: FakeWeb) => web, here]) {
      const web = fakeWeb('<p>1. Alex\n  Lee</p><p>Mookie B</p>', address)
      await privacy(how(web), async privacyWeb => {
        const coach = await privacyWeb.as('coach')
        await coach.contains('Mookie B')
        await coach.absent('Mookie Betts')
        await coach.batsFirst('Alex Lee')
        await coach.reload()
      })
      const links = web.calls.filter(([name]) => name === 'openLink')
      expect(links.at(-1)).deep.equals(['openLink', { link: address }])
    }
    expect(printed).deep.equals([])
  })

  it('fails absent when the text is on the page', async function () {
    const error = await thrownBy(fakeWeb('<p>Alex Lee</p>'), async page => {
      await page.absent('Alex Lee')
    })
    expect((error as Error).name).equals('AssertionError')
  })

  it('fails contains and batsFirst after 30 s, printing what the page shows', async function () {
    const waits: Array<[string, (page: RolePage) => Promise<void>]> = [
      [
        'Alex Lee',
        async page => {
          await page.contains('Alex Lee')
        }
      ],
      [
        '1. Alex Lee',
        async page => {
          await page.batsFirst('Alex Lee')
        }
      ]
    ]
    for (const [text, wait] of waits) {
      const web = fakeWeb('<p>2. Mookie B</p>')
      const error = await thrownBy(web, wait)
      expect((error as Error).name, text).equals('AssertionError')
      expect(String(error)).contains(`The page never showed "${text}"`)
      expect(web.clock.now).equals(30000)
      expect(printed.pop()).deep.equals(['Missing text', text, '2. Mookie B'])
    }
  })

  it('rethrows a contains or batsFirst whose last read threw', async function () {
    const waits: Array<(page: RolePage) => Promise<void>> = [
      async page => {
        await page.contains('Alex Lee')
      },
      async page => {
        await page.batsFirst('Alex Lee')
      }
    ]
    for (const wait of waits) {
      const web = fakeWeb('')
      breakReads(web)
      expectBroken(await thrownBy(web, wait))
    }
    expect(printed).deep.equals([])
  })

  it('chooses a stop on the wheel, and waits for its sheet to go', async function () {
    const html = `<p>Player Name Privacy</p><p>Saved</p>${SHEET}`
    for (const how of [(web: FakeWeb) => web, here]) {
      const web = closingOnUse(fakeWeb(html))
      await privacy(how(web), async privacyWeb => {
        const coach = await privacyWeb.as('coach')
        await coach.setOn('/groups/team/t_1/settings', 'Team', STOP, 'Saved')
      })
      expect(
        web.calls.filter(([name]) => name === 'tapOn').map(([, value]) => value)
      ).deep.equals([
        { css: '[aria-label^="Player Name Privacy, Team"]' },
        { css: `[data-testid="player-name-privacy-${STOP}"]` },
        { text: 'Use', role: 'button', timeout: 15000 }
      ])
    }
  })

  it('rejects a choice whose wheel does not reach the stop in 15 s', async function () {
    const web = closingOnUse(fakeWeb('<p>Show players as</p>'))
    const error = await thrownBy(web, async page => {
      await page.choose('Team', STOP)
    })
    expect(isWaitTimeout(error)).equals(true)
    expect(String(error)).contains('was not true within 15000 ms')
    expect(web.clock.now).equals(15000)
  })

  it('fails a choice whose sheet stays, at the check that it has gone', async function () {
    const web = closingOnUse(fakeWeb(SHEET), () => {})
    const error = await thrownBy(web, async page => {
      await page.choose('Team', STOP)
    })
    expect((error as Error).name).equals('AssertionError')
    expect(String(error)).contains("to not include 'Show players as'")
    expect(web.clock.now).equals(15000)
  })

  it('rethrows a choice whose wait for the sheet ended on a read that threw', async function () {
    const web = fakeWeb(SHEET)
    closingOnUse(web, () => {
      breakReads(web)
    })
    expectBroken(
      await thrownBy(web, async page => {
        await page.choose('Team', STOP)
      })
    )
  })
})
