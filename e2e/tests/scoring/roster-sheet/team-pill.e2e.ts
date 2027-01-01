import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  hold,
  moveTo,
  openScoringScreen,
  rect,
  release,
  restingRect,
  type ScoringScreen,
  shot,
  shown,
  type Size,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * The roster sheet's team pill: Away and Home, each half naming its team,
 * spans the sheet's full width with its captions centred above the halves,
 * no team name stands loose outside it, and both pills sit whole in the
 * editor's top area. Tapping the right half picks the home team; dragging
 * back across picks away.
 */

/** The batting lineup's text, which differs between the teams. */
async function lineup(s: ScoringScreen): Promise<string> {
  // One team's list fades into the other's: the one that is staying.
  return await s.page.$eval(
    '[aria-label="Batting lineup"]:not([aria-hidden="true"] *)',
    n => String(n.textContent)
  )
}

async function pill(ctx: HarnessContext, size: Size): Promise<void> {
  const s = await openScoringScreen(ctx, { size })
  await tap(s, 'Open scoring menu')
  await tap(s, 'Set Team Rosters')
  await shown(s, '[data-testid="Roster selector captions"]')
  const footer = await restingRect(s, '[data-testid="Roster footer"]')
  const away = await rect(s, '[aria-label="Away Team"]')
  const home = await rect(s, '[aria-label="Home Team"]')
  const captions = await s.page.$$eval(
    '[data-testid="Roster selector captions"] > * > *',
    nodes =>
      nodes.map(n => {
        const r = n.getBoundingClientRect()
        return {
          text: n.textContent,
          centre: r.x + r.width / 2,
          bottom: r.bottom
        }
      })
  )
  await ctx.checkpoint(
    'full-width-pill',
    {
      readBack: async () => {
        expect(away.x).closeTo(footer.x, 1)
        expect(home.x + home.width).closeTo(footer.x + footer.width, 1)
        expect(
          await s.page.$eval('[aria-label="Away Team"]', n => n.textContent)
        ).equals('Owls')
        expect(
          await s.page.$eval('[aria-label="Home Team"]', n => n.textContent)
        ).equals('Hawks')
        // "Away" and "Home" sit above their halves, centred on them.
        expect(captions.map(c => c.text)).deep.equals(['Away', 'Home'])
        expect(captions[0].centre).closeTo(away.x + away.width / 2, 2)
        expect(captions[1].centre).closeTo(home.x + home.width / 2, 2)
        for (const caption of captions)
          expect(caption.bottom).at.most(Math.min(away.y, home.y))
        // No team name stands on its own outside the pill. Only what shows
        // counts: the scorer's home, which lists both teams, stays mounted
        // hidden under the scoring screen.
        const loose = await s.page.$$eval(
          'body *',
          nodes =>
            nodes.filter(
              n =>
                n.children.length === 0 &&
                ['Owls', 'Hawks'].includes(String(n.textContent)) &&
                n.closest('[role="tab"]') == null &&
                n.checkVisibility({
                  visibilityProperty: true,
                  opacityProperty: true
                })
            ).length
        )
        expect(loose).equals(0)
        // Both pills show whole inside the editor's top area.
        const top = await rect(s, '[data-testid="Roster editor top"]')
        for (const tab of ['Away Team', 'Lineup', 'Defense']) {
          const r = await rect(s, `[aria-label="${tab}"]`)
          expect(r.y).at.least(top.y - 0.5)
          expect(r.y + r.height).at.most(top.y + top.height + 0.5)
        }
      }
    },
    s.m
  )
  await shot(s, `roster-pill-${size.width}`)
  // Tapping the right half picks the home team; dragging back picks away.
  await tap(s, 'Lineup')
  await rosterPane(s.page, 'Lineup')
  await shown(s, '[aria-label="Batting lineup"]')
  const awayLineup = await lineup(s)
  await tap(s, 'Home Team')
  await rosterPane(s.page, 'Home Team')
  await ctx.checkpoint(
    'home-picked',
    {
      readBack: async () => {
        expect(await lineup(s)).not.equals(awayLineup)
      }
    },
    s.m
  )
  // Measured again: choosing a side can scroll the top of the editor.
  const from = await restingRect(s, '[aria-label="Home Team"]')
  const to = await rect(s, '[aria-label="Away Team"]')
  await hold(s, { x: from.x + from.width / 2, y: from.y + from.height / 2 })
  await moveTo(s, { x: to.x + to.width / 2, y: to.y + to.height / 2 }, 8)
  await release(s)
  await rosterPane(s.page, 'Away Team')
  await ctx.checkpoint(
    'away-dragged-back',
    {
      readBack: async () => {
        expect(await lineup(s)).equals(awayLineup)
      }
    },
    s.m
  )
  await tap(s, 'Back')
}

export default defineHarness({
  id: 'scoring/roster-sheet/team-pill',
  title:
    'The roster sheet names the teams inside a full-width Away/Home pill, picked by tap or drag',
  kind: 'e2e',
  covers: ['src/app/scoring/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws its field in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'portrait-390x844': async ctx => {
      await pill(ctx, { width: 390, height: 844 })
    },
    'landscape-844x390': async ctx => {
      await pill(ctx, { width: 844, height: 390 })
    }
  }
})
