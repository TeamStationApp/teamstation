import { AssertionError, expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import type { HarnessContext } from '../../core/spec'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import {
  absent,
  contains,
  fill,
  openWeb,
  settled,
  tap,
  type WebPage
} from './pageSteps'

const ORIGIN = 'https://stack.example.test'
const SIZE = { width: 640, height: 980 }
const TOP = '[data-scene-role="top"] [aria-label="Name"]:is(input, textarea)'
const BARE = '[aria-label="Name"]:is(input, textarea)'

/** A mesh browser's session on `html`: a step that read its `page` would throw. */
function session(html: string): MeshSession {
  return meshSession(fakeWeb(html, `${ORIGIN}/`))
}

/** The same, with the page functions run in Node so coverage counts them. */
function inNode(html: string): MeshSession {
  return meshSession(here(fakeWeb(html, `${ORIGIN}/`)))
}

const BOTH: Array<[string, (html: string) => MeshSession]> = [
  ['through Mason', session],
  ['in Node', inNode]
]

/** What `openWeb` answers for `opened`. */
function pageOf(opened: MeshSession): WebPage {
  return {
    session: opened,
    m: opened.m,
    web: opened.web,
    origin: ORIGIN,
    visit: async () => {}
  }
}

/** A context whose browser is `opened`, and what the rig asked of it. */
function context(opened: MeshSession): {
  ctx: HarnessContext
  asked: Array<[string, ...unknown[]]>
} {
  const asked: Array<[string, ...unknown[]]> = []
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
      return opened
    },
    signIn: async (role: string, on: unknown) => {
      asked.push(['signIn', role, on === opened.m])
    }
  }
  return { ctx: ctx as unknown as HarnessContext, asked }
}

/** What `run` rejects with. */
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('it did not reject')
}

/** What `run` rejects with, and what it wrote to the console's errors. */
async function reported(
  run: () => Promise<unknown>
): Promise<{ error: unknown; lines: unknown[][] }> {
  const lines: unknown[][] = []
  const write = console.error
  console.error = (...line: unknown[]) => {
    lines.push(line)
  }
  try {
    return { error: await rejection(run), lines }
  } finally {
    console.error = write
  }
}

/** Every later read of `opened`'s page throws, as on a page that broke. */
function breakReads(opened: MeshSession): void {
  opened.m.evalBrowserScript = async () => {
    throw new Error('the page broke')
  }
}

/** The Mason steps `opened` took, without its page reads. */
function steps(opened: MeshSession): Array<[string, unknown]> {
  return opened.calls.filter(([name]) => name !== 'evalBrowserScript')
}

/** Tapping "Clear Name" empties the page's field, as the app's button does. */
function clears(opened: MeshSession): HTMLInputElement {
  const input = opened.dom.window.document.querySelector('input')!
  const tapOn = opened.m.tapOn
  opened.m.tapOn = async (step: { text?: string }) => {
    await tapOn(step)
    if (step.text === 'Clear Name') input.value = ''
  }
  return input
}

