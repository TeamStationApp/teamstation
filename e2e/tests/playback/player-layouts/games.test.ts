import { expect } from 'chai'
import { describe, it } from 'mocha'
import { runInNewContext } from 'vm'

import { HttpError } from '../../../../src/common/errors'
import type { Page } from '../../../core/web'
import { type EventWeb, tokenOf } from '../../../rigs/eventWeb'
import {
  connected,
  goWithScript,
  playerScript,
  playerWeb,
  type PlayerWorld,
  signedIn,
  tapIn,
  videoReadings
} from './games'

describe('player-layouts games', function () {
  it('taps inside a box in the point form the device driver acts on', async function () {
    const taps: unknown[] = []
    const web = {
      m: {
        tapOnPoint: async (args: unknown) => {
          taps.push(args)
        }
      }
    } as unknown as EventWeb
    await tapIn(web, { x: 10, y: 20, w: 100, h: 50 })
    await tapIn(web, { x: 10, y: 20, w: 100, h: 50 }, 0.25, 0.9)
    expect(taps).deep.equals([
      { point: '60,45', waitToSettleTimeoutMs: 0 },
      { point: '35,65', waitToSettleTimeoutMs: 0 }
    ])
  })

  it('taps again as x and y a point Mason refuses past the opening window', async function () {
    const taps: unknown[] = []
    const web = {
      m: {
        tapOnPoint: async (args: { point?: string }) => {
          taps.push(args)
          if (args.point != null)
            throw new Error('x coordinate 600 out of screen bounds (0-402)')
        }
      },
      page: {
        evaluate: async () => ({ width: 874, height: 402 })
      }
    } as unknown as EventWeb
    await tapIn(web, { x: 500, y: 100, w: 200, h: 100 })
    expect(taps).deep.equals([
      { point: '600,150', waitToSettleTimeoutMs: 0 },
      { x: 600, y: 150, waitToSettleTimeoutMs: 0 }
    ])
  })

  it('fails a refused point off the page', async function () {
    const web = {
      m: {
        tapOnPoint: async () => {
          throw new Error('x coordinate 900 out of screen bounds (0-402)')
        }
      },
      page: {
        evaluate: async () => ({ width: 874, height: 402 })
      }
    } as unknown as EventWeb
    const error = await tapIn(web, { x: 850, y: 100, w: 100, h: 100 }).then(
      () => null,
      (thrown: unknown) => thrown
    )
    expect(String(error)).match(/out of screen bounds/)
  })

  /** A page `playerScript` can run in: its listeners, clock and full screen. */
  function fakePage(): {
    run: (script: string) => void
    fire: (type: string, event: object) => void
    window: Record<string, any>
    askFullScreen: () => unknown
  } {
    const listeners: Array<{ type: string; listen: (event: object) => void }> =
      []
    let now = 1000
    class Element {
      requestFullscreen(): string {
        return 'real'
      }
    }
    const window: Record<string, any> = {}
    const context = {
      window,
      Element,
      performance: { now: () => (now += 10) },
      document: {
        addEventListener: (type: string, listen: (event: object) => void) =>
          listeners.push({ type, listen })
      }
    }
    return {
      run: script => runInNewContext(script, context),
      fire: (type, event) => {
        for (const one of listeners) if (one.type === type) one.listen(event)
      },
      window,
      askFullScreen: () => new Element().requestFullscreen()
    }
  }

  it('counts each seek once and says since when, however often the script goes in', function () {
    const page = fakePage()
    const video = {}
    page.run(playerScript())
    const from = page.window.__seeksFrom
    page.fire('seeking', { target: video })
    page.run(playerScript())
    page.fire('seeking', { target: video })
    expect(from).to.be.a('number')
    expect(page.window.__seeksFrom).equals(from)
    expect(page.window.__seeks.get(video)).to.have.length(2)
    expect(page.window.__seeks.get({})).equals(undefined)
  })

  it('keeps full screen in the window unless the scenario wants the real one', function () {
    const kept = fakePage()
    kept.run(playerScript())
    expect(kept.askFullScreen()).not.equals('real')
    const real = fakePage()
    real.run(playerScript({ fullScreen: true }))
    expect(real.askFullScreen()).equals('real')
  })

  it('reads a press as a finger’s only when asked, until the page turns it off', function () {
    const mouse = fakePage()
    mouse.run(playerScript())
    const plain = { pointerType: 'mouse' }
    mouse.fire('pointerdown', plain)
    expect(plain.pointerType).equals('mouse')

    const finger = fakePage()
    finger.run(playerScript({ touchPointer: true }))
    finger.run(playerScript({ touchPointer: true }))
    const press = { pointerType: 'mouse' }
    finger.fire('pointerdown', press)
    expect(press.pointerType).equals('touch')
    finger.window.__touchControls = false
    const off = { pointerType: 'mouse' }
    finger.fire('pointerdown', off)
    expect(off.pointerType).equals('mouse')
  })

  it('puts the script in after every page it opens, and never before', async function () {
    const steps: string[] = []
    const web = {
      go: async (route: string) => {
        steps.push(`open ${route}`)
      },
      m: {
        evalBrowserScript: async ({ script }: { script: string }) => {
          steps.push(script)
        }
      }
    } as unknown as EventWeb
    const go = goWithScript(web, 'the script')
    await go('/a')
    await go('/b')
    expect(steps).deep.equals([
      'open /a',
      'the script',
      'open /b',
      'the script'
    ])
  })

  /** A page whose sign-in question was answered so, and is again now. */
  function askedPage(answers: number[], now: unknown): Pick<EventWeb, 'page'> {
    return {
      page: {
        waitForFunction: async () => {},
        evaluate: async (script: string) =>
          script.startsWith('fetch(') ? now : answers
      }
    } as unknown as Pick<EventWeb, 'page'>
  }

  /** A world whose playback answers `answers` in turn, and what it said. */
  function publishing(answers: Array<HttpError | string | null>): {
    pw: Parameters<typeof connected>[0]
    said: unknown[][]
    asked: string[]
  } {
    const said: unknown[][] = []
    const asked: string[] = []
    const pw = {
      say: (...words: unknown[]) => {
        said.push(words)
      },
      client: {
        playback: async (videoId: string) => {
          asked.push(videoId)
          const answer = answers.shift()
          if (answer instanceof HttpError) throw answer
          return { url: answer }
        }
      }
    } as unknown as Parameters<typeof connected>[0]
    return { pw, said, asked }
  }

  it('waits for every live angle, and asks again when the stack was not reached', async function () {
    const { pw, said, asked } = publishing([
      new HttpError('notFound', 'No such video.'),
      new HttpError('offline', 'Cannot reach TeamStation.'),
      null,
      'https://e2e.example.test/a.m3u8',
      'https://e2e.example.test/b.m3u8'
    ])
    await connected(pw, ['a', 'b'], Date.now(), 0)
    expect(asked).deep.equals(['a', 'a', 'a', 'a', 'b'])
    expect(said).deep.equals([
      ['asking again, as the stack was not reached', 'a'],
      ['the live angles are publishing', ['a', 'b']]
    ])
  })

  it('stops waiting for a live angle on a refusal, and at its deadline', async function () {
    const thrown = async (answer: HttpError, t0: number): Promise<string> => {
      try {
        await connected(publishing([answer]).pw, ['a'], t0, 0)
      } catch (error) {
        return String(error)
      }
      return 'nothing thrown'
    }
    expect(
      await thrown(new HttpError('forbidden', 'Not yours.'), Date.now())
    ).includes('Not yours.')
    expect(
      await thrown(
        new HttpError('offline', 'Cannot reach TeamStation.'),
        Date.now() - 300_001
      )
    ).includes(
      'a was not seen publishing, and the stack was not reached when last asked: Cannot reach TeamStation.'
    )
    expect(
      await thrown(
        new HttpError('notFound', 'No such video.'),
        Date.now() - 300_001
      )
    ).match(/a was not seen publishing$/)
  })

  it('reads no videos in a page where nothing counts their seeks', async function () {
    const page = (counting: boolean): Page =>
      ({
        evaluate: async (script: string): Promise<unknown> =>
          runInNewContext(script, {
            window: counting ? { __seeks: new Map() } : {},
            document: { querySelectorAll: () => [] },
            performance
          })
      }) as unknown as Page
    expect(await videoReadings(page(true), '() => null', {})).to.have.length(0)
    let thrown = 'nothing thrown'
    try {
      await videoReadings(page(false), '() => null', {})
    } catch (error) {
      thrown = String(error)
    }
    expect(thrown).includes('nothing counts seeks in this page')
  })

  it('takes a page the server knew for signed in', async function () {
    await signedIn(askedPage([200], 401))
  })

  it('says what a page that opened signed out was answered', async function () {
    const refused = await signedIn(askedPage([0], 200)).then(
      () => null,
      (thrown: unknown) => thrown
    )
    expect(String(refused)).match(/signed out: .* answered 0, and 200 when/)
  })

  /** A world whose browser only records what it is asked. */
  async function fakeWorld(): Promise<{
    pw: PlayerWorld
    asked: () => Record<string, unknown>
    steps: string[]
  }> {
    const steps: string[] = []
    let emulation: Record<string, unknown> = {}
    const m = {
      openBrowser: async ({ url }: { url: string }) => {
        steps.push(`open ${url}`)
      },
      setCookies: async () => {},
      evalBrowserScript: async ({ script }: { script: string }) => {
        steps.push(script)
      }
    }
    const ctx = {
      stack: {
        origin: 'https://player.example.test',
        control: { rateLimits: async () => {} }
      },
      browser: async (_size: unknown, wants: Record<string, unknown>) => {
        emulation = wants
        return { m, page: { on: () => {} } }
      }
    }
    const admin = { email: 'admin@example.test', password: 'p' }
    // Signed in once here, so that opening the browser asks no server.
    await tokenOf(ctx as any, admin, { signIn: async () => 'token' })
    return {
      pw: { ctx, admin } as unknown as PlayerWorld,
      asked: () => emulation,
      steps
    }
  }

  it('opens a browser that needs no script before the page, and puts the player’s in after', async function () {
    const { pw, asked, steps } = await fakeWorld()
    const web = await playerWeb(pw, 402, 874, { touchPointer: true })
    expect(asked()).deep.equals({ h264: true })
    expect([web.width, web.height]).deep.equals([402, 874])
    steps.length = 0
    await web.go('/games/g')
    expect(steps).deep.equals([
      'open https://player.example.test/games/g',
      playerScript({ touchPointer: true })
    ])
  })

  it('hands a scenario’s own early script over after the player’s, and adds none later', async function () {
    const { pw, asked, steps } = await fakeWorld()
    const web = await playerWeb(pw, 1280, 720, {
      beforeLoad: 'window.mine = 1',
      fullScreen: true
    })
    expect(asked()).deep.equals({
      h264: true,
      beforeLoad: `${playerScript({ fullScreen: true })};\nwindow.mine = 1`
    })
    steps.length = 0
    await web.go('/games/g')
    expect(steps).deep.equals(['open https://player.example.test/games/g'])
  })

  it('asks for touch and the request log only when the scenario does', async function () {
    const { pw, asked } = await fakeWorld()
    await playerWeb(pw, 402, 874, { touch: true, observeNetwork: true })
    expect(asked()).deep.equals({
      h264: true,
      touch: { width: 402, height: 874 },
      observeNetwork: true
    })
  })
})
