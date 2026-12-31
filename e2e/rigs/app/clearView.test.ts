import { expect } from 'chai'
import { describe, it } from 'mocha'

import * as native from '../platform/existingPlayerNative'
import {
  type Bounds,
  clearBand,
  type ClearNode,
  clearOf,
  dragToClear,
  findClear,
  flattenClear,
  frameOf,
  headerBottom,
  NotClearError,
  scrollIntoClearView,
  tabBarTop
} from './clearView'

const box = (x: number, y: number, width: number, height: number): Bounds => ({
  x,
  y,
  width,
  height
})

/**
 * Saved hierarchies, anonymised and cut to the nodes the band reads: an
 * Android phone with three-button navigation (pixels), an iPhone with the
 * floating tab bar (points) and Safari's page with neither.
 */
function androidThreeButton(rowY = 1200): ClearNode {
  return {
    bounds: box(0, 0, 1080, 2400),
    children: [
      { id: 'android:id/statusBarBackground', bounds: box(0, 0, 1080, 128) },
      {
        id: 'android:id/navigationBarBackground',
        bounds: box(0, 2274, 1080, 126)
      },
      { accessibilityText: 'Back', bounds: box(0, 2274, 360, 126) },
      { accessibilityText: 'Back', bounds: box(20, 140, 120, 120) },
      { text: 'Lineup', bounds: box(160, 150, 500, 100) },
      { text: 'Away team', bounds: box(40, rowY, 400, 90) }
    ]
  }
}

function iphoneTabBar(rowY = 400): ClearNode {
  return {
    type: 'Application',
    bounds: box(0, 0, 393, 852),
    children: [
      { type: 'StatusBar', bounds: box(0, 0, 393, 54) },
      { accessibilityText: 'Back', bounds: box(8, 54, 44, 44) },
      { text: 'Tab Bar', bounds: box(20, 760, 353, 62) },
      { id: 'tab-home', bounds: box(30, 766, 60, 50) },
      {
        id: 'settings-pill-button',
        accessibilityText: 'Filter stats',
        bounds: box(16, rowY, 120, 40)
      }
    ]
  }
}

function safariPage(): ClearNode {
  return {
    type: 'Application',
    bounds: box(0, 0, 393, 852),
    children: [{ text: 'Unscheduled', bounds: box(16, 300, 200, 30) }]
  }
}

