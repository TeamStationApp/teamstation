import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type StatsPhone,
  statsPhone,
  type StatsPhoneLayout,
  type TableScroll,
  type TableStart
} from '../../../rigs/people/statsPhone'
import {
  reads,
  rowName,
  showsFigure
} from '../../../rigs/people/statsPhoneLogic'

/**
 * Below the header and above the foot's bars, with a button allowed past the
 * right edge: what these checks count as on screen in the app. In Safari the
 * page's own bars are measured (`StatsPhone.clearIn`). Page swipes run down
 * the right edge, clear of the tables' names.
 */
const LAYOUT: StatsPhoneLayout = {
  clear: native => ({
    top: 110,
    bottom: native ? 100 : 180,
    buttonsOverflow: true
  }),
  scrollX: screen => (screen.width - 20) / screen.width
}

/** The world's short names, as the viewer, a plain member, reads them. */
const NAMES = {
  hitter: 'Steven K',
  homePower: 'Jose R',
  reliever: 'Casey M',
  awayLead: 'Bobby W',
  awayPower: 'Salvador P'
}

/** The world, and the phone with its viewer signed in. */
async function viewer(
  ctx: HarnessContext
): Promise<{ world: FixtureManifest; phone: StatsPhone }> {
  const world = await ctx.fixture('stats-tables')
  const phone = await statsPhone(ctx, 'viewer', LAYOUT)
  return { world, phone }
}

/** Taps the control `text`, which must be on screen. */
async function tapText(phone: StatsPhone, text: string): Promise<void> {
  const node = await phone.find(text)
  expect(node?.bounds, `visible control ${text}`).not.equals(undefined)
  await phone.tap(node!)
}

/**
 * Scrolls a table's `heading` (the first on screen, or the last) and the row
 * under it clear of the bars, then scrolls that row's table to the column
 * `label` (`StatsPhone.scrollTable`): what went wrong, and where it began.
 * `wide` swipes from the right edge to the left one, as across a team's
 * table; otherwise across the middle.
 */
async function columnsTo(
  phone: StatsPhone,
  heading: string,
  label: string,
  options: { wide?: boolean; first?: boolean; start?: TableStart } = {}
): Promise<TableScroll> {
  const { wide = false, first = false, start } = options
  const head = await phone.reach(heading, !first, { below: 40 })
  const { width } = phone.screen
  const y = head.bounds!.y + 38
  const name = rowName(await phone.nodes(), y)
  if (name == null) expect.fail(`no row under ${heading}`)
  return await phone.scrollTable(
    name,
    y,
    label,
    wide
      ? { tries: 12, from: (width - 35) / width, to: 30 / width, start }
      : { tries: 12, from: 0.8, to: 0.3, start }
  )
}

/** The team's Pitching table, at the reliever who got nobody out. */
async function teamPitching(phone: StatsPhone, teamId: string): Promise<void> {
  await phone.open(`/teams/${teamId}?tab=stats`, 'DIVISION PERFORMANCE')
  await phone.reach('PITCHING')
  await phone.reach(NAMES.reliever)
}

/**
 * Expanded team and player statistics on an iPhone, in the app and in
 * Safari, as the `stats-tables` world's viewer (a plain member of the
 * Guardians, who reads names short) reads them: the team's batting and
 * pitching tables scroll to their last columns; a pitcher with no outs is
 * listed and a hitter who never pitched is not, nor does his page draw an
 * empty pitching card; official decisions show as unavailable; a filter
 * with nothing in it offers every game back; and the box score lists each
 * side in batting order, its names opening the player.
 */
