import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import {
  APP_CARET,
  caretSeen,
  headerBottom,
  openFalcons,
  openRosters,
  phoneScreen,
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
    const [red, green, blue] = APP_CARET[0]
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
})
