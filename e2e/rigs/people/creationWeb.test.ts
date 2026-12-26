import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../core/spec'
import {
  type FakeWeb,
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import {
  CREATION_CLOCK,
  type CreationPage,
  DESKTOP,
  openPage,
  STAND_IN_CITY
} from './creationWeb'

const ORIGIN = 'https://stack.example.test'
const ADDRESS = `${ORIGIN}/notifications/inv_1?from=home#top`

/** How often the rig's `until` reads the page, in ms. */
const STEP_MS = 200

interface Opened {
  fake: FakeWeb
  session: MeshSession
  page: CreationPage
  /** What the rig asked of its context, in order. */
  asked: unknown[][]
}

/**
 * A `CreationPage` over a mesh browser's session on `html`, whose `page`
 * throws. With `inNode`, the functions sent to the page run in Node.
 */
async function opened(
  html: string,
  options: {
    role?: string
    emulation?: Parameters<typeof openPage>[2]
    inNode?: boolean
  } = {}
): Promise<Opened> {
  const fake = fakeWeb(html, ADDRESS)
  // JSDOM lays nothing out: every element of these pages has a box.
  Object.defineProperty(
    fake.dom.window.HTMLElement.prototype,
    'getClientRects',
    { value: () => [{}] }
  )
  fake.m.eraseText = async (value: { characters: number }) => {
    fake.calls.push(['eraseText', value])
    for (const input of fake.dom.window.document.querySelectorAll('input'))
      input.value = ''
  }
  const session = meshSession(options.inNode === true ? here(fake) : fake)
  const asked: unknown[][] = []
  const ctx = {
    stack: {
      origin: `${ORIGIN}/`,
      control: {
        rateLimits: async (body: unknown) => {
          asked.push(['rateLimits', body])
        }
      }
    },
    browser: async (...args: unknown[]) => {
      asked.push(['browser', ...args])
      return session
    },
    signIn: async (role: string, m: unknown) => {
      asked.push(['signIn', role, m === fake.m])
    }
  } as unknown as HarnessContext
  const page = await openPage(ctx, options.role ?? null, options.emulation)
  return { fake, session, page, asked }
}

/** The Mason steps named `name` that `fake` recorded, by their argument. */
function steps(fake: FakeWeb, name: string): unknown[] {
  return fake.calls.filter(([step]) => step === name).map(([, value]) => value)
}

/** Runs `act` when the rig taps `css`. */
function onTap(fake: FakeWeb, css: string, act: () => void): void {
  const tapOn = fake.m.tapOn
  fake.m.tapOn = async (value: { css?: string }) => {
    await tapOn(value)
    if (value.css === css) act()
  }
}

/** Runs `run` on a clock that moves only when the rig's `until` sleeps. */
async function hurried<T>(run: () => Promise<T>): Promise<T> {
  const realTimeout = globalThis.setTimeout
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    if (ms !== STEP_MS) return realTimeout(fn, ms)
    now += STEP_MS
    return realTimeout(fn, 0)
  }) as unknown as typeof setTimeout
  try {
    return await run()
  } finally {
    globalThis.setTimeout = realTimeout
    Date.now = realNow
  }
}

/** The message `step`, called with `args`, fails its check with. */
async function failure<A extends unknown[]>(
  step: (...args: A) => Promise<unknown>,
  ...args: A
): Promise<string> {
  try {
    await hurried(async () => await step(...args))
  } catch (error) {
    expect((error as Error).name).equals('AssertionError')
    return (error as Error).message
  }
  return expect.fail('it did not fail')
}

const button = (label: string): string =>
  `<div role="button" aria-label="${label}"></div>`