describe('the head coach and team page steps', function () {
  it('openWeb signs in on a browser of the size and emulation asked, with no page', async function () {
    const opened = session('')
    const { ctx, asked } = context(opened)
    const web = await openWeb(ctx, SIZE, 'admin', { observeNetwork: false })
    expect(web).not.to.have.property('page')
    expect(web.session).equals(opened)
    expect(web.web).equals(opened.web)
    expect(web.origin).equals(ORIGIN)
    expect(asked).deep.equals([
      [
        'rateLimits',
        { clear: ['password', 'passwordParameters', 'emailCode'] }
      ],
      ['browser', SIZE, { observeNetwork: false }],
      ['signIn', 'admin', true]
    ])
    expect(opened.calls).deep.equals([
      ['openLink', { link: `${ORIGIN}/sign-in` }]
    ])
  })

  it('openWeb with no role only opens the browser', async function () {
    const opened = session('')
    const { ctx, asked } = context(opened)
    const web = await openWeb(ctx, SIZE)
    expect(asked).deep.equals([['browser', SIZE, undefined]])
    await web.visit('/teams/t_1')
    expect(opened.calls).deep.equals([
      ['openLink', { link: `${ORIGIN}/teams/t_1` }]
    ])
  })

  for (const [how, opened] of BOTH) {
    it(`contains and absent read the page's text, ${how}`, async function () {
      const web = opened('<p>Demo Hawks</p>')
      await contains(web, 'Demo Hawks')
      await absent(web, 'Create Game')
      const error = await rejection(async () => {
        await absent(web, 'Demo Hawks')
      })
      expect(error).instanceOf(AssertionError)
      expect(String(error)).contains('"Demo Hawks" is on the page')
    })

    it(`settled waits for the finite running animations only, ${how}`, async function () {
      const web = opened('')
      const waited: string[] = []
      const animation = (
        name: string,
        playState: string,
        iterations: number | null,
        cancelled = false
      ): unknown => ({
        playState,
        effect:
          iterations === null ? null : { getTiming: () => ({ iterations }) },
        get finished() {
          waited.push(name)
          return cancelled
            ? Promise.reject(new Error('cancelled'))
            : Promise.resolve()
        }
      })
      const running = [
        animation('sheet', 'running', 1),
        animation('switch', 'running', 1, true),
        animation('no effect', 'running', null),
        animation('spinner', 'running', Infinity),
        animation('done', 'finished', 1)
      ]
      Object.defineProperty(web.dom.window.document, 'getAnimations', {
        value: () => running
      })
      await settled(web)
      expect(waited).deep.equals(['sheet', 'switch', 'no effect'])
    })

    it(`fill clears what the top scene's field holds, then types, ${how}`, async function () {
      const web = opened(
        '<div data-scene-role="top"><input aria-label="Name" value="Old"></div>'
      )
      const input = clears(web)
      await fill(pageOf(web), 'Name', 'Demo Hawks')
      expect(input.value).equals('Demo Hawks')
      expect(steps(web)).deep.equals([
        ['tapOn', { css: TOP, timeout: 10000 }],
        ['tapOn', { text: 'Clear Name', role: 'button', timeout: 10000 }],
        ['tapOn', { css: TOP, timeout: 10000 }],
        ['inputText', { text: 'Demo Hawks', css: TOP }]
      ])
    })
  }

  it('contains runs out as a failed check, and reports the text it saw', async function () {
    const web = session('<p>Demo Hawks</p>')
    const { error, lines } = await reported(async () => {
      await contains(web, 'Create Game', 1000)
    })
    expect(isWaitTimeout(error)).equals(true)
    expect(error).to.have.property('lastError', undefined)
    expect(web.clock.now).equals(1000)
    expect(lines).deep.equals([['Missing text', 'Create Game', 'Demo Hawks']])
  })

  it('contains on a page that broke says so, and reads it no more', async function () {
    const web = session('')
    breakReads(web)
    const { error, lines } = await reported(async () => {
      await contains(web, 'Create Game')
    })
    expect(web.clock.now).equals(30000)
    expect(String((error as { lastError?: unknown }).lastError)).contains(
      'the page broke'
    )
    expect(lines).deep.equals([])
  })

  it('tap names the control by its text where only one has it', async function () {
    const web = session('<div role="button" aria-label="Manage"></div>')
    await tap(pageOf(web), 'Manage')
    expect(steps(web)).deep.equals([
      ['tapOn', { text: 'Manage', role: 'button', timeout: 15000 }]
    ])
  })

  it("tap marks the page's own control over the sidebar's, and unmarks it even when the tap fails", async function () {
    const web = session(
      '<nav data-testid="navigation-sidebar"><div role="tab">Schedule</div></nav><main><div id="own" role="tab">Schedule</div></main>'
    )
    const { document } = web.dom.window
    const own = document.getElementById('own')!
    const box: Pick<DOMRect, 'width'> = { width: 10 }
    own.getBoundingClientRect = () => box as DOMRect
    let marked: Element | null = null
    web.m.tapOn = async (step: { css: string }) => {
      expect(step).deep.equals({
        css: '[data-e2e-tap="page"]',
        timeout: 15000
      })
      marked = document.querySelector(step.css)
      throw new Error('not tapped')
    }
    const error = await rejection(async () => {
      await tap(pageOf(web), 'Schedule', 'tab')
    })
    expect(String(error)).contains('not tapped')
    expect(marked).equals(own)
    expect(document.querySelector('[data-e2e-tap]')).equals(null)
  })

  it('fill uses the bare field once the top scene is known to have none', async function () {
    const web = session('<input aria-label="Name">')
    await fill(pageOf(web), 'Name', 'Demo Hawks')
    expect(web.clock.now).equals(10000)
    expect(steps(web)).deep.equals([
      ['tapOn', { css: BARE, timeout: 10000 }],
      ['inputText', { text: 'Demo Hawks', css: BARE }]
    ])
  })

  it('fill breaks where no field has the label', async function () {
    const web = session('<input aria-label="City">')
    const error = await rejection(async () => {
      await fill(pageOf(web), 'Name', 'Demo Hawks')
    })
    expect(String(error)).contains('web.evaluate: ')
    expect(isWaitTimeout(error)).equals(false)
    expect(steps(web).map(([name]) => name)).deep.equals(['tapOn'])
  })

  it('fill breaks, and taps nothing, when the wait for the top scene ended on a broken read', async function () {
    const web = session('<input aria-label="Name">')
    breakReads(web)
    const error = await rejection(async () => {
      await fill(pageOf(web), 'Name', 'Demo Hawks')
    })
    expect(isWaitTimeout(error)).equals(true)
    expect(String((error as { lastError?: unknown }).lastError)).contains(
      'the page broke'
    )
    expect(steps(web)).deep.equals([])
  })

  it('fill fails its check when the field never empties or never holds the value', async function () {
    const full = session('<input aria-label="Name" value="Old">')
    const kept = await rejection(async () => {
      await fill(pageOf(full), 'Name', 'Demo Hawks')
    })
    expect(String(kept)).contains('was not true within 30000 ms')
    const deaf = session('<input aria-label="Name">')
    deaf.m.inputText = async () => {}
    const empty = await rejection(async () => {
      await fill(pageOf(deaf), 'Name', 'Demo Hawks')
    })
    expect(String(empty)).contains('was not true within 10000 ms')
    for (const error of [kept, empty])
      expect(error).to.have.property('lastError', undefined)
  })
})