export default defineHarness({
  id: 'people/stats/expanded-tables',
  title:
    'Expanded team and player statistics scroll to every column, list only pitchers, and keep the batting order',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/statColumns.ts',
    'src/server/stats.ts',
    'src/server/stats/boxScoreOrder.ts',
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
  minutes: 6,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'team-columns': async ctx => {
      const { world, phone } = await viewer(ctx)
      await phone.open(
        `/teams/${world.ids.expandedTeam}?tab=stats`,
        'DIVISION PERFORMANCE'
      )
      await ctx.checkpoint('team-stats', {
        expect: [{ text: 'DIVISION PERFORMANCE' }]
      })
      await phone.reach('BATTING')
      // The heading can be on screen with the table's header row still under
      // the floating tab bar (Safari, 2026-12-10): bring that row up too.
      await phone.reach('Player')
      const batting = await columnsTo(phone, 'Player', 'PIK', {
        wide: true,
        first: true
      })
      await ctx.checkpoint('batting-detail', {
        expect: [{ text: 'PIK' }],
        readBack: async () => {
          expect(batting.faults, 'the last batting column').deep.equals([])
        }
      })
      await phone.reach('PITCHING')
      await phone.reach(NAMES.reliever)
      const pitching = await columnsTo(phone, 'Player', 'BAA', { wide: true })
      await ctx.checkpoint('pitching-detail', {
        expect: [{ text: 'BAA' }],
        readBack: async () => {
          expect(pitching.faults, 'the last pitching column').deep.equals([])
        }
      })
    },

    'pitching-eligibility': async ctx => {
      const { world, phone } = await viewer(ctx)
      await teamPitching(phone, world.ids.expandedTeam)
      const table = await phone.find('Player', true)
      const rows = await phone.nodes()
      await ctx.checkpoint('pitching-rows', {
        expect: [{ text: `(Open )?${NAMES.reliever}` }],
        readBack: async () => {
          expect(table?.bounds, 'the pitching table').not.equals(undefined)
          expect(
            rows.some(n => showsFigure(n, '0.0')),
            'the pitcher with no outs is shown'
          ).equals(true)
          expect(
            rows.some(
              n =>
                reads(n, NAMES.hitter) &&
                n.bounds != null &&
                n.bounds.y > table!.bounds!.y
            ),
            'the hitter who never pitched is not'
          ).equals(false)
        }
      })
      // His own page: batting to its last column, and no pitching card.
      await phone.open(`/players/${world.ids.hitter}?tab=stats`, 'Career')
      await ctx.checkpoint('player-hitter', { expect: [{ text: 'Career' }] })
      await phone.reach('Batting')
      const batting = await columnsTo(phone, 'Team', 'PIK')
      await phone.page(true)
      const hitter = await phone.nodes()
      await ctx.checkpoint('player-hitter-bottom', {
        expect: [{ text: 'Pitching', absent: true }],
        readBack: async () => {
          expect(batting.faults, 'the last batting column').deep.equals([])
          expect(
            hitter.some(
              n =>
                n.text === 'Pitching' ||
                (n.text ?? '').includes('never pitched')
            ),
            'no empty pitching card'
          ).equals(false)
        }
      })
    },

    'player-decisions': async ctx => {
      const { world, phone } = await viewer(ctx)
      await phone.open(`/players/${world.ids.pitcher}?tab=stats`, 'Career')
      await ctx.checkpoint('player-pitcher', { expect: [{ text: 'Career' }] })
      // A player's figures are a table of rows, a team each; its columns
      // scroll sideways beside the team names.
      await phone.reach('Pitching')
      await phone.page(true)
      const decisions = await columnsTo(phone, 'Team', 'SV%')
      const unavailable = (await phone.nodes()).some(n => showsFigure(n, '—'))
      await ctx.checkpoint('player-decisions', {
        expect: [{ text: 'SV%' }],
        readBack: async () => {
          expect(decisions.faults, 'the column SV%').deep.equals([])
          expect(unavailable, 'official decisions display unavailable').equals(
            true
          )
        }
      })
      const last = await columnsTo(phone, 'Team', 'BAA', {
        start: decisions.start
      })
      await ctx.checkpoint('player-pitching-detail', {
        expect: [{ text: 'BAA' }],
        readBack: async () => {
          expect(last.faults, 'the last pitching column').deep.equals([])
        }
      })
    },

    'empty-filter-recovery': async ctx => {
      const { world, phone } = await viewer(ctx)
      const { width, height } = phone.screen
      await phone.open(
        `/players/${world.ids.hitter}?tab=stats`,
        `.*${NAMES.hitter}.*`
      )
      for (let i = 0; i < 8 && (await phone.find('Filter stats')) == null; i++)
        await phone.m.swipe({
          startX: width - 20,
          startY: 250,
          endX: width - 20,
          endY: height - 250,
          duration: 450
        })
      await tapText(phone, 'Filter stats')
      await phone.m.assertVisible({ text: '2025', timeout: 10000 })
      await tapText(phone, '2025')
      await tapText(phone, 'Show these')
      await phone.tap(await phone.reach('Show every game'))
      await phone.m.assertVisible({ text: 'Career', timeout: 10000 })
      await phone.reach('Batting')
      await ctx.checkpoint('empty-filter-recovered', {
        expect: [{ text: 'Batting' }]
      })
    },

    'box-score-order-link': async ctx => {
      const { world, phone } = await viewer(ctx)
      await phone.open(
        `/games/${world.ids.expandedGame}?tab=boxScore`,
        '.*Batting.*'
      )
      await ctx.checkpoint('box-score', { expect: [{ text: '.*Batting.*' }] })
      const orders: Array<{ lead: string; power: string; ok: boolean }> = []
      for (const [lead, power] of [
        [NAMES.awayLead, NAMES.awayPower],
        [NAMES.hitter, NAMES.homePower]
      ]) {
        await phone.reach(lead)
        const rows = await phone.nodes()
        const first = rows.find(n => reads(n, lead))
        const second = rows.find(n => reads(n, power))
        orders.push({
          lead,
          power,
          ok:
            first?.bounds != null &&
            second?.bounds != null &&
            first.bounds.y < second.bounds.y
        })
      }
      await ctx.checkpoint('box-score-order', {
        expect: [{ text: `(Open )?${NAMES.hitter}` }],
        readBack: async () => {
          for (const { lead, power, ok } of orders)
            expect(ok, `${lead} leads ${power}`).equals(true)
        }
      })
      await tapText(phone, NAMES.hitter)
      await phone.m.assertVisible({
        text: `.*${NAMES.hitter}.*`,
        timeout: 10000
      })
      await ctx.checkpoint('box-name-opens-player', {
        expect: [{ text: 'Filter' }]
      })
    }
  }
})
