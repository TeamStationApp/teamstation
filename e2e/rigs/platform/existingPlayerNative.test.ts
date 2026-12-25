import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import {
  bottomOf,
  caretField,
  caretSeen,
  fadesOver,
  headerBottom,
  keyboardShown,
  keyboardShownIn,
  openFalcons,
  openRosters,
  PIN_DRAGS,
  pinUnderHeader,
  SCORING_CARET,
  tapUnderHeader,
  waitForLabel
} from './existingPlayerNative'

const SCREEN = { width: 1080, height: 2340 }
interface Bounds {
  x: number
  y: number
  width: number
  height: number
}
const at = (y: number, height: number): Bounds => ({
  x: 0,
  y,
  width: 1080,
  height
})

interface Swipe {
  startX: number
  startY: number
  endX: number
  endY: number
}

/**
 * A phone showing a page under a Back header (bottom 100) and above a
 * floating tab bar (top 2200): `Throws Right` sits at 1500 less how far the
 * page is scrolled, and a drag scrolls it by what `moves` answers for the
 * drag's length. `taps` records each tap's text.
 */
function fakePage(
  moves: (length: number) => number,
  start = 0,
  extra: (offset: number) => object[] = () => []
): {
  m: any
  swipes: Swipe[]
  taps: string[]
  offset: () => number
} {
  let offset = start
  const swipes: Swipe[] = []
  const taps: string[] = []
  const m = {
    hierarchy: async () => ({
      bounds: at(0, 2340),
      children: [
        { accessibilityText: 'Back', bounds: { ...at(50, 50), width: 100 } },
        { text: 'Throws Right', bounds: at(1500 - offset, 60) },
        { id: 'tab-home', bounds: at(2200, 140) },
        ...extra(offset)
      ]
    }),
    scrollUntilVisible: async () => {},
    waitForAnimationToEnd: async () => {},
    swipe: async (swipe: Swipe) => {
      swipes.push(swipe)
      const length = swipe.startY - swipe.endY
      offset += Math.sign(length) * moves(Math.abs(length))
    },
    tapOn: async ({ text }: { text: string }) => {
      taps.push(text)
    }
  }
  return { m, swipes, taps, offset: () => offset }
}

/** A page that scrolls at most 400 a drag, after a 30-unit touch slop. */
const slowPage = (length: number): number =>
  Math.min(400, Math.max(0, length - 30))

/** A PNG of `width` by `height`, each pixel painted by `paint`. */
function png(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number]
): Buffer {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4
      const [r, g, b] = paint(x, y)
      image.data[at] = r
      image.data[at + 1] = g
      image.data[at + 2] = b
      image.data[at + 3] = 255
    }
  return PNG.sync.write(image)
}

