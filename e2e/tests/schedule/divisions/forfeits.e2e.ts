import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type WebSession } from '../../../core/spec'
import { boxNonce } from '../../../rigs/nonceBox'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  apiAs,
  contains,
  type Division,
  divisionOf,
  holding,
  rows,
  scrollTo,
  signedIn,
  visit,
  WORLD
} from './divisionWeb'

/**
 * A division admin's forfeit and double forfeit, on the
 * `division-refinements` world in a browser. Forfeits are entered through
 * the API alone (no screen enters one): Demo Eagles forfeit the Hawks' game
 * of yesterday, which nobody scored, Demo Comets forfeit the final they won
 * 6–1 at home, and both sides of the Hawks' game against the Comets two days
 * ahead forfeit. The standings count the two forfeits whose games have
 * started and not the double forfeit still ahead, the played game's header
 * reads "FORFEIT 7–0" over the official score with the box score's
 * "Forfeit: 7–0" line, the unplayed one reads "FORFEIT 7–0", the Hawks'
 * result pills read the forfeits, Game Settings' swap hint does not call the
 * forfeit "scored outside TeamStation", and Home's Recent game stays the
 * game played, not the one forfeited ahead of its start.
 *
 * The league plays `usaSoftball.slowpitch.mens.C`, whose forfeit is 7–0.
 * The world's names carry its nonce and its dates move with the day it was
 * seeded, so the goldens mask both.
 */

const SIZE = { width: 1280, height: 800 }

/** Game Settings' swap hint for a game whose result was not scored here. */
const SWAP_HINT =
  "This game's result was not scored play by play in TeamStation, so home and away cannot be swapped here."

/** Team, division and league tiles, tinted by the world's new ids. */
const EMBLEMS = [{ css: '[data-testid="emblem"]', every: true }]
/** The world's names, which carry its nonce: marked by `markNames`. */
const NAMES = [{ css: '[data-e2e-mask="name"]', every: true }]

