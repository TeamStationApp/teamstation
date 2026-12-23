import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { type StatsPhone, statsReader } from '../../../rigs/people/statsPhone'
import {
  reads,
  topToBottom,
  totalsShown
} from '../../../rigs/people/statsPhoneLogic'

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * A tap on the name `text` opens the page of `player`: their name, and the
 * filter only a player's page has. In Safari the name is scrolled clear of
 * the page's own bars first, or the tap would land on a tab.
 */
async function opensPlayer(
  ctx: HarnessContext,
  id: string,
  text: string,
  player: string,
  phone: StatsPhone
): Promise<void> {
  if (phone.native) await phone.m.tapOn({ text })
  else await phone.tapClear(text)
  await ctx.checkpoint(id, {
    expect: [{ text: '.*Filter.*', timeout: 10000 }],
    readBack: async () => {
      const page = await phone.nodes()
      expect(
        page.some(node => node.text === 'Filter stats'),
        `a tap on ${player} opens a player's page`
      ).equals(true)
      expect(
        page.some(node => (node.text ?? '').includes(player)),
        `the page is ${player}'s`
      ).equals(true)
    }
  })
}

/**
 * The stats tables on an iPhone, in the app and in Safari, as the
 * `stats-tables` world's reader (a site administrator, who reads every
 * name in full, and coach of the Valley Pines) reads them: every table wide
 * enough to scroll sideways keeps its names while the figures scroll, the
 * box score totals its batting and pitching, and a player's stats are
 * tables, a team a row, newest first, narrowed by a filter. The replay's
 * line score is `people/stats/replay-line-score`, which needs the GPU; the
 * coach's Box Score tab, the app's alone, is
 * `people/stats/frozen-tables-coach`.
 */