describe('the existing-player rig', function () {
  describe('headerBottom', function () {
    it("finds the app's Back under a system navigation bar's own Back", function () {
      // A phone with three-button navigation lists its bar's Back first.
      const nodes = [
        { accessibilityText: 'Back', bounds: at(2196, 144) },
        { accessibilityText: 'Back', bounds: at(97, 144) },
        { accessibilityText: 'Player sections', bounds: at(864, 168) }
      ]
      expect(
        headerBottom(nodes, [/^(?:Back)$/s, /^(?:Player sections)$/s], SCREEN)
      ).equals(241)
    })

    it('takes the lowest header in the top third', function () {
      const nodes = [
        { text: 'Back', bounds: at(97, 144) },
        { text: 'Teams', bounds: at(400, 144) }
      ]
      expect(
        headerBottom(nodes, [/^(?:Back)$/s, /^(?:Teams)$/s], SCREEN)
      ).equals(544)
    })

    it('finds none when every match is lower than the top third', function () {
      const nodes = [{ accessibilityText: 'Back', bounds: at(2196, 144) }]
      expect(headerBottom(nodes, [/^(?:Back)$/s], SCREEN)).equals(0)
    })
  })

  describe('the tab steps', function () {
    const nonce: Pick<FixtureManifest, 'nonce'> = { nonce: 'n1' }
    const world = nonce as FixtureManifest
    const falcons = 'Ridgeview Falcons n1'

    /** A device that records each command; its screen shows the Falcons. */
    function device(): { m: any; steps: unknown[] } {
      const steps: unknown[] = []
      const record =
        (name: string) =>
        async (arg: unknown): Promise<void> => {
          steps.push([name, arg])
        }
      return {
        steps,
        m: {
          tapOn: record('tapOn'),
          assertVisible: record('assertVisible'),
          waitForAnimationToEnd: record('waitForAnimationToEnd'),
          launchApp: record('launchApp'),
          hierarchy: async () => {
            steps.push(['hierarchy'])
            return { children: [{ text: falcons }] }
          }
        }
      }
    }
    const ctx = (surface: 'ios-app' | 'android-app'): HarnessContext => {
      const given: Pick<HarnessContext, 'surface'> = { surface }
      return given as HarnessContext
    }
    const tapText = (text: string): unknown[] => [
      ['tapOn', { text, retryTapIfNoChange: false }],
      ['waitForAnimationToEnd', { timeout: 1500 }]
    ]
    const opened = {
      'ios-app': (_id: string, text: string) => ({
        text: `^${text}$`,
        timeout: 15000
      }),
      'android-app': (id: string) => ({
        id: `tab-${id}`,
        selected: true,
        timeout: 15000
      })
    }

    for (const surface of ['ios-app', 'android-app'] as const) {
      it(`opens the schedule for the rosters sheet on ${surface}`, async function () {
        const { m, steps } = device()
        await openRosters(ctx(surface), m, world)
        expect(steps).deep.equals([
          ['tapOn', { id: 'tab-schedule' }],
          ['assertVisible', opened[surface]('schedule', 'Upcoming')],
          ...tapText(`Lakeside Herons n1 @ ${falcons}.*`),
          ...tapText('Score'),
          ...tapText('Full game scoring'),
          ['waitForAnimationToEnd', { timeout: 3000 }],
          ...tapText('Open scoring menu'),
          ...tapText('Set Team Rosters')
        ])
      })

      it(`opens Home for a Falcons page on ${surface}`, async function () {
        const { m, steps } = device()
        await openFalcons(ctx(surface), m, 'app.id', world, 'Manage')
        expect(steps).deep.equals([
          ['launchApp', { appId: 'app.id', stopApp: true }],
          ['waitForAnimationToEnd', { timeout: 3000 }],
          ['tapOn', { id: 'tab-home' }],
          ['assertVisible', opened[surface]('home', 'Your Home')],
          ['hierarchy'],
          ...tapText(falcons),
          ['waitForAnimationToEnd', { timeout: 3000 }],
          ...tapText('Manage')
        ])
      })
    }
  })

  describe('pinUnderHeader', function () {
    it('keeps dragging past three on a page with slop until the anchor is pinned', async function () {
      const page = fakePage(slowPage)
      await pinUnderHeader(page.m, 'Throws Right')
      // Pinned 5 % of the screen (117) under the header's bottom (100).
      expect(Math.abs(1500 - page.offset() - 217)).lessThanOrEqual(1)
      expect(page.swipes.length).greaterThan(3)
      expect(page.swipes.length).lessThanOrEqual(PIN_DRAGS)
    })

    it('drags down to an anchor above its place', async function () {
      const page = fakePage(slowPage, 1400)
      await pinUnderHeader(page.m, 'Throws Right')
      expect(Math.abs(1500 - page.offset() - 217)).lessThanOrEqual(1)
      expect(page.swipes[0].endY).greaterThan(page.swipes[0].startY)
    })

    it('throws with the offset left after eight drags of a page that does not move', async function () {
      const page = fakePage(() => 0)
      let thrown: unknown
      try {
        await pinUnderHeader(page.m, 'Throws Right')
      } catch (error) {
        thrown = error
      }
      expect(String(thrown)).matches(
        /Throws Right is still 1283 from its place under the header after 8 drags/
      )
      expect(page.swipes.length).equals(PIN_DRAGS)
    })

    it('throws when the anchor or the header is missing', async function () {
      const page = fakePage(slowPage)
      let thrown: unknown
      try {
        await pinUnderHeader(page.m, 'Throws Left')
      } catch (error) {
        thrown = error
      }
      expect(String(thrown)).matches(/No Throws Left on screen/)
      try {
        await pinUnderHeader(page.m, 'Throws Right', { header: ['Teams'] })
      } catch (error) {
        thrown = error
      }
      expect(String(thrown)).matches(/No header \(Teams\)/)
    })
  })

  describe('tapUnderHeader', function () {
    it('taps a row clear of the header at once', async function () {
      const page = fakePage(slowPage, 1283)
      await tapUnderHeader(page.m, 'Throws Right', 'Throws Right')
      expect(page.taps).deep.equals(['Throws Right'])
      expect(page.swipes).deep.equals([])
    })

    it('pins again once when the row is under the header, then taps', async function () {
      // At 80, its top is under the header's bottom (100).
      const page = fakePage(slowPage, 1420)
      await tapUnderHeader(page.m, 'Throws Right', 'Throws Right')
      expect(page.swipes.length).greaterThan(0)
      expect(page.taps).deep.equals(['Throws Right'])
    })

    it('throws rather than tap a row a re-pin leaves under the bars', async function () {
      // Save sits under the tab bar whatever the page does.
      const page = fakePage(slowPage, 1283, () => [
        { text: 'Save', bounds: at(2210, 60) }
      ])
      let thrown: unknown
      try {
        await tapUnderHeader(page.m, 'Save', 'Throws Right')
      } catch (error) {
        thrown = error
      }
      expect(String(thrown)).matches(
        /Save is not clear of the header and bars after a re-pin \(at y 2210–2270, band 147–2153\)/
      )
      expect(page.taps).deep.equals([])
    })

    it('throws for a row not on screen', async function () {
      const page = fakePage(slowPage, 1283)
      let thrown: unknown
      try {
        await tapUnderHeader(page.m, 'Bats Left', 'Throws Right')
      } catch (error) {
        thrown = error
      }
      expect(String(thrown)).matches(/Bats Left .*not on screen/)
    })
  })

  describe('keyboardShown', function () {
    const sheet = (children: object[]): any => ({
      bounds: at(0, 2340),
      children: [{ text: 'Jersey Number', bounds: at(1800, 60) }, ...children]
    })

    it("is true with a node of Android's input method window", function () {
      expect(
        keyboardShownIn(
          sheet([
            {
              id: 'com.google.android.inputmethod.latin:id/keyboard_holder',
              bounds: at(1400, 940)
            }
          ])
        )
      ).equals(true)
      expect(
        keyboardShownIn(
          sheet([
            {
              id: 'com.samsung.android.honeyboard:id/keyboard',
              bounds: at(1400, 940)
            }
          ])
        )
      ).equals(true)
    })

    it('is true with an iOS keyboard on screen', function () {
      expect(
        keyboardShownIn(
          sheet([
            { type: 'Application', bounds: at(0, 2340) },
            { type: 'Keyboard', bounds: at(1400, 940) }
          ])
        )
      ).equals(true)
    })

    it('is true when the focused field rose by more than a fifth of the screen', function () {
      const tree = sheet([
        { type: 'EditText', focused: true, bounds: at(1100, 100) }
      ])
      expect(keyboardShownIn(tree, 1860)).equals(true)
      expect(keyboardShownIn(tree)).equals(false)
    })

    it('is false with the field focused where it sat and no keyboard', function () {
      const tree = sheet([
        { type: 'EditText', focused: true, bounds: at(1800, 100) }
      ])
      expect(keyboardShownIn(tree, 1860)).equals(false)
      expect(keyboardShownIn(sheet([]), 1860)).equals(false)
    })

    it('reads the phone and the rest position through the hierarchy', async function () {
      const m = {
        hierarchy: async () =>
          sheet([{ type: 'EditText', focused: true, bounds: at(1800, 100) }])
      }
      expect(await bottomOf(m, 'Jersey Number')).equals(1860)
      expect(await bottomOf(m, 'Last name')).equals(undefined)
      expect(await keyboardShown(m, 1860)).equals(false)
    })
  })

  describe('caretField', function () {
    const PLACEHOLDER = {
      text: 'Search players',
      type: 'StaticText',
      bounds: { x: 60, y: 100, width: 120, height: 20 }
    }
    const INPUT = {
      accessibilityText: 'Search players',
      type: 'TextField',
      bounds: { x: 20, y: 90, width: 340, height: 40 }
    }
    const root = (children: object[]): any => ({
      bounds: { x: 0, y: 0, width: 400, height: 800 },
      children
    })

    it("is the input's rectangle, not the placeholder's", function () {
      expect(caretField(root([PLACEHOLDER, INPUT]))).deep.equals({
        label: 'Search players',
        x: 20,
        y: 90,
        w: 340,
        h: 40
      })
    })

    it('is the node reporting focus when one does', function () {
      const focused = {
        type: 'EditText',
        focused: true,
        bounds: { x: 10, y: 300, width: 380, height: 50 }
      }
      expect(caretField(root([PLACEHOLDER, INPUT, focused]))).deep.include({
        x: 10,
        y: 300
      })
    })

    it('falls back to the largest labelled node, and to none', function () {
      const box = { text: 'Search players', bounds: INPUT.bounds }
      expect(caretField(root([PLACEHOLDER, box]))).deep.include({ w: 340 })
      expect(caretField(root([]))).equals(undefined)
    })

    it("counts the caret's pixels in the input, left of the placeholder", async function () {
      // The caret, 3 by 30, blinks at the input's left edge.
      const shot = png(400, 800, (x, y) =>
        x >= 25 && x < 28 && y >= 95 && y < 125 ? [52, 211, 153] : [0, 0, 0]
      )
      const m = {
        hierarchy: async () => root([PLACEHOLDER, INPUT]),
        waitForAnimationToEnd: async () => {},
        screenshot: async () => shot
      }
      expect(await caretSeen(m, [[52, 211, 153]])).equals(90)
    })

    it('scales by the root, not by a scroll view taller than the screen', async function () {
      // Add Existing Player on an iPhone: the list's content is 3228 pt tall.
      const shot = png(400, 800, (x, y) =>
        x >= 25 && x < 28 && y >= 95 && y < 125 ? [52, 211, 153] : [0, 0, 0]
      )
      const content = {
        type: 'Other',
        bounds: { x: 16, y: 131, width: 361, height: 3228 }
      }
      const m = {
        hierarchy: async () => root([content, PLACEHOLDER, INPUT]),
        waitForAnimationToEnd: async () => {},
        screenshot: async () => shot
      }
      expect(await caretSeen(m, SCORING_CARET)).equals(90)
    })

    it('blends a colour over the field at each step of its fade', function () {
      expect(fadesOver([52, 211, 153], [36, 59, 48])).deep.equals([
        [40, 97, 74],
        [44, 135, 101],
        [48, 173, 127],
        [52, 211, 153]
      ])
    })

    it('counts a scoring caret caught a quarter of the way into its fade', async function () {
      // The iPhone's screenshot: the input #243b30, the caret (39, 97, 73).
      const shot = png(400, 800, (x, y) =>
        x >= 25 && x < 28 && y >= 95 && y < 125 ? [39, 97, 73] : [36, 59, 48]
      )
      const m = {
        hierarchy: async () => root([PLACEHOLDER, INPUT]),
        waitForAnimationToEnd: async () => {},
        screenshot: async () => shot
      }
      expect(await caretSeen(m, SCORING_CARET)).equals(90)
      expect(await caretSeen(m, [[52, 211, 153]])).equals(0)
    })

    it('finds no caret without a field', async function () {
      const m = {
        hierarchy: async () => root([]),
        waitForAnimationToEnd: async () => {}
      }
      expect(await caretSeen(m, [[52, 211, 153]])).equals(0)
    })
  })
  describe('waitForLabel', function () {
    const tree = (...texts: string[]): object => ({
      bounds: at(0, 2340),
      children: texts.map((text, i) => ({ text, bounds: at(100 * i, 60) }))
    })

    it('answers found once a later read shows the label', async function () {
      const reads = [
        tree('Add Person to Team'),
        tree('Added Corbin B to the roster.')
      ]
      let i = 0
      const m = {
        hierarchy: async () => reads[Math.min(i++, reads.length - 1)]
      }
      const got = await waitForLabel(m, /Added Corbin B/, 5000, 1)
      expect(got).deep.equals({ found: true, seen: ['Add Person to Team'] })
      expect(i).equals(2)
    })

    it('answers what it read, each once, when the time runs out', async function () {
      let clock = 0
      const m = {
        hierarchy: async () => {
          clock += 100
          return tree('Add Person to Team', 'Something went wrong')
        }
      }
      const got = await waitForLabel(m, /Added/, 250, 1, () => clock)
      expect(got).deep.equals({
        found: false,
        seen: ['Add Person to Team', 'Something went wrong']
      })
    })

    it('keeps at most 40 labels', async function () {
      const many = Array.from({ length: 50 }, (_, i) => `row ${i}`)
      const m = { hierarchy: async () => tree(...many) }
      const got = await waitForLabel(m, /never/, 0, 1)
      expect(got.found).equals(false)
      expect(got.seen).has.length(40)
    })
  })
})