/** Marks every element whose own text holds the world's nonce. */
async function markNames(web: WebSession, nonce: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const nonce = ${scriptLiteral(nonce)}
      for (const node of document.querySelectorAll('body *'))
        if (Array.from(node.childNodes).some(child =>
          child.nodeType === 3 && String(child.textContent).includes(nonce)))
          node.setAttribute('data-e2e-mask', 'name')`
  })
}

/** Lets the screen finish drawing before a frame is kept. */
async function settle(web: WebSession): Promise<void> {
  await web.m.waitForAnimationToEnd()
}

/** The browser's frame, kept as the run's `name`. */
async function keep(s: Division, web: WebSession, name: string): Promise<void> {
  writeFileSync(s.ctx.artifact(name), await web.m.screenshot())
}

interface Standing {
  teamId: string
  w: number
  l: number
  t: number
  played: number
  runsFor: number
  runsAgainst: number
}

async function standings(s: Division): Promise<Map<string, Standing>> {
  const answer = await apiAs(
    s.ctx,
    s.world,
    'admin',
    'GET',
    `/divisions/${s.ids.division}/standings`
  )
  expect(answer.status, 'the standings').equals(200)
  return new Map((answer.body as Standing[]).map(row => [row.teamId, row]))
}

async function forfeit(
  s: Division,
  gameId: string,
  body: { forfeitingTeamId: string } | { both: true }
): Promise<any> {
  const answer = await apiAs(
    s.ctx,
    s.world,
    'admin',
    'POST',
    `/games/${gameId}/forfeit`,
    body
  )
  expect(answer.status, `the forfeit of ${gameId}`).equals(200)
  return answer.body
}

export default defineHarness({
  id: 'schedule/divisions/forfeits',
  title:
    "A division admin's forfeit and double forfeit count in the standings and read on the game's header, box score and result pill, on the web",
  kind: 'e2e',
  covers: [
    'src/server/routes/forfeit.ts',
    'src/server/games/officialResult.ts',
    'src/common/officialResult.ts',
    'src/common/divisionStandings.ts',
    'src/server/stats/divisionTeams.ts',
    'src/server/stats/records.ts',
    'src/app/screens/format.ts',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/common/scoring/playsLost.ts',
    'src/server/routes/divisions.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  exclusive: false,
  scenarios: {
    'single-and-double': async ctx => {
      const s = await divisionOf(ctx)
      const { Hawks, Eagles, Comets } = s.ids
      const preset = await apiAs(
        ctx,
        s.world,
        'admin',
        'PUT',
        `/groups/league/${s.ids.league}`,
        { gameRules: { preset: 'usaSoftball.slowpitch.mens.C' } }
      )
      expect(preset.status, 'the league preset').equals(200)
      // The played game is the admin's newest, inside Home's three days; the
      // Eagles' game started yesterday, and the double forfeit is entered
      // ahead of its start, so it is not played (nor counted) yet and the
      // Hawks' streak (by start) always ends on the win.
      await rows(
        ctx,
        "update games set start_at = now() - interval '2 hours' where id = $1",
        [s.ids.cometsHawks]
      )
      await rows(
        ctx,
        "update games set start_at = now() + interval '2 days' where id = $1",
        [s.ids.managedGame]
      )
      await rows(
        ctx,
        "update games set start_at = now() - interval '1 day' where id = $1",
        [s.ids.game]
      )
      const before = await standings(s)
      const single = await forfeit(s, s.ids.game, { forfeitingTeamId: Eagles })
      expect(single.officialResult).deep.equals({
        kind: 'forfeit',
        forfeitingTeamId: Eagles,
        homeScore: 7,
        awayScore: 0,
        doubleForfeit: null
      })
      const played = await forfeit(s, s.ids.cometsHawks, {
        forfeitingTeamId: Comets
      })
      expect(played.officialResult).deep.equals({
        kind: 'forfeit',
        forfeitingTeamId: Comets,
        homeScore: 0,
        awayScore: 7,
        doubleForfeit: null
      })
      const both = await forfeit(s, s.ids.managedGame, { both: true })
      expect(both.officialResult).deep.equals({
        kind: 'doubleForfeit',
        forfeitingTeamId: null,
        homeScore: 0,
        awayScore: 0,
        doubleForfeit: 'lossForBoth'
      })
      const detail = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/games/${s.ids.cometsHawks}`
      )
      // The detail keeps the played 6–1 beside the official result.
      expect(detail.body).deep.includes({ homeScore: 6, awayScore: 1 })

      const admin = await signedIn(ctx, 'admin', SIZE)
      await visit(ctx, admin, `/divisions/${s.ids.division}?tab=standings`)
      await contains(admin, s.names.Foxes)
      await settle(admin)
      await markNames(admin, s.world.nonce)
      await boxNonce(admin, s.world.nonce)
      await ctx.checkpoint('forfeit-standings', {
        expect: [{ text: holding(s.names.Hawks) }],
        readBack: async () => {
          const after = await standings(s)
          const moved = (id: string): Record<string, number> => {
            const a = after.get(id)
            const b = before.get(id)
            if (a == null || b == null) throw new Error(`no standing for ${id}`)
            return {
              w: a.w - b.w,
              l: a.l - b.l,
              t: a.t - b.t,
              played: a.played - b.played,
              runsFor: a.runsFor - b.runsFor,
              runsAgainst: a.runsAgainst - b.runsAgainst
            }
          }
          // Hawks: a forfeit win over the Eagles (7–0) and the 1–6 loss now
          // a 7–0 win: one more played. The double forfeit two days ahead is
          // not played yet, so it is no loss and no game played.
          expect(moved(Hawks)).deep.equals({
            w: 2,
            l: -1,
            t: 0,
            played: 1,
            runsFor: 13,
            runsAgainst: -6
          })
          expect(moved(Eagles)).deep.equals({
            w: 0,
            l: 1,
            t: 0,
            played: 1,
            runsFor: 0,
            runsAgainst: 7
          })
          expect(moved(Comets)).deep.equals({
            w: -1,
            l: 1,
            t: 0,
            played: 0,
            runsFor: -6,
            runsAgainst: 6
          })
        },
        golden: { mask: [...NAMES, ...EMBLEMS] }
      })
      await keep(s, admin, 'forfeit-standings-after.png')

      await visit(ctx, admin, `/games/${s.ids.cometsHawks}`)
      await contains(admin, 'FORFEIT 7–0')
      await contains(admin, 'Forfeit: 7–0')
      await settle(admin)
      await markNames(admin, s.world.nonce)
      await boxNonce(admin, s.world.nonce)
      await ctx.checkpoint('game-header', {
        expect: [
          { text: holding('FORFEIT 7–0') },
          { id: 'box-official-result' }
        ],
        golden: {
          mask: [
            ...NAMES,
            ...EMBLEMS,
            { id: 'event-hero-date' },
            { id: 'event-hero-time' }
          ]
        }
      })
      await keep(s, admin, 'game-header-after.png')

      await visit(ctx, admin, `/games/${s.ids.game}`)
      await ctx.checkpoint('unplayed-header', {
        expect: [{ text: holding('FORFEIT 7–0'), timeout: 30000 }]
      })

      await visit(ctx, admin, `/teams/${Hawks}?tab=schedule`)
      await contains(admin, 'W 7–0 · Forfeit')
      await settle(admin)
      await ctx.checkpoint('team-pill', {
        expect: [
          { text: holding('W 7–0 · Forfeit') },
          { text: holding('L · Double forfeit') }
        ]
      })
      await keep(s, admin, 'team-pill-after.png')

      await visit(ctx, admin, `/games/${s.ids.cometsHawks}/settings`)
      await contains(admin, 'Swap home and away')
      await contains(admin, SWAP_HINT)
      // The hint is under the details card.
      await scrollTo(admin, holding(SWAP_HINT))
      await settle(admin)
      await ctx.checkpoint('swap-hint', {
        expect: [
          {
            text: holding(SWAP_HINT)
          },
          { text: holding('scored outside TeamStation'), absent: true }
        ]
      })
      await keep(s, admin, 'swap-hint-after.png')

      await visit(ctx, admin, '/')
      await contains(admin, 'FORFEIT 7–0')
      await settle(admin)
      await ctx.checkpoint('home-card', {
        expect: [{ text: holding('FORFEIT 7–0') }],
        readBack: async () => {
          const recent = await apiAs(
            ctx,
            s.world,
            'admin',
            'GET',
            '/events?played=1&limit=1'
          )
          expect(recent.status, 'the recent game').equals(200)
          const body = recent.body
          const items: any[] = Array.isArray(body) ? body : body.items
          expect(items.map(item => item.id)).deep.equals([s.ids.cometsHawks])
        }
      })
      await keep(s, admin, 'home-card-after.png')
    }
  }
})
