import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { checkMotion } from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { motionPage } from '../../../rigs/app/motionPage'
import { openReduced } from '../../../rigs/app/reducedPage'
import {
  readBack,
  type RulesPage,
  rulesPage
} from '../../../rigs/app-shell/gameRules'
import { apiAs } from '../../../rigs/platform/existingPlayerNative'
import { stackSql } from '../../../rigs/platform/offlineSpec'

/**
 * Game Rules from each level's settings, in the `name-privacy` world: league
 * Lakeshore, its division Spring and an administrator of both. The
 * administrator sets the league to iPride and the division follows it, sets
 * the division's own home run limit and resets it, and says whose limit a
 * game between two divisions takes; a coach reads the rules in a game's
 * settings. A team in no league, but in a division
 * of its own, has no Game Rules until it leaves that division: then the row
 * grows into its settings. Each change is read back from the server, and in a
 * browser each change of the page is judged frame by frame, with motion on
 * and reduced.
 */

const SUBTITLE = 'The rules games here are scored by.'
/** What stands below a set's settings on the Game Rules page. */
const BELOW = /^(settings-pill-button|Save|Cancel|Done)$/
/** Tall enough to hold a team's settings row and what it moves. */
const TALL = { width: 1280, height: 1400 }

/**
 * Makes a change that eases, and fails on any frame of it that jumps. The
 * control it presses is brought into view first, so no scroll is judged.
 */
async function moves(
  ctx: HarnessContext,
  p: RulesPage,
  label: string,
  control: string,
  act: () => Promise<void>,
  reducedMotion = false
): Promise<void> {
  if (p.web == null) {
    await act()
    return
  }
  await p.bring(control)
  const report = await checkMotion(motionPage(p.m), label, act, {
    dir: ctx.artifact('motion'),
    reducedMotion,
    strip: false
  })
  expect(report.changed, `${label}: the change was sampled`).equals(true)
  expect(
    report.flags
      // The buttons below the settings make room for them with less motion
      // too: they slide, and a jump of theirs is still judged.
      .filter(
        flag =>
          flag.kind !== 'reduced-slide' ||
          !flag.elements.every(name => BELOW.test(name))
      )
      .map(flag => `${flag.kind}: ${flag.detail}`),
    `${label}: ${report.report}`
  ).deep.equals([])
}

async function save(p: RulesPage): Promise<void> {
  await p.tap('Save')
  await p.shows('Game Rules saved')
}

async function iprideLeague(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const { league, spring } = world.ids
  const admin = await apiAs(ctx, world.accounts.admin)
  const p = await rulesPage(ctx, 'admin')

  // 1. The league plays Baseball, which has no settings.
  await p.open(`/groups/league/${league}/settings`, 'Baseball — default')
  await p.tap('Game Rules')
  await p.shows(SUBTITLE)
  await p.shows('USA Softball')
  await p.absent('Home run limit')
  await p.frame('game-rules-baseball-after.png')

  // 2. iPride brings its settings.
  const set = async (): Promise<void> => {
    await moves(ctx, p, 'settings-arrive', 'iPride', async () => {
      await p.tap('iPride')
    })
    await p.shows('Chosen at game start')
    expect(await p.rule('twoStrikeFoul')).includes('Default')
    await save(p)
  }
  await recordScreen(p.m, ctx.runDir, 'game-rules-set', set)
  await ctx.checkpoint(
    'league-ipride',
    {
      expect: [{ text: '.*Missing batter.*' }],
      readBack: async () => {
        await readBack(admin, `/leagues/${league}`, stored => {
          expect(stored.gameRules).deep.equals({ set: 'ipride' })
        })
      }
    },
    p.m
  )

  // 3. Spring follows the league.
  await p.open(`/groups/division/${spring}/settings`, 'iPride — from league')
  await p.frame('group-settings-after.png')
  await p.tap('Game Rules')
  await p.shows(SUBTITLE)
  await p.shows('League')
  await p.absent('Chosen at game start')

  // 4. Spring's own limit: from Unlimited, twelve steps down to 1.
  expect(await p.rule('homeRunLimit')).includes('Unlimited')
  await moves(ctx, p, 'own-limit', 'Decrease Home run limit', async () => {
    await p.tap('Decrease Home run limit')
  })
  for (let step = 0; step < 11; step++) await p.tap('Decrease Home run limit')
  expect(await p.rule('homeRunLimit')).includes('Custom')
  await save(p)
  await p.frame('game-rules-screen-after.png')
  await ctx.checkpoint(
    'division-limit',
    {
      expect: [{ text: 'Custom' }],
      readBack: async () => {
        await readBack(admin, `/divisions/${spring}`, stored => {
          expect(stored.gameRules).deep.equals({ homeRunLimit: 1 })
          expect(stored.resolvedGameRules?.summary).includes('HR limit 1,')
        })
      }
    },
    p.m
  )

  // 5. Reset takes it back to the set's own.
  await moves(ctx, p, 'limit-reset', 'Reset Home run limit', async () => {
    await p.tap('Reset Home run limit')
  })
  const reset = await p.rule('homeRunLimit')
  expect(reset).includes('Unlimited')
  expect(reset).includes('Default')
  expect(await p.saveEnabled(), 'Save enabled').equals(true)
  await save(p)
  await ctx.checkpoint(
    'division-reset',
    {
      expect: [{ text: 'Custom', absent: true }],
      readBack: async () => {
        await readBack(admin, `/divisions/${spring}`, stored => {
          expect(stored.gameRules).equals(null)
        })
      }
    },
    p.m
  )

  // 6. Whose limit a game between two of the league's divisions takes.
  await p.open(`/groups/league/${league}/settings`, 'iPride — set here')
  await p.tap('Game Rules')
  await p.shows(SUBTITLE)
  await p.tap('Lower limit')
  await save(p)
  await p.frame('game-rules-between-after.png')
  await ctx.checkpoint(
    'between-divisions',
    {
      expect: [{ text: 'Lower limit' }],
      readBack: async () => {
        await readBack(admin, `/leagues/${league}`, stored => {
          expect(stored.gameRules).deep.equals({
            set: 'ipride',
            betweenDivisions: 'lower'
          })
        })
      }
    },
    p.m
  )

  // 7. A coach reads a game's rules in its Game Settings.
  const upcoming = makeId('game')
  await stackSql(
    ctx,
    `insert into games
         (id, home_team_id, away_team_id, division_id, start_at, status)
       values ($1, $2, $3, $4, now() + interval '3 days', 'scheduled')`,
    [upcoming, world.ids.hawks, world.ids.eagles, spring]
  )
  const coach = await rulesPage(ctx, 'coach', undefined, true)
  await coach.open(`/games/${upcoming}/settings`, 'Rule set')
  for (const text of ['iPride', 'Home run limit', 'Fielders', 'Missing batter'])
    await coach.shows(text)
  await coach.frame('game-settings-rules-after.png')

  // 8. The settings leave with a softball set, and come back, with less motion.
  if (p.web != null) {
    await openReduced(
      p.m,
      p.web.web,
      ctx.stack.origin.replace(/\/+$/, ''),
      `/groups/league/${league}/settings/game-rules`
    )
    await p.shows('Chosen at game start')
    for (const choice of ['Baseball', 'iPride'])
      await moves(
        ctx,
        p,
        `reduced-${choice.toLowerCase()}`,
        choice,
        async () => {
          await p.tap(choice)
        },
        true
      )
  }
}