describe('clearView', function () {
  describe('clearBand', function () {
    it("ends at the tab bar's top on an iPhone, below the status bar", function () {
      const nodes = flattenClear(iphoneTabBar())
      const band = clearBand(nodes, frameOf(nodes))
      const margin = 852 * 0.02
      expect(band.bottom).closeTo(760 - margin, 1e-9)
      expect(band.top).closeTo(54 + margin, 1e-9)
    })

    it("ends at the navigation bar's top on a three-button Android", function () {
      const nodes = flattenClear(androidThreeButton())
      const band = clearBand(nodes, frameOf(nodes))
      const margin = 2400 * 0.02
      expect(band.bottom).closeTo(2274 - margin, 1e-9)
      expect(band.top).closeTo(128 + margin, 1e-9)
    })

    it("ends at the frame's foot where neither bar is drawn", function () {
      const nodes = flattenClear(safariPage())
      const band = clearBand(nodes, frameOf(nodes))
      expect(band.top).closeTo(852 * 0.02, 1e-9)
      expect(band.bottom).closeTo(852 * 0.98, 1e-9)
    })

    it("starts at the header's bottom when its labels are given", function () {
      const nodes = flattenClear(androidThreeButton())
      const band = clearBand(nodes, frameOf(nodes), [
        /^(?:Back)$/s,
        /^(?:Lineup)$/s
      ])
      expect(band.top).closeTo(260 + 2400 * 0.02, 1e-9)
    })

    it('falls back to the status bar when no header label is found', function () {
      const nodes = flattenClear(androidThreeButton())
      const band = clearBand(nodes, frameOf(nodes), [/^(?:Teams)$/s])
      expect(band.top).closeTo(128 + 2400 * 0.02, 1e-9)
    })

    it('reads the status bar of a System UI tree by its id', function () {
      const nodes = flattenClear({
        children: [
          {
            id: 'com.android.systemui:id/status_bar',
            bounds: box(0, 0, 1080, 100)
          },
          { bounds: box(0, 0, 1080, 2000) }
        ]
      })
      expect(clearBand(nodes, frameOf(nodes)).top).closeTo(140, 1e-9)
    })
  })

  describe('the moved helpers', function () {
    it('keeps tabBarTop and headerBottom on existingPlayerNative', function () {
      expect(native.tabBarTop).equals(tabBarTop)
      expect(native.headerBottom).equals(headerBottom)
    })

    it('reads no tab bar as Infinity', function () {
      expect(tabBarTop(flattenClear(safariPage()))).equals(Infinity)
    })
  })

  describe('frameOf', function () {
    it('takes the largest node where the tree names no Application', function () {
      expect(frameOf(flattenClear(androidThreeButton()))).deep.equals(
        box(0, 0, 1080, 2400)
      )
    })

    it('takes the Window under a list taller than the screen, and none without bounds', function () {
      expect(
        frameOf([
          { bounds: box(16, 0, 361, 3406) },
          { type: 'Window', bounds: box(0, 0, 393, 852) }
        ])
      ).deep.equals(box(0, 0, 393, 852))
      expect(frameOf([{ text: 'no bounds' }])).deep.equals(box(0, 0, 0, 0))
    })
  })

  describe('clearOf', function () {
    const band = { top: 100, bottom: 700 }

    it('is clear when the whole box is inside the band', function () {
      expect(clearOf(box(0, 100, 10, 600), band)).equals(true)
      expect(clearOf({ bounds: box(0, 300, 10, 40) }, band)).equals(true)
    })

    it('is not clear half under the bar', function () {
      expect(clearOf(box(0, 680, 10, 40), band)).equals(false)
      expect(clearOf(box(0, 80, 10, 40), band)).equals(false)
    })

    it('is not clear without bounds', function () {
      expect(clearOf({ text: 'Away team' }, band)).equals(false)
    })
  })

  describe('findClear', function () {
    const nodes = flattenClear(iphoneTabBar())

    it('finds by whole text, id or label', function () {
      expect(findClear(nodes, { text: 'Tab.*' })?.text).equals('Tab Bar')
      expect(findClear(nodes, { text: 'Tab' })).equals(undefined)
      expect(findClear(nodes, { id: 'tab-home' })?.id).equals('tab-home')
      expect(findClear(nodes, { label: '^Filter stats$' })?.id).equals(
        'settings-pill-button'
      )
      expect(findClear(nodes, { text: 'Filter stats' })?.id).equals(
        'settings-pill-button'
      )
    })

    it("reads a label from the node's text where it has no accessibilityText", function () {
      // An iPhone with iOS 27 gives Filter stats as the button's text.
      const flat = flattenClear({
        children: [
          {
            type: 'Button',
            id: 'settings-pill-button',
            text: 'Filter stats',
            bounds: box(274, 375, 103, 37)
          }
        ]
      })
      expect(findClear(flat, { label: '^Filter stats$' })?.id).equals(
        'settings-pill-button'
      )
      expect(
        findClear(
          flattenClear({
            children: [
              {
                text: 'Filter stats',
                accessibilityText: 'Career',
                bounds: box(0, 10, 10, 10)
              }
            ]
          }),
          { label: '^Filter stats$' }
        )
      ).equals(undefined)
    })

    it('skips a node with no height', function () {
      const flat = flattenClear({
        children: [{ text: 'Notes', bounds: box(0, 10, 10, 0) }]
      })
      expect(findClear(flat, { text: 'Notes' })).equals(undefined)
    })
  })

  describe('dragToClear', function () {
    const band = { top: 100, bottom: 700 }

    it('drags up from just above the foot by what is left plus the slop', function () {
      expect(dragToClear(box(0, 720, 10, 40), band, 400, 8)).deep.equals({
        startX: 200,
        startY: 670,
        endX: 200,
        endY: 602
      })
    })

    it('drags down from just under the top', function () {
      expect(dragToClear(box(0, 60, 10, 20), band, 400, 8)).deep.equals({
        startX: 200,
        startY: 130,
        endX: 200,
        endY: 178
      })
    })

    it('drags far enough to scroll for a node only just outside', function () {
      const up = dragToClear(box(0, 661, 10, 40), band, 400, 8)!
      expect(up.startY - up.endY).equals(24)
      const down = dragToClear(box(0, 99, 10, 40), band, 400, 8)!
      expect(down.endY - down.startY).equals(24)
    })

    it('keeps a long drag inside the band', function () {
      expect(dragToClear(box(0, 2000, 10, 40), band, 400, 8)?.endY).equals(100)
      expect(dragToClear(box(0, -2000, 10, 40), band, 400, 8)?.endY).equals(700)
    })

    it('does not drag a clear node', function () {
      expect(dragToClear(box(0, 300, 10, 40), band, 400, 8)).equals(undefined)
    })
  })

  describe('scrollIntoClearView', function () {
    interface FakePhone {
      hierarchy: () => Promise<ClearNode>
      swipe: (swipe: {
        startY: number
        endY: number
        duration: number
      }) => Promise<void>
      scrollUntilVisible: (args: unknown) => Promise<void>
      waitForAnimationToEnd: () => Promise<void>
    }

    /**
     * A phone whose page moves by what each drag covers, less `slop`, or
     * not at all when `stuck`; a row absent from the tree until
     * `scrollUntilVisible` brings it to `shownAt`.
     */
    function fakePhone(
      tree: (rowY: number) => ClearNode,
      rowY: number,
      { slop = 0, stuck = false, absent = false, shownAt = rowY } = {}
    ): { m: FakePhone; calls: string[] } {
      const calls: string[] = []
      let y = rowY
      let present = !absent
      const m = {
        hierarchy: async () => {
          const root = tree(y)
          if (!present)
            root.children = root.children!.filter(
              node =>
                node.text !== 'Away team' &&
                node.accessibilityText !== 'Filter stats'
            )
          return root
        },
        swipe: async (swipe: {
          startY: number
          endY: number
          duration: number
        }) => {
          calls.push(`swipe ${swipe.startY}→${swipe.endY} in ${swipe.duration}`)
          if (stuck) return
          const length = swipe.endY - swipe.startY
          y += Math.sign(length) * Math.max(0, Math.abs(length) - slop)
        },
        scrollUntilVisible: async (args: unknown) => {
          calls.push(`scrollUntilVisible ${JSON.stringify(args)}`)
          present = true
          y = shownAt
        },
        waitForAnimationToEnd: async () => {
          calls.push('settle')
        }
      }
      return { m, calls }
    }

    it('answers a node already clear without dragging', async function () {
      const { m, calls } = fakePhone(iphoneTabBar, 400)
      const found = await scrollIntoClearView(m, { label: '^Filter stats$' })
      expect(found.y).equals(400)
      expect(calls).deep.equals([])
    })

    it('drags a row under the tab bar clear in one drag', async function () {
      const { m, calls } = fakePhone(iphoneTabBar, 750)
      const found = await scrollIntoClearView(m, { label: '^Filter stats$' })
      expect(clearOf(found, { top: 54, bottom: 760 })).equals(true)
      expect(calls.filter(call => call.startsWith('swipe'))).length(1)
    })

    it('reaches clear in one drag when the guessed slop covers the loss', async function () {
      const { m, calls } = fakePhone(androidThreeButton, 2250, { slop: 20 })
      const found = await scrollIntoClearView(m, { text: 'Away team' })
      expect(found.y + found.height).lte(2274 - 48)
      expect(calls.filter(call => call.startsWith('swipe'))).length(1)
    })

    it('learns a longer slop and reaches clear on the second drag', async function () {
      const { m, calls } = fakePhone(androidThreeButton, 2250, { slop: 45 })
      const found = await scrollIntoClearView(m, { text: 'Away team' })
      expect(found.y + found.height).lte(2274 - 48)
      expect(calls.filter(call => call.startsWith('swipe'))).deep.equals([
        'swipe 2124→1988 in 1000',
        'swipe 2124→2056 in 1000'
      ])
    })

    it('drags a row under the header down', async function () {
      const { m } = fakePhone(androidThreeButton, 200)
      const found = await scrollIntoClearView(
        m,
        { text: 'Away team' },
        {
          heads: [/^(?:Back)$/s, /^(?:Lineup)$/s]
        }
      )
      expect(found.y).gte(260 + 48)
    })

    it('passes heads through to the band', async function () {
      // Clear of the status bar but under the header: only heads moves it.
      const { m, calls } = fakePhone(androidThreeButton, 200)
      await scrollIntoClearView(m, { text: 'Away team' })
      expect(calls).deep.equals([])
      await scrollIntoClearView(
        m,
        { text: 'Away team' },
        {
          heads: [/^(?:Back)$/s, /^(?:Lineup)$/s]
        }
      )
      expect(calls.filter(call => call.startsWith('swipe'))).length.gte(1)
    })

    it('throws the named error after maxDrags on a page that does not move', async function () {
      const { m, calls } = fakePhone(iphoneTabBar, 790, { stuck: true })
      const error = await scrollIntoClearView(
        m,
        { label: '^Filter stats$' },
        { maxDrags: 3 }
      ).then(
        () => undefined,
        (thrown: unknown) => thrown
      )
      expect(error).instanceOf(NotClearError)
      expect((error as Error).name).equals('NotClearError')
      expect((error as Error).message).equals(
        'label ^Filter stats$ never cleared the tab bar after 3 drags ' +
          '(last at y 790–830, band 71–743)'
      )
      expect(calls.filter(call => call.startsWith('swipe'))).length(3)
    })

    it('scrolls toward an absent node with scrollUntilVisible first', async function () {
      const { m, calls } = fakePhone(androidThreeButton, 0, {
        absent: true,
        shownAt: 2250
      })
      const found = await scrollIntoClearView(m, { text: 'Away team' })
      expect(calls[0]).equals(
        'scrollUntilVisible {"element":{"text":"Away team"}}'
      )
      expect(calls[1]).match(/^swipe /)
      expect(found.y + found.height).lte(2274 - 48)
    })

    it('scrolls by id and by label as maestro-d takes them', async function () {
      const byId = fakePhone(iphoneTabBar, 0, { absent: true, shownAt: 300 })
      await scrollIntoClearView(byId.m, { id: 'settings-pill-button' })
      expect(byId.calls[0]).equals(
        'scrollUntilVisible {"element":{"id":"settings-pill-button"}}'
      )
      const byLabel = fakePhone(iphoneTabBar, 0, { absent: true, shownAt: 300 })
      await scrollIntoClearView(byLabel.m, { label: '^Filter stats$' })
      expect(byLabel.calls[0]).equals(
        'scrollUntilVisible {"element":{"text":"^Filter stats$"}}'
      )
    })

    it('names a node that never appeared', async function () {
      const m = {
        hierarchy: async () => safariPage(),
        scrollUntilVisible: async () => undefined,
        swipe: async () => undefined,
        waitForAnimationToEnd: async () => undefined
      }
      const error = await scrollIntoClearView(
        m,
        { id: 'nowhere' },
        { maxDrags: 2 }
      ).then(
        () => undefined,
        (thrown: unknown) => thrown
      )
      expect((error as Error).message).equals(
        '#nowhere never cleared the tab bar after 2 drags (not on screen, band 17–835)'
      )
    })
  })
})
