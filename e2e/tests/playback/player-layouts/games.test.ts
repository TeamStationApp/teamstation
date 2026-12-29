import { expect } from 'chai'
import { describe, it } from 'mocha'
import { runInNewContext } from 'vm'

import type { EventWeb } from '../../../rigs/eventWeb'
import { goWithScript, playerScript, tapIn } from './games'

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
})
