import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../../core/masonPage'
import type { HarnessContext } from '../../../core/spec'
import {
  type FakeWeb,
  fakeWeb,
  here,
  meshSession
} from '../../../rigs/umpires/web.test'
import { eachView, type FixtureView, overflowProblem } from './controlsFixture'

const PAGES = 'https://pages.example.test'

/** A fixture page over JSDOM showing `text`, its fonts at `status`. */
function fixture(text: string, status = 'loaded'): FakeWeb {
  const web = fakeWeb(`<div>${text}</div>`)
  Object.assign(web.dom.window.document.fonts, { status })
  return web
}

/** Puts the fixture page on the pages stand-in without bundling it: a unit test starts no esbuild. */
const serve = async (): Promise<string> => `${PAGES}/`

/** A web-chromium run whose browsers are `web`, and what it asked of them. */
function webRun(web: FakeWeb): { ctx: HarnessContext; asked: unknown[][] } {
  const asked: unknown[][] = []
  const ctx = {
    surface: 'web-chromium',
    stack: { pagesOrigin: PAGES },
    browser: async (...args: unknown[]) => {
      asked.push(args)
      return meshSession(web)
    }
  }
  return { ctx: ctx as unknown as HarnessContext, asked }
}

/** The names of the steps `web` was sent, its page reads left out. */
function steps(web: FakeWeb): string[] {
  return web.calls
    .map(([name]) => name)
    .filter(name => name !== 'evalBrowserScript')
}

describe('the button-icon controls fixture', function () {
  describe('eachView', function () {
    it('opens the page at each window with reduced motion, reads it through web and closes it', async function () {
      const web = here(fixture('Action: ready'))
      const { ctx, asked } = webRun(web)
      const views: Array<[string, string]> = []
      await eachView(
        ctx,
        async view => {
          views.push([
            view.label,
            await view.read!<string>('document.body.textContent')
          ])
          await view.screen!('chat')
        },
        serve
      )
      expect(asked).deep.equals([
        [{ width: 390, height: 844 }, { reducedMotion: true }],
        [{ width: 1280, height: 900 }, { reducedMotion: true }]
      ])
      expect(views).deep.equals([
        ['phone', 'Action: ready'],
        ['desktop', 'Action: ready']
      ])
      expect(steps(web)).deep.equals([
        'openLink',
        'openLink',
        'close',
        'openLink',
        'openLink',
        'close'
      ])
      expect(
        web.calls
          .filter(([name]) => name === 'openLink')
          .map(([, value]) => value)
          .slice(0, 2)
      ).deep.equals([{ link: `${PAGES}/` }, { link: `${PAGES}/?screen=chat` }])
    })

    for (const [why, web] of [
      ['has not drawn the fixture', fixture('Loading')],
      ['is still loading its fonts', fixture('Action: ready', 'loading')]
    ] as const)
      it(`fails at 30 s on a page that ${why}, and closes the browser`, async function () {
        let ran = false
        const error = await eachView(
          webRun(web).ctx,
          async () => {
            ran = true
          },
          serve
        ).then(
          () => undefined,
          (caught: unknown) => caught
        )
        expect(isWaitTimeout(error)).equals(true)
        // The page answered every read: a failed check, not a broken test.
        expect((error as { lastError?: unknown }).lastError).equals(undefined)
        expect(web.clock.now).equals(30000)
        expect(ran).equals(false)
        expect(steps(web)).deep.equals(['openLink', 'close'])
      })
  })

  describe('overflowProblem', function () {
    /** A view whose page lays out `page` px wide in a `window` px window. */
    const laidOut = (page: number, window: number): FixtureView => ({
      m: undefined,
      label: 'phone',
      read: async <T>() => JSON.stringify({ page, window }) as T
    })

    it('answers nothing on the app, which has no page', async function () {
      expect(await overflowProblem({ m: undefined, label: 'app' })).equals(
        undefined
      )
    })

    it('answers nothing when the page fits its window', async function () {
      expect(await overflowProblem(laidOut(390, 390))).equals(undefined)
    })

    it('says how wide a page wider than its window is', async function () {
      expect(await overflowProblem(laidOut(412, 390))).equals(
        'the page is 412px wide in a 390px window'
      )
    })
  })
})