export default defineHarness({
  id: 'people/stats/frozen-tables',
  title:
    'Wide stats tables keep their names while the figures scroll, and the box score totals each table',
  kind: 'e2e',
  covers: [
    'src/app/components/FrozenNameTable.tsx',
    'src/app/components/StatisticsTable.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/server/routes/stats.ts'
  ],
  stack: 'isolated',
  fixtures: ['stats-tables'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    team: async ctx => {
      const { world, phone } = await statsReader(ctx)
      await phone.open(`/teams/${world.ids.homeTeam}?tab=stats`, 'Batting')
      const batting = await phone.sideways('Open Mookie Betts', 'PIK')
      await ctx.checkpoint('team-batting-scrolled', {
        expect: [{ text: 'PIK' }],
        readBack: async () => {
          expect(batting.reached, 'PIK scrolled into view').equals(true)
          expect(batting.held, 'Mookie Betts stays at the left').equals(true)
        }
      })
      // He bats as well: on a short phone his batting row is on screen here.
      await phone.reach('IP')
      // Clear of the browser's bars, so the row below the head is the pitcher's.
      await phone.page(true)
      const pitching = await phone.sideways('Open Tyler Glasnow', 'BAA', true)
      await ctx.checkpoint('team-pitching-scrolled', {
        expect: [{ text: 'BAA' }],
        readBack: async () => {
          expect(pitching.reached, 'BAA scrolled into view').equals(true)
          expect(pitching.held, 'Tyler Glasnow stays at the left').equals(true)
        }
      })
      // A name opens the player.
      const name = await phone.reach('Open Tyler Glasnow', true)
      await opensPlayer(
        ctx,
        'team-name-opens-player',
        name.text!,
        'Tyler Glasnow',
        phone
      )
    },

    division: async ctx => {
      const { world, phone } = await statsReader(ctx)
      await phone.open(
        `/divisions/${world.ids.division}?tab=stats`,
        '.*BATTING.*'
      )
      const batting = await phone.sideways('Open Juan Soto', 'PIK')
      await ctx.checkpoint('division-batting-scrolled', {
        expect: [{ text: 'PIK' }],
        readBack: async () => {
          expect(batting.reached, 'PIK scrolled into view').equals(true)
          expect(batting.held, 'Juan Soto stays at the left').equals(true)
        }
      })
    },

    'box-totals': async ctx => {
      const { world, phone } = await statsReader(ctx)
      const route = `/games/${world.ids.boxScoreGame}?tab=boxScore`
      await phone.open(route, '.*Batting.*')
      await ctx.checkpoint('box-score', { expect: [{ text: '.*Batting.*' }] })
      const batting = await phone.sideways('Juan Soto', 'AVG')
      const totals = (await phone.nodes()).filter(n => n.text === 'Totals')
      await ctx.checkpoint('box-score-scrolled', {
        expect: [{ text: 'AVG' }],
        readBack: async () => {
          expect(batting.reached, 'AVG scrolled into view').equals(true)
          expect(batting.held, 'Juan Soto stays at the left').equals(true)
          expect(
            totals.length,
            'Totals rows under batting and pitching'
          ).at.least(2)
        }
      })
      // Every table's own Totals, on screen, clear of the bars, read by the
      // figure only that table's row has: down the page a step at a time.
      await phone.open(route, '.*Batting.*')
      const { width, height } = phone.screen
      const tables = new Map([
        ['.333', 'box-valley-pines-batting-totals'],
        ['3.0', 'box-valley-pines-pitching-totals'],
        ['.200', 'box-harbor-hawks-batting-totals'],
        ['2.0', 'box-harbor-hawks-pitching-totals']
      ])
      const captured = new Set<string>()
      for (let i = 0; i < 16 && captured.size < tables.size; i++) {
        await sleep(900)
        const all = await phone.nodes()
        const clear = phone.native
          ? { top: 200, bottom: 110 }
          : phone.clearIn(all)
        for (const name of totalsShown(
          all,
          tables,
          clear.top,
          height - clear.bottom
        ))
          if (!captured.has(name)) {
            captured.add(name)
            await ctx.checkpoint(name, { expect: [{ text: 'Totals' }] })
          }
        await phone.m.swipe({
          startX: Math.round(width * 0.1),
          startY: Math.round(height * 0.7),
          endX: Math.round(width * 0.1),
          endY: Math.round(height * 0.45),
          // Slower than this, Safari takes it for a press and selects text.
          duration: phone.native ? 900 : 400
        })
      }
      expect([...captured].sort(), "each table's Totals on screen").deep.equals(
        [...tables.values()].sort()
      )
      // Its own frozen name opens the player, clear of the pinned pills.
      const name = await phone.reach('Mookie Betts')
      if (phone.native && name.bounds!.y < 240)
        await phone.m.swipe({
          startX: Math.round(width * 0.1),
          startY: 300,
          endX: Math.round(width * 0.1),
          endY: 520,
          duration: 900
        })
      await sleep(900)
      await opensPlayer(
        ctx,
        'box-name-opens-player',
        'Mookie Betts',
        'Mookie Betts',
        phone
      )
    },

    'player-career': async ctx => {
      const { world, phone } = await statsReader(ctx)
      await phone.open(`/players/${world.ids.playerId}?tab=stats`, '.*Career.*')
      // The rows either side of it are read where it stands.
      const total = await phone.reach('Total', false, {
        above: 140,
        below: 140
      })
      const rows = await Promise.all(
        ['Hawks · Spring 2026', 'Ravens', 'Hawks · Fall 2025'].map(
          async label => await phone.find(label)
        )
      )
      await ctx.checkpoint('player-career', {
        expect: [{ text: '.*Career.*' }],
        readBack: async () => {
          expect(total, 'Total row').not.equals(undefined)
          expect(topToBottom(rows), 'team rows newest first').equals(true)
        }
      })
      const batting = await phone.sideways('Ravens', 'PIK')
      await ctx.checkpoint('player-career-scrolled', {
        expect: [{ text: 'PIK' }],
        readBack: async () => {
          expect(batting.reached, 'PIK scrolled into view').equals(true)
          expect(batting.held, 'Ravens stays at the left').equals(true)
        }
      })
    },

    'player-filter': async ctx => {
      const { world, phone } = await statsReader(ctx)
      await phone.open(
        `/players/${world.ids.playerId}?tab=stats&team=${world.ids.hawksSpring}`,
        '.*Hawks.*'
      )
      expect(
        (await phone.nodes()).some(n =>
          /^May 23 (vs Ravens|@ Owls)$/.test(n.text ?? '')
        ),
        'game rows with vs and @'
      ).equals(true)
      for (const choice of ['Fall 2025', '2025']) {
        await phone.m.tapOn({ text: 'Filter stats' })
        await phone.m.tapOn({ text: choice })
        await phone.m.tapOn({ text: 'Show these' })
        await sleep(1500)
        const named = (await phone.nodes()).some(n =>
          / · (Hawks|Ravens)$/.test(n.text ?? '')
        )
        await ctx.checkpoint(
          `player-filter-${choice.replace(' ', '-').toLowerCase()}`,
          {
            expect: [{ text: '.* · (Hawks|Ravens)' }],
            readBack: async () => {
              expect(named, `${choice}: game rows name their team`).equals(true)
            }
          }
        )
      }
    },

    'empty-filter': async ctx => {
      const { world, phone } = await statsReader(ctx)
      await phone.open(`/players/${world.ids.playerId}?tab=stats`, '.*Career.*')
      await phone.m.tapOn({ text: 'Filter stats' })
      await phone.m.tapOn({ text: 'Summer 2024' })
      await phone.m.tapOn({ text: 'Show these' })
      await phone.m.assertVisible({
        text: '.*Show every game.*',
        timeout: 10000
      })
      const total = (await phone.nodes()).find(node => reads(node, 'Total'))
      await ctx.checkpoint('player-empty-filter', {
        expect: [{ text: '.*Show every game.*' }],
        readBack: async () => {
          expect(total, 'no table under an empty filter').equals(undefined)
        }
      })
    }
  }
})
