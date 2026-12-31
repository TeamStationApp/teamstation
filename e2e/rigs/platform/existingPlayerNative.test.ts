import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import {
  APP_CARET,
  caretField,
  caretPixels,
  caretSeen,
  fadesOver,
  headerBottom,
  openFalcons,
  openRosters,
  phoneScreen,
  SCORING_CARET,
  screenOf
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
  describe('phoneScreen', function () {
    const page = { bounds: at(-900, 9000) }

    it("is the root's bounds, whatever is scrolled on it", function () {
      const bounds = at(0, 2340)
      expect(phoneScreen({ bounds, children: [page] })).equals(bounds)
    })

    it('is the largest window where the root has no bounds', function () {
      const bounds = at(0, 2340)
      const windows = [{ bounds: at(0, 80) }, { bounds, children: [page] }]
      expect(phoneScreen({ children: windows })).equals(bounds)
      expect(phoneScreen({ bounds: at(0, 0), children: windows })).equals(
        bounds
      )
    })

    it('is unknown in a tree without bounds', function () {
      expect(phoneScreen({ children: [{ text: 'Back' }] })).equals(undefined)
      expect(phoneScreen({})).equals(undefined)
    })
  })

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

  describe('screenOf', function () {
    const list = { bounds: { x: 16, y: 123, width: 361, height: 3406 } }

    const app = {
      type: 'Application',
      bounds: { x: 0, y: 0, width: 393, height: 852 },
      children: [list]
    }

    it('answers the Application, not a list taller than the screen', function () {
      expect(screenOf(app)).deep.equals({ width: 393, height: 852 })
    })

    it('answers the Application under a root that has no bounds', function () {
      // A cloud iPhone's tree starts at an unbounded AppiumAUT.
      expect(screenOf({ type: 'AppiumAUT', children: [app] })).deep.equals({
        width: 393,
        height: 852
      })
    })

    it('answers the largest bounds where there is no Application', function () {
      const window = { bounds: { x: 0, y: 0, width: 412, height: 915 } }
      const size = { width: 412, height: 915 }
      expect(screenOf({ children: [window] })).deep.equals(size)
      const empty = { x: 0, y: 0, width: 0, height: 0 }
      expect(screenOf({ bounds: empty, children: [window] })).deep.equals(size)
    })

    it('answers no size for a tree that has no bounds', function () {
      expect(screenOf({ type: 'Root' })).deep.equals({ width: 0, height: 0 })
    })
  })

  it('finds the caret in a field over a list taller than the screen', async function () {
    const png = new PNG({ width: 393, height: 852 })
    png.data.fill(255)
    const [red, green, blue] = APP_CARET[APP_CARET.length - 1]
    for (let y = 505; y < 527; y++)
      for (let x = 60; x < 62; x++)
        png.data.set([red, green, blue], (y * png.width + x) * 4)
    const screen = { x: 0, y: 0, width: 393, height: 852 }
    const phone = {
      waitForAnimationToEnd: async () => {},
      screenshot: async () => PNG.sync.write(png),
      hierarchy: async () => ({
        type: 'Application',
        bounds: screen,
        children: [
          { type: 'Other', bounds: { ...screen, height: 3406 } },
          {
            text: 'Search players',
            bounds: { x: 59, y: 493, width: 313, height: 44 }
          }
        ]
      })
    }
    expect(await caretSeen(phone, APP_CARET)).equals(44)
  })

  describe('the tab steps', function () {
    const nonce: Pick<FixtureManifest, 'nonce'> = { nonce: 'n1' }
    const world = nonce as FixtureManifest
    const falcons = 'Ridgeview Falcons n1'

    /** A device that records each command; its screen shows the Falcons. */
    function device(shown: unknown[] = []): { m: any; steps: unknown[] } {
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
            return { children: [{ text: falcons }, ...shown] }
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
          ['hierarchy'],
          ...tapText('Manage')
        ])
      })

      it(`opens the Team tab on ${surface}, not the header's pill that reads Team too`, async function () {
        const { m, steps } = device([
          { id: 'hero-kind-pill', text: 'Team', bounds: at(300, 21) },
          {
            id: 'pill-slot',
            bounds: { x: 121, y: 440, width: 64, height: 49 },
            children: [{ text: 'Schedule' }]
          },
          {
            id: 'pill-slot',
            bounds: { x: 185, y: 440, width: 64, height: 49 },
            children: [{ text: 'Team' }]
          }
        ])
        await openFalcons(ctx(surface), m, 'app.id', world, 'Team')
        expect(steps.slice(-2)).deep.equals([
          ['tapOn', { point: '217,465', retryTapIfNoChange: false }],
          ['waitForAnimationToEnd', { timeout: 1500 }]
        ])
      })
    }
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

    it('is the node reporting focus over the label, not one elsewhere', function () {
      const focused = {
        type: 'EditText',
        focused: true,
        bounds: { x: 10, y: 85, width: 380, height: 50 }
      }
      expect(caretField(root([PLACEHOLDER, INPUT, focused]))).deep.include({
        x: 10,
        y: 85
      })
      const elsewhere = { ...focused, bounds: { ...focused.bounds, y: 300 } }
      expect(caretField(root([elsewhere, PLACEHOLDER, INPUT]))).deep.include({
        x: 20,
        y: 90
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

    it("counts the app's caret mid-fade over its white field, and no blank field", async function () {
      const phone = (caret: [number, number, number]): any => ({
        hierarchy: async () => root([PLACEHOLDER, INPUT]),
        waitForAnimationToEnd: async () => {},
        screenshot: async () =>
          png(400, 800, (x, y) =>
            x >= 25 && x < 28 && y >= 95 && y < 125 ? caret : [255, 255, 255]
          )
      })
      expect(await caretSeen(phone([161, 181, 248]), APP_CARET)).equals(90)
      expect(await caretSeen(phone([255, 255, 255]), APP_CARET)).equals(0)
    }).timeout(20_000)

    it("takes no letter of the placeholder for the caret, whatever its edges' colour", async function () {
      // Upright strokes in a caret colour, 12 high, as the placeholder's are.
      const letters = (x: number, y: number): boolean =>
        x >= 40 && x < 160 && x % 8 < 2 && y >= 104 && y < 116
      const shotWith = (caret: boolean): Buffer =>
        png(400, 800, (x, y) =>
          letters(x, y) || (caret && x >= 25 && x < 28 && y >= 98 && y < 119)
            ? [40, 97, 74]
            : [36, 59, 48]
        )
      const field = { x: 20, y: 90, w: 340, h: 40 }
      const screen = { width: 400, height: 800 }
      expect(caretPixels(shotWith(false), field, screen, SCORING_CARET)).equals(
        0
      )
      expect(caretPixels(shotWith(true), field, screen, SCORING_CARET)).equals(
        63
      )
    })

    it('finds no caret without a field', async function () {
      const m = {
        hierarchy: async () => root([]),
        waitForAnimationToEnd: async () => {}
      }
      expect(await caretSeen(m, [[52, 211, 153]])).equals(0)
    })
  })
})