describe('the creation web rig', function () {
  it('opens a desktop browser with the emulation asked for, signed out', async function () {
    const emulation = { clock: CREATION_CLOCK }
    const { fake, session, page, asked } = await opened('', { emulation })
    expect(asked).deep.equals([['browser', DESKTOP, emulation]])
    expect(page.web).equals(session)
    expect(steps(fake, 'openLink')).deep.equals([{ link: `${ORIGIN}/` }])
    expect(() => session.page).to.throw()
    await page.close()
    expect(steps(fake, 'close')).length(1)
  })

  it('signs in as the role, then waits for Home', async function () {
    const { asked } = await opened('<h1>Your Home</h1>', {
      role: 'leagueAdmin'
    })
    expect(asked.map(([name]) => name)).deep.equals([
      'browser',
      'rateLimits',
      'signIn'
    ])
    expect(asked[2]).deep.equals(['signIn', 'leagueAdmin', true])
  })

  for (const inNode of [false, true]) {
    const where = inNode ? 'in Node' : 'through evalBrowserScript'

    it(`reads the page's text ${where}`, async function () {
      const { page } = await opened('<p>Pending</p>', { inNode })
      await page.text('pending')
      await page.lacks('Declined')
      await page.textGone('Declined')
      expect(await failure(page.lacks, 'Pending')).equals(
        'The page still shows "Pending"'
      )
      expect(await failure(page.text, 'Declined')).contains(
        'the page to show "Declined"'
      )
      expect(await failure(page.textGone, 'Pending')).equals(
        'Timed out waiting for the page to stop showing "Pending"'
      )
    })

    it(`presses a control by its label or its text ${where}`, async function () {
      const { fake, page } = await opened(
        `${button('Save')}<div role="tab">Teams</div>` +
          `<div aria-hidden="true">${button('Covered')}</div>` +
          '<div role="button" aria-label="Send" aria-disabled="true"></div>' +
          `${button('Accept')}<div data-scene-role="top">${button('Accept')}</div>`,
        { inNode }
      )
      await page.press('Save')
      await page.press('Teams', 'tab')
      await page.press('Accept')
      expect(steps(fake, 'tapOn')).deep.equals([
        { css: '[role="button"][aria-label="Save"]' },
        { role: 'tab', text: 'Teams' },
        {
          css: '[data-scene-role="top"] [role="button"][aria-label="Accept"]'
        }
      ])
      for (const label of ['Covered', 'Send', 'Missing'])
        expect(await failure(page.press, label)).equals(
          `Timed out waiting for button "${label}"`
        )
      expect(steps(fake, 'tapOn')).length(3)
    })

    it(`replaces what the visible field holds ${where}`, async function () {
      const { fake, page } = await opened(
        '<input aria-label="Name" value="covered" style="visibility: hidden">' +
          '<div aria-hidden="true"><input aria-label="Name" value="behind"></div>' +
          '<input aria-label="Name" id="shown" value="Old">',
        { inNode }
      )
      const shown =
        fake.dom.window.document.querySelector<HTMLInputElement>('#shown')
      fake.m.inputText = async (value: { text: string }) => {
        fake.calls.push(['inputText', value])
        shown!.value += value.text
      }
      await page.fill('Name', 'New')
      expect(shown!.value).equals('New')
      // Two more than "Old" holds: the value read is the visible field's.
      expect(steps(fake, 'eraseText')).deep.equals([{ characters: 5 }])
      expect(steps(fake, 'inputText')).deep.equals([
        { text: 'New', css: ':is(input, textarea)[aria-label="Name"]' }
      ])
    })

    it(`says what a field holds and where the focus is when typing fails ${where}`, async function () {
      const { fake, page } = await opened(
        `<input aria-label="City">${button('Save')}`,
        { inNode }
      )
      fake.m.inputText = async () => undefined
      expect(await failure(page.fill, 'City', 'spr')).contains(
        'it holds "", and the focus is on BODY "null"'
      )
      expect(await failure(page.fill, 'Missing', 'spr')).equals(
        'Timed out waiting for the field "Missing"'
      )
    })

    it(`turns a switch on ${where}`, async function () {
      const { fake, page } = await opened(
        '<input type="checkbox" aria-label="Public">',
        { inNode }
      )
      const box =
        fake.dom.window.document.querySelector<HTMLInputElement>('input')
      onTap(fake, 'input[aria-label="Public"]', () => {
        box!.checked = true
      })
      await page.toggle('Public')
      expect(steps(fake, 'tapOn')).deep.equals([
        { css: 'input[aria-label="Public"]' }
      ])
    })

    it(`taps a switch's label when its box stays off ${where}`, async function () {
      const { fake, page } = await opened(
        '<input type="checkbox" aria-label="Public">',
        { inNode }
      )
      expect(await failure(page.toggle, 'Public')).equals(
        'Timed out waiting for "Public" to be on'
      )
      expect(steps(fake, 'tapOn')).deep.equals([
        { css: 'input[aria-label="Public"]' },
        { text: 'Public' }
      ])
    })

    it(`waits for an element to be there and to go ${where}`, async function () {
      const { page } = await opened(
        '<div id="drawn"></div><div id="undrawn" style="display: none"></div>',
        { inNode }
      )
      await page.present('#drawn')
      await page.present('#undrawn')
      await page.gone('#missing')
      expect(await failure(page.present, '#missing')).equals(
        'Timed out waiting for an element matching #missing'
      )
      // Still in the page, so not gone, drawn or not.
      for (const css of ['#drawn', '#undrawn'])
        expect(await failure(page.gone, css)).equals(
          `Timed out waiting for no element matching ${css}`
        )
    })

    it(`picks a schedule row's date and time ${where}`, async function () {
      const { fake, page } = await opened(
        `<div data-scene-role="top">${[
          'Date: 2026-10-06',
          'Time: 7:00 PM',
          'Next month',
          'Previous month',
          'Choose 2026-11-03',
          'Choose 2026-09-03',
          'Use date',
          'Hour 01',
          'Minute 30',
          'Period PM',
          'Use time'
        ]
          .map(button)
          .join('')}</div>`,
        { inNode }
      )
      const top = (label: string): string =>
        `[data-scene-role="top"] [role="button"][aria-label="${label}"]`
      const [date, time] = [
        ...fake.dom.window.document.querySelectorAll('[role="button"]')
      ]
      let next = '2026-11-03'
      onTap(fake, top('Use date'), () => {
        date.setAttribute('aria-label', `Date: ${next}`)
      })
      onTap(fake, top('Use time'), () => {
        time.setAttribute('aria-label', 'Time: 1:30 PM')
      })
      await page.chooseDate('Date', next)
      next = '2026-09-03'
      await page.chooseDate('Date', next)
      await page.chooseTime('Time', '13:30')
      expect(steps(fake, 'tapOn')).deep.equals(
        [
          'Date: 2026-10-06',
          'Next month',
          'Choose 2026-11-03',
          'Use date',
          'Date: 2026-11-03',
          'Previous month',
          'Previous month',
          'Choose 2026-09-03',
          'Use date',
          'Time: 7:00 PM',
          'Hour 01',
          'Minute 30',
          'Period PM',
          'Use time'
        ].map(label => ({ css: top(label) }))
      )
      expect(await failure(page.chooseDate, 'Ends', next)).equals(
        'Timed out waiting for the schedule row Ends'
      )
    })

    it(`picks the stand-in's city from a location row ${where}`, async function () {
      const { fake, page } = await opened(
        '<div role="button"></div><div role="button">Location not set</div>' +
          `<input aria-label="City">${button(`Choose ${STAND_IN_CITY.choice}`)}` +
          `${button('Save')}<p>${STAND_IN_CITY.city}</p>`,
        { inNode }
      )
      await page.chooseLocation('Location')
      expect(steps(fake, 'tapOn')).deep.equals([
        { role: 'button', text: 'Location not set' },
        { css: ':is(input, textarea)[aria-label="City"]' },
        {
          css: `[role="button"][aria-label="Choose ${STAND_IN_CITY.choice}"]`
        },
        { css: '[role="button"][aria-label="Save"]' }
      ])
      expect(await failure(page.chooseLocation, 'Nowhere')).equals(
        'Timed out waiting for a location row "Nowhere…"'
      )
    })
  }

  it('waits for a scene to finish coming in before it presses', async function () {
    const { fake, page } = await opened(
      `<div data-scene-role="incoming">${button('Save')}</div>`
    )
    expect(await failure(page.press, 'Save')).equals(
      'Timed out waiting for button "Save"'
    )
    fake.dom.window.document
      .querySelector('[data-scene-role]')!
      .setAttribute('data-scene-role', 'top')
    await page.press('Save')
    expect(steps(fake, 'tapOn')).length(1)
  })

  it('reads the page every 200 ms for 20 s, at most 101 times', async function () {
    const { fake, page } = await opened('')
    await failure(page.present, '#missing')
    expect(steps(fake, 'evalBrowserScript')).length(101)
    await failure(page.present, '#missing', 1000)
    expect(steps(fake, 'evalBrowserScript')).length(107)
  })

  it('reads again after a read that throws, and goes on when a later read answers', async function () {
    const { fake, page } = await opened('<div id="a"></div>')
    const evalBrowserScript = fake.m.evalBrowserScript
    let reads = 0
    fake.m.evalBrowserScript = async (value: { script: string }) => {
      reads += 1
      if (reads === 1) throw new Error('the page is navigating')
      return await evalBrowserScript(value)
    }
    await hurried(async () => {
      await page.present('#a')
    })
    expect(reads).equals(2)
  })

  it('passes on a read that throws until the deadline, as the test breaking', async function () {
    const { fake, page } = await opened('')
    let reads = 0
    fake.m.evalBrowserScript = async () => {
      reads += 1
      throw new Error('the browser is gone')
    }
    const error = await hurried(
      async () =>
        await page.present('#a').then(
          () => undefined,
          (thrown: unknown) => thrown as Error
        )
    )
    expect(error?.name).equals('Error')
    expect(error?.message).contains('the browser is gone')
    expect(reads).equals(101)
  })

  it('passes on a field read that keeps throwing after typing, as the test breaking, not as a failed check', async function () {
    const { fake, page } = await opened('<input aria-label="City">')
    const evalBrowserScript = fake.m.evalBrowserScript
    let broken = false
    fake.m.inputText = async () => {
      broken = true
    }
    fake.m.evalBrowserScript = async (value: { script: string }) => {
      if (broken) throw new Error('the field read broke')
      return await evalBrowserScript(value)
    }
    const error = await hurried(
      async () =>
        await page.fill('City', 'spr').then(
          () => undefined,
          (thrown: unknown) => thrown as Error
        )
    )
    expect(error?.name).equals('Error')
    expect(error?.message).contains('the field read broke')
  })

  it("reads the page's address, its id and its path", async function () {
    const { fake, page } = await opened('')
    expect(await page.url()).equals(ADDRESS)
    expect(await page.pathId()).equals('inv_1')
    await page.waitPath(path => path === '/notifications/inv_1', 'the request')
    fake.dom.window.history.pushState(null, '', '/groups/team/tea_2')
    await page.waitPath(path => path.endsWith('/tea_2'), 'the team')
    expect(await page.pathId()).equals('tea_2')
    expect(
      await failure(
        page.waitPath,
        path => path === '/nowhere',
        'the page to move'
      )
    ).equals('Timed out waiting for the page to move')
  })

  it('opens the address it is on again', async function () {
    const { fake, page } = await opened('')
    await page.reload()
    expect(steps(fake, 'openLink')).deep.equals([
      { link: `${ORIGIN}/` },
      { link: `${ORIGIN}/notifications/inv_1?from=home` }
    ])
  })

  it('opens Notifications from the sidebar', async function () {
    const { fake, page } = await opened(
      '<nav data-testid="navigation-sidebar"><a aria-label="Notifications, 1 new"></a></nav>'
    )
    await page.openNotifications()
    expect(steps(fake, 'tapOn')).deep.equals([
      {
        css: '[data-testid="navigation-sidebar"] [aria-label^="Notifications"]'
      }
    ])
  })
})
