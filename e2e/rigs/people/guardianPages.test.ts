import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import { RESIZE_GAP } from '../../core/meshSession'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import {
  type FakeWeb,
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import {
  atPath,
  bodyText,
  cardColumn,
  fill,
  heldRows,
  loadedStills,
  NARROW,
  PHONE,
  pressRole,
  settle,
  shown,
  signedIn,
  signedOut,
  stillsLoaded,
  switchedOn,
  tabNames,
  tapReachable,
  timing,
  topButtons,
  topTab,
  topText,
  where
} from './guardianPages'

/** A mesh browser's session on `html`, with the steps `fakeWeb` leaves out. */
function mesh(html: string, url?: string): MeshSession {
  const web = fakeWeb(html, url)
  for (const step of ['scrollUntilVisible', 'waitForAnimationToEnd'])
    web.m[step] = async (value: unknown): Promise<undefined> => {
      web.calls.push([step, value])
      return undefined
    }
  return meshSession(web)
}

/** `session` with its page functions called here, in Node (`here`). */
function inNode(session: MeshSession): MeshSession {
  const { dom, calls, m, web, clock } = session
  return meshSession(here({ dom, calls, m, web, clock }))
}

/** Makes every read of `web`'s page throw. */
function breakReads(web: FakeWeb): void {
  web.m.evalBrowserScript = async () => {
    throw new Error('the page went away')
  }
}

/** The error `act` throws. */
async function thrown(act: () => Promise<unknown>): Promise<unknown> {
  try {
    await act()
  } catch (error) {
    return error
  }
  expect.fail('nothing was thrown')
}

/** Whether `error` is a wait that ran out on a page that answered. */
function ranOut(error: unknown): boolean {
  return isWaitTimeout(error) && error.lastError === undefined
}

/** Whether `error` is a wait whose last read of the page threw. */
function broke(error: unknown): boolean {
  return isWaitTimeout(error) && error.lastError !== undefined
}

/** What the steps named `name` were sent. */
function sent(web: FakeWeb, name: string): unknown[] {
  return web.calls.filter(([step]) => step === name).map(([, value]) => value)
}

/** Gives each element the box its `data-box` names: left, top, right, bottom. */
function drawBoxes(web: FakeWeb): void {
  web.dom.window.Element.prototype.getBoundingClientRect = function (
    this: Element
  ) {
    const [left, top, right, bottom] = String(
      this.getAttribute('data-box') ?? '0,0,0,0'
    )
      .split(',')
      .map(Number)
    const width = right - left
    const height = bottom - top
    return { left, top, right, bottom, width, height } as unknown as DOMRect
  }
}

/** Makes every picture on `web`'s page a loaded one, but those named `late`. */
function loadPictures(web: FakeWeb): void {
  const pictures = web.dom.window.HTMLImageElement.prototype
  Object.defineProperty(pictures, 'complete', { get: () => true })
  Object.defineProperty(pictures, 'naturalWidth', {
    get(this: HTMLImageElement) {
      return this.src.includes('late') ? 0 : 640
    }
  })
}

/** A run whose browsers are `session`, and what it asked of the harness. */
function run(session: MeshSession): { ctx: HarnessContext; asked: unknown[] } {
  const asked: unknown[] = []
  const ctx = {
    stack: {
      origin: 'https://stack.example.test/',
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
      asked.push(['signIn', role, m === session.m])
    }
  }
  return { ctx: ctx as unknown as HarnessContext, asked }
}

describe('the guardians world pages', function () {
  const realSleep = timing.sleep
  let slept: number[] = []

  beforeEach(function () {
    slept = []
    timing.sleep = async ms => {
      slept.push(ms)
    }
  })

  afterEach(function () {
    timing.sleep = realSleep
  })

  it('pauses for the time asked', async function () {
    const before = Date.now()
    await realSleep(20)
    expect(Date.now() - before).at.least(15)
  })

  it('opens a browser signed in or signed out, never reading its puppeteer page', async function () {
    const session = mesh('<p>Home</p>')
    const { ctx, asked } = run(session)
    expect(await signedIn(ctx, 'admin')).equals(session)
    expect(await signedIn(ctx, 'follower', NARROW, true)).equals(session)
    expect(await signedOut(ctx)).equals(session)
    expect(await signedOut(ctx, NARROW, true)).equals(session)
    const limits = [
      'rateLimits',
      { clear: ['password', 'passwordParameters', 'emailCode'] }
    ]
    expect(asked).deep.equals([
      limits,
      ['browser', PHONE, { observeNetwork: false }],
      ['signIn', 'admin', true],
      limits,
      ['browser', NARROW, { observeNetwork: true }],
      ['signIn', 'follower', true],
      ['browser', PHONE, { observeNetwork: false }],
      ['browser', NARROW, { observeNetwork: true }]
    ])
    expect(sent(session, 'openLink')).deep.equals([
      { link: 'https://stack.example.test/sign-in' },
      { link: 'https://stack.example.test/sign-in' },
      { link: 'https://stack.example.test/' },
      { link: 'https://stack.example.test/' }
    ])
    expect(slept).deep.equals([750, 750, 750, 750])
  })

  describe('settle', function () {
    it('waits until nothing says Loading, then pauses 750 ms', async function () {
      const session = mesh('<p>Loading</p>')
      const read = session.m.evalBrowserScript
      session.m.evalBrowserScript = async (value: { script: string }) => {
        if (session.clock.now >= 1000)
          session.dom.window.document.body.textContent = 'Roster'
        return await read(value)
      }
      await settle(session)
      expect(session.clock.now).equals(1000)
      expect(slept).deep.equals([750])
      await settle(inNode(session))
      expect(slept).deep.equals([750, 750])
    })

    it('goes on when the page still says Loading at 20 s', async function () {
      const session = mesh('<p>Loading</p>')
      await settle(session)
      expect(session.clock.now).equals(20000)
      expect(slept).deep.equals([750])
    })

    it('throws when its last read of the page threw', async function () {
      const session = mesh('<p>Roster</p>')
      breakReads(session)
      const error = await thrown(async () => {
        await settle(session)
      })
      expect(broke(error)).equals(true)
      expect(slept).deep.equals([])
    })
  })

  it('waits for shown text, and runs out as a failed check', async function () {
    const session = mesh('<p>Demo Hawks</p>')
    await shown(session, 'Demo Hawks')
    await shown(inNode(session), 'Demo Hawks')
    expect(session.clock.now).equals(0)
    const error = await thrown(async () => {
      await shown(session, 'Demo Comets')
    })
    expect(ranOut(error)).equals(true)
    expect(session.clock.now).equals(20000)
  })

  it('reads the whole page’s text, and the top screen’s', async function () {
    const session = mesh(
      '<div>Home</div><div data-scene-role="top">Roster</div>'
    )
    for (const web of [session, inNode(session)]) {
      expect(await bodyText(web)).equals('HomeRoster')
      expect(await topText(web)).equals('Roster')
    }
    expect(await topText(mesh('<p>Home</p>'))).equals('Home')
  })

  it('answers the address as a URL, and waits for its path', async function () {
    const session = mesh(
      '',
      'https://stack.example.test/players/usr_1?tab=teams'
    )
    const url = await where(session)
    expect(url).instanceOf(URL)
    expect(url.pathname).equals('/players/usr_1')
    expect(url.searchParams.get('tab')).equals('teams')
    await atPath(session, '/players/usr_1')
    await atPath(inNode(session), '/players/usr_1')
    const error = await thrown(async () => {
      await atPath(session, '/players')
    })
    expect(ranOut(error)).equals(true)
    expect(session.clock.now).equals(20000)
  })

  it('taps a tab of the top screen by its index there', async function () {
    const session = mesh(
      '<div role="tab">Videos</div><div data-scene-role="top"><div role="tab">Team</div><div role="tab" aria-label="Stats">bar_chart</div><div role="tab"> Videos </div></div>'
    )
    const css = '[data-scene-role="top"] [role="tab"]'
    await topTab(session, 'Videos')
    await topTab(inNode(session), 'Stats')
    expect(sent(session, 'tapOn')).deep.equals([
      { css, index: 2, timeout: 15000 },
      { css, index: 1, timeout: 15000 }
    ])
    expect(slept).deep.equals([750, 750])
    const error = await thrown(async () => {
      await topTab(session, 'Schedule')
    })
    expect(ranOut(error)).equals(true)
    expect(session.clock.now).equals(15000)
  })

  describe('fill', function () {
    const bare = '[aria-label="Jersey number"]:is(input, textarea)'
    const top = `[data-scene-role="top"] ${bare}`

    it('fills the top screen’s field, emptying it first with its Clear button', async function () {
      const session = mesh(
        '<input aria-label="Jersey number" value="3"><div data-scene-role="top"><input aria-label="Jersey number" value="7"></div>'
      )
      const [covered, field] =
        session.dom.window.document.querySelectorAll('input')
      session.m.tapOn = async (value: { text?: string }) => {
        session.calls.push(['tapOn', value])
        if (value.text === 'Clear Jersey number') field.value = ''
      }
      await fill(session, 'Jersey number', '17')
      expect(field.value).equals('17')
      await fill(inNode(session), 'Jersey number', '21')
      expect(field.value).equals('21')
      expect(covered.value).equals('3')
      expect(sent(session, 'tapOn').slice(0, 3)).deep.equals([
        { css: top, timeout: 10000 },
        { text: 'Clear Jersey number', role: 'button', timeout: 15000 },
        { css: top, timeout: 10000 }
      ])
      expect(sent(session, 'inputText')).deep.equals([
        { text: '17', css: top },
        { text: '21', css: top }
      ])
      expect(session.clock.now).equals(0)
    })

    it('fills a field outside the top screen once the top one never shows', async function () {
      const session = mesh('<input aria-label="Jersey number">')
      await fill(session, 'Jersey number', '17')
      expect(session.clock.now).equals(10000)
      expect(sent(session, 'tapOn')).deep.equals([
        { css: bare, timeout: 10000 }
      ])
      expect(sent(session, 'inputText')).deep.equals([
        { text: '17', css: bare }
      ])
    })

    it('throws when no field matches', async function () {
      const session = mesh('<p>Settings</p>')
      const error = await thrown(async () => {
        await fill(session, 'Jersey number', '17')
      })
      expect(isWaitTimeout(error)).equals(false)
      expect(String(error)).contains('No field at')
      expect(sent(session, 'inputText')).deep.equals([])
    })

    it('throws when its last read of the page threw', async function () {
      const session = mesh('<input aria-label="Jersey number">')
      breakReads(session)
      const error = await thrown(async () => {
        await fill(session, 'Jersey number', '17')
      })
      expect(broke(error)).equals(true)
      expect(sent(session, 'tapOn')).deep.equals([])
    })

    it('fails when the field never holds what was typed', async function () {
      const session = mesh(
        '<div data-scene-role="top"><input aria-label="Jersey number"></div>'
      )
      session.m.inputText = async () => undefined
      const error = await thrown(async () => {
        await fill(session, 'Jersey number', '17')
      })
      expect(ranOut(error)).equals(true)
      expect(session.clock.now).equals(10000)
    })
  })

  it('reads the Player tabs and the top screen’s buttons', async function () {
    const session = mesh(
      '<div role="button">Home</div><div data-scene-role="top"><div aria-label="Player sections"><div role="tab">Videos</div><div role="tab">Stats</div></div><div role="button">Follow</div><div role="button">Save</div></div>'
    )
    for (const web of [session, inNode(session)]) {
      expect(await tabNames(web)).deep.equals(['Videos', 'Stats'])
      expect(await topButtons(web)).deep.equals(['Follow', 'Save'])
    }
    expect(await topButtons(mesh('<div role="button">Home</div>'))).deep.equals(
      ['Home']
    )
  })

  const roles =
    '<div data-testid="role-team-coach"><b>Coach</b><i role="switch" aria-checked="true"></i></div>' +
    '<div data-testid="role-team-scorekeeper"><b>Scorekeeper</b><i role="switch" aria-checked="false"></i></div>' +
    '<div data-testid="role-team-member"><b>Member</b><i>Yes</i></div>' +
    '<div data-testid="role-team-none"><b>None</b></div>'

  it('reads what each role row offers', async function () {
    const session = mesh(roles)
    for (const web of [session, inNode(session)])
      expect(await heldRows(web, 'team')).deep.equals({
        coach: 'On',
        scorekeeper: 'Off',
        member: 'Yes',
        none: ''
      })
    expect(await heldRows(session, 'league')).deep.equals({})
  })

  it('waits for a role’s switch to read on', async function () {
    const session = mesh(roles)
    await switchedOn(session, 'role-team-coach')
    await switchedOn(inNode(session), 'role-team-coach')
    for (const id of ['role-team-scorekeeper', 'role-team-admin']) {
      const from = session.clock.now
      const error = await thrown(async () => {
        await switchedOn(session, id)
      })
      expect(ranOut(error), id).equals(true)
      expect(session.clock.now - from, id).equals(15000)
    }
  })

  it('presses a role’s switch, and confirms only a removal', async function () {
    const session = mesh(roles)
    const css = (role: string): string =>
      `[data-testid="role-team-${role}"] [role="switch"]`
    const confirm = { css: '[aria-label="Confirm removal"]', timeout: 15000 }
    await pressRole(session, 'team', 'coach')
    await pressRole(inNode(session), 'team', 'scorekeeper')
    expect(sent(session, 'tapOn')).deep.equals([
      { css: css('coach'), timeout: 15000 },
      confirm,
      { css: css('scorekeeper'), timeout: 15000 }
    ])
    const error = await thrown(async () => {
      await pressRole(session, 'team', 'admin')
    })
    expect(String(error)).contains('No switch at')
    expect(sent(session, 'tapOn')).has.length(3)
  })

  describe('cardColumn', function () {
    /** A team card whose name ends at `right`, beside pieces from x = 200. */
    const card = (right: number): MeshSession => {
      const session = mesh(
        `<div data-scene-role="top"><div data-testid="team-hero-words"><div data-box="0,0,${right},40">Demo Hawks</div></div><div data-testid="team-card-end"><div data-testid="settings-pill-badge" data-box="200,0,300,20">1st Place</div><div data-testid="team-card-gear"><div role="button" data-box="190,10,300,40"><div data-box="200,20,300,40">settings</div></div></div></div><div aria-label="Team sections"></div></div>`
      )
      drawBoxes(session)
      // A word is broken when its range covers two lines: here, "Hawks".
      session.dom.window.Range.prototype.getClientRects = function (
        this: Range
      ) {
        const lines = right > 200 && this.startOffset > 0 ? 2 : 1
        return Array.from({ length: lines }) as unknown as DOMRectList
      }
      return session
    }
    const own = (session: MeshSession): { width: number; height: number } => ({
      width: session.dom.window.innerWidth,
      height: session.dom.window.innerHeight
    })

    it('measures at the page’s own size without resizing it', async function () {
      const session = card(200)
      for (const web of [session, inNode(session)])
        expect(await cardColumn(web, own(session), 'Demo Hawks')).deep.equals({
          parts: ['1st Place', 'settings'],
          overlaps: [],
          brokenWords: []
        })
      expect(slept).deep.equals([750, 750])
    })

    it('names what overlaps and which words are broken', async function () {
      const session = card(210)
      expect(
        await cardColumn(inNode(session), own(session), 'Demo Hawks')
      ).deep.equals({
        parts: ['1st Place', 'settings'],
        overlaps: ['name / 1st Place', 'name / settings'],
        brokenWords: ['Hawks']
      })
    })

    it('resizes to another size, which a mesh browser is Blocked on', async function () {
      const session = card(200)
      const { width, height } = own(session)
      for (const size of [
        { width: width - 1, height },
        { width, height: height - 1 }
      ]) {
        const error = await thrown(async () => {
          await cardColumn(session, size, 'Demo Hawks')
        })
        expect(error).instanceOf(BlockedError)
        expect((error as Error).message).equals(RESIZE_GAP)
      }
      const asked: unknown[] = []
      session.resize = async size => {
        asked.push(size)
      }
      await cardColumn(session, NARROW, 'Demo Hawks')
      expect(asked).deep.equals([NARROW])
    })
  })

  it('taps the element a tap at its centre reaches', async function () {
    const session = mesh(
      '<a class="card" data-box="0,0,10,10">hidden</a><a class="card" data-box="0,0,10,10"><b>shown</b></a>'
    )
    drawBoxes(session)
    const doc = session.dom.window.document
    const asked: number[][] = []
    doc.elementFromPoint = (x, y) => {
      asked.push([x, y])
      return doc.querySelector('b')
    }
    await tapReachable(session, '.card')
    await tapReachable(inNode(session), '.card')
    const tapped = { css: '.card', index: 1, timeout: 15000 }
    expect(sent(session, 'tapOn')).deep.equals([tapped, tapped])
    expect(asked[0]).deep.equals([5, 5])
    doc.elementFromPoint = () => null
    const error = await thrown(async () => {
      await tapReachable(session, '.card')
    })
    expect(String(error)).contains('Nothing a tap reaches at .card')
    expect(sent(session, 'tapOn')).has.length(2)
  })

  it('reads the top screen’s loaded stills, and waits for a count anywhere', async function () {
    const session = mesh(
      '<img src="/stills/vid_0/1.jpg"><div data-scene-role="top"><img src="/stills/vid_1/1.jpg?w=2"><img src="/stills/late/1.jpg"><img src="/logo.png"></div>'
    )
    loadPictures(session)
    for (const web of [session, inNode(session)]) {
      expect(await loadedStills(web)).deep.equals(['/stills/vid_1/1.jpg'])
      await stillsLoaded(web, 2)
    }
    const error = await thrown(async () => {
      await stillsLoaded(session, 3)
    })
    expect(ranOut(error)).equals(true)
    expect(session.clock.now).equals(20000)
  })
})
