import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../core/spec'
import { fieldGeometry } from '../scoring/phoneWebScorer'
import { tapPoint } from '../tapPoint'
import { fakeWeb, meshSession } from '../umpires/web.test'
import {
  dragPhoneRunner,
  FIELDING,
  onBase,
  openSignedIn,
  phonePlayer,
  pitchSelector,
  playerPoint,
  SCORING_WINDOW
} from './scoringRunner'

const ORIGIN = 'https://stack.example.test'

describe('the scoring runner rig', function () {
  describe('pitchSelector', function () {
    it("taps a browser's pitch button itself, not the label inside it", function () {
      // The label has pointer-events none, so a text match is never actionable.
      expect(pitchSelector('web-chromium', 'Ball')).deep.equals({
        css: '[aria-label="Ball"]:not([aria-hidden="true"] *)'
      })
    })

    it("matches a phone browser's pitch button by its text", function () {
      expect(pitchSelector('web-safari-ios', 'Called Strike')).deep.equals({
        text: '^Called Strike$'
      })
    })
  })

  describe('onBase', function () {
    // The scoreboard's accessible summary, as the app reads it out.
    const SUMMARY =
      'Visitors mx8lyf7n 0 · Hosts mx8lyf7n 0 · Top 1st · 0 balls 0 strikes 0 outs · Pitches 4 · Batter Visitor 02 right handed · Pitcher Host 01 · first base Visitor 01 · second base empty · third base empty'

    it('matches the summary naming the runner on that base', function () {
      expect(
        new RegExp(`^(?:${onBase('first', 'Visitor 01')})$`, 's').test(SUMMARY)
      ).equals(true)
    })

    it('matches a runner on third, where the summary ends', function () {
      expect(
        new RegExp(`^(?:${onBase('third', 'Visitor 03')})$`, 's').test(
          SUMMARY.replace('third base empty', 'third base Visitor 03')
        )
      ).equals(true)
    })

    it('does not match an empty base or another runner', function () {
      expect(
        new RegExp(`^(?:${onBase('second', 'Visitor 01')})$`, 's').test(SUMMARY)
      ).equals(false)
      expect(
        new RegExp(`^(?:${onBase('first', 'Visitor 02')})$`, 's').test(SUMMARY)
      ).equals(false)
    })
  })

  describe('FIELDING', function () {
    it("names the world's fielders by position, P to RF", function () {
      expect(FIELDING['Host 06']).equals('SS')
      expect(FIELDING['Host 08']).equals('CF')
    })
  })

  describe('the players on a phone, by their places', function () {
    const FIELD = { x: 0, y: 119, width: 393, height: 641 }

    /** A phone whose page lists the field as one picture, as Safari does. */
    function phone(children: unknown[]): { m: any; drags: any[] } {
      const drags: any[] = []
      return {
        drags,
        m: {
          hierarchy: async () => ({ children: [{ children }] }),
          dragAndDrop: async (drag: unknown) => {
            drags.push(drag)
          }
        }
      }
    }
    const picture = { text: 'Baseball field', bounds: FIELD }
    const xy = ({ point }: { point: string }): number[] =>
      point.split(',').map(Number)

    it('finds the runner on each base and the fielders where they stand', function () {
      const [first, second, third] = ['R1', 'R2', 'R3'].map(base =>
        playerPoint(FIELD, base)
      )
      expect(first.x).greaterThan(second.x)
      expect(third.x).lessThan(second.x)
      expect(second.y).lessThan(first.y)
      expect(playerPoint(FIELD, '3B').x).closeTo(111, 3)
      expect(playerPoint(FIELD, '3B').y).closeTo(427, 3)
    })

    it('finds nobody at a position no one plays', function () {
      expect(() => playerPoint(FIELD, 'DH')).throws('No player plays DH')
    })

    it('presses a player at a whole pixel of the field the page lists', async function () {
      const [x, y] = xy(await phonePlayer(phone([picture]).m, '3B'))
      expect(x).closeTo(111, 3)
      expect(y).closeTo(427, 3)
    })

    it('fails where the page lists no field', async function () {
      let said = ''
      await phonePlayer(phone([{ text: 'Baseball field' }]).m, '3B').catch(
        (error: unknown) => {
          said = (error as Error).message
        }
      )
      expect(said).equals('The page lists no Baseball field')
    })

    it('drops a runner on Safe at the next base, or at his own', async function () {
      const { m, drags } = phone([picture])
      await dragPhoneRunner(m, 1, 'next')
      await dragPhoneRunner(m, 1, 'stay')
      const { targets } = fieldGeometry(FIELD)
      const from = tapPoint(playerPoint(FIELD, 'R1'))
      expect(drags.map(drag => [drag.from, drag.to])).deep.equals([
        [from, tapPoint(targets(2).safe)],
        [from, tapPoint(targets(1).safe)]
      ])
    })
  })

  describe('openSignedIn', function () {
    /** A run on `surface` over one fake browser, and what it was asked for. */
    function run(surface: string): {
      ctx: HarnessContext
      web: ReturnType<typeof meshSession>
      asked: unknown[][]
    } {
      const web = meshSession(fakeWeb(''))
      const asked: unknown[][] = []
      const ctx = {
        surface,
        stack: { origin: ORIGIN },
        browser: async (...args: unknown[]) => {
          asked.push(['browser', ...args])
          return web
        },
        mobileBrowser: async (...args: unknown[]) => {
          asked.push(['mobileBrowser', ...args])
          return web.m
        },
        signIn: async (role: string, m: unknown) => {
          asked.push(['signIn', role, m === web.m])
        }
      }
      return { ctx: ctx as unknown as HarnessContext, web, asked }
    }

    it('asks for a browser any Mason mesh serves, with no script before the page, and reads no puppeteer page', async function () {
      const { ctx, web, asked } = run('web-chromium')
      // A mesh session's `page` throws, so reading it would fail here.
      expect(await openSignedIn(ctx, '/games/gam_1/score')).equals(web.m)
      expect(asked).deep.equals([
        ['browser', SCORING_WINDOW],
        ['signIn', 'scorer', true]
      ])
      expect(web.calls).deep.equals([
        ['openLink', { link: `${ORIGIN}/sign-in` }],
        ['openLink', { link: `${ORIGIN}/games/gam_1/score` }]
      ])
    })

    it("opens the phone's own browser on Safari", async function () {
      const { ctx, web, asked } = run('web-safari-ios')
      expect(await openSignedIn(ctx, '/node')).equals(web.m)
      expect(asked).deep.equals([
        ['mobileBrowser', 'phone', `${ORIGIN}/sign-in`],
        ['signIn', 'scorer', true]
      ])
      expect(web.calls).deep.equals([
        ['openLink', { link: `${ORIGIN}/node`, browser: true }]
      ])
    })
  })
})