/** A team in no league, in one division that is in none either. */
async function unattachedTeam(
  ctx: HarnessContext,
  adminId: string
): Promise<{ team: string; division: string; name: string }> {
  const team = makeId('team')
  const division = makeId('division')
  const name = 'Harbor Open'
  await stackSql(
    ctx,
    `insert into teams (id, name, created_from, kind)
       values ($1, 'Harbor Herons', 'manual', 'full')`,
    [team]
  )
  await stackSql(
    ctx,
    `insert into divisions (id, name, year, starts_on, ends_on, timezone)
       values ($1, $2, 2027, '2027-03-01', '2027-05-31', 'UTC')`,
    [division, name]
  )
  await stackSql(
    ctx,
    `insert into division_teams (division_id, team_id, active)
       values ($1, $2, true)`,
    [division, team]
  )
  await stackSql(
    ctx,
    `insert into scope_roles
         (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
       values ($1, $2, 'team', $3, 'admin', $2, now())`,
    [makeId('scopeRole'), adminId, team]
  )
  return { team, division, name }
}

async function teamLeavesDivision(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const { admin } = world.accounts
  const { team, division, name } = await unattachedTeam(ctx, admin.userId)
  const api = await apiAs(ctx, admin)
  const p = await rulesPage(ctx, 'admin', TALL)
  const leave = `Leave division ${name}`

  // 1. In a division, whose rules are the team's: no row of its own.
  await p.open(`/groups/team/${team}/settings`, 'Harbor Herons')
  await p.bring(leave)
  await p.absent('Baseball — default')

  // 2. It leaves, and the row grows in.
  await recordScreen(p.m, ctx.runDir, 'team-settings-row', async () => {
    await p.tap(leave)
    await p.shows(`Leave ${name}?`)
    await moves(ctx, p, 'row-arrives', `Leave ${name}`, async () => {
      await p.tap(`Leave ${name}`)
      await p.shows('Baseball — default')
    })
  })
  await p.frame('team-settings-row-after.png')
  await ctx.checkpoint(
    'team-row',
    {
      expect: [{ text: '.*Baseball — default.*' }],
      readBack: async () => {
        await readBack(api, `/teams/${team}`, stored => {
          expect(
            stored.participatingDivisions?.map(({ id }) => id),
            'its divisions'
          ).not.includes(division)
          expect(stored.gameRules, 'nothing stored').equals(null)
        })
      }
    },
    p.m
  )

  // 3. The row opens the team's own rules.
  await p.tap('Game Rules')
  await p.shows(SUBTITLE)
  await p.tap('USA Softball')
  await p.absent('Chosen at game start')
  await save(p)
  await readBack(api, `/teams/${team}`, stored => {
    expect(stored.gameRules).deep.equals({ set: 'usaSoftball' })
  })
}

export default defineHarness({
  id: 'app-shell/settings/game-rules',
  title:
    'An administrator sets Game Rules on a league and its division, with a custom limit and its reset, and a team that leaves its division gets its own',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameRulesScreen.tsx',
    'src/app/screens/gameRulesDraft.ts',
    'src/app/screens/gameRuleRows.ts',
    'src/app/components/settings/SettingRuleMeta.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/GameRulesSection.tsx',
    'src/server/gameRules/chain.ts',
    'src/server/groups/publicSummary.ts'
  ],
  stack: 'isolated',
  fixtures: ['name-privacy'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [
    'api-500',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'ipride-league': iprideLeague,
    'team-leaves-division': teamLeavesDivision
  }
})
