import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  readBack,
  rulesPage,
  seasonOfBoth
} from '../../../rigs/app-shell/gameRules'
import { apiAs } from '../../../rigs/platform/existingPlayerNative'

/**
 * Game Rules from each level's settings (softball M7), in the `name-privacy`
 * world: league Lakeshore, its divisions Spring and Fall, Demo Hawks, an
 * administrator of them all and the Hawks' coach. An administrator sets the
 * league to iPride, a division to iPride C with a custom home-run limit,
 * resets it, and the coach reads the division's rules. A season's settings
 * set the rules for games between its divisions and its own rule set.
 */

const IPRIDE_C =
  'Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders'

async function iprideLeague(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const { league, spring } = world.ids
  const admin = await apiAs(ctx, world.accounts.admin)
  const p = await rulesPage(ctx, 'admin')

  // 2–3. The league picks iPride.
  await p.open(`/groups/league/${league}/settings`, 'Baseball — default')
  await p.tap('Game Rules')
  await p.shows('Rule set')
  await p.choose('Rule set', 'iPride')
  await p.shows('Default iPride division')
  await p.tap('Save')
  await p.shows('Game Rules saved')
  await ctx.checkpoint(
    'league-ipride',
    {
      expect: [{ text: '.*Game Rules saved.*' }],
      readBack: async () => {
        await readBack(admin, `/leagues/${league}`, stored => {
          expect(stored.gameRules?.preset).equals('ipride.A')
        })
      }
    },
    p.m
  )

  // 4. Spring follows the league.
  await p.open(
    `/groups/division/${spring}/settings`,
    'iPride · Division A — from League'
  )
  await p.frame('group-settings-after.png')
  await ctx.checkpoint(
    'group-settings',
    { expect: [{ text: '.*iPride · Division A — from League.*' }] },
    p.m
  )

  // 5. Spring stores none: Inherit, every rule from the league, every
  // section closed. It picks iPride, starting at the league's class, then C.
  await p.tap('Game Rules')
  await p.shows('Inherit')
  await p.absent('Starting balls')
  await p.expand('Count', 'Baserunning', 'Game Length and Ending')
  expect(await p.rule('stealing')).includes('Inherited from League')
  expect(await p.rule('startBalls')).includes('Inherited from League')
  await p.choose('Rule set', 'iPride')
  await p.shows('iPride division')
  await p.choose('iPride division', 'C')
  await p.shows(IPRIDE_C)
  await p.tap('Save')
  await p.shows('Game Rules saved')

  // 6. A custom home-run limit.
  await p.tap('Increase Home run limit')
  expect(await p.rule('stealing')).not.includes('Custom')
  // On a phone the row and the summary are more than a screen apart: each
  // is brought into view for its own check.
  expect(await p.rule('homeRunLimit')).includes('Custom')
  await ctx.checkpoint('custom-badge', { expect: [{ text: 'Custom' }] }, p.m)
  await p.shows('HR limit 2, extra HR ends the inning')
  await p.frame('game-rules-screen-after.png')
  await ctx.checkpoint(
    'custom-summary',
    { expect: [{ text: '.*HR limit 2, extra HR ends the inning.*' }] },
    p.m
  )
  await p.tap('Save')
  await p.shows('Game Rules saved')
  await readBack(admin, `/divisions/${spring}`, stored => {
    expect(stored.gameRules).deep.equals({
      preset: 'ipride.C',
      overrides: { homeRunLimit: 2 }
    })
  })

  // 7. Reset the saved override: pending until saved, then the server's.
  await p.tap('Reset Home run limit')
  expect(await p.rule('homeRunLimit')).includes('Inherited (applies on save)')
  await ctx.checkpoint(
    'reset-pending',
    {
      expect: [{ text: '.*Inherited \\(applies on save\\).*' }],
      readBack: async () => {
        expect(await p.saveEnabled(), 'Save enabled').equals(true)
      }
    },
    p.m
  )
  await p.tap('Save')
  await p.shows('Game Rules saved')
  await p.shows('HR limit 1, extra HR ends the inning')
  await ctx.checkpoint(
    'reset',
    {
      expect: [{ text: '.*HR limit 1, extra HR ends the inning.*' }],
      readBack: async () => {
        const shown = await p.rule('homeRunLimit')
        expect(shown).includes('iPride')
        expect(shown).not.includes('Custom')
        expect(shown).not.includes('applies on save')
        await readBack(admin, `/divisions/${spring}`, stored => {
          expect(stored.gameRules).deep.equals({ preset: 'ipride.C' })
        })
      }
    },
    p.m
  )

  // 8. The coach reads Spring's rules.
  const coach = await rulesPage(ctx, 'coach', undefined, true)
  const coachApi = await apiAs(ctx, world.accounts.coach)
  await coach.open(
    `/groups/division/${spring}/settings`,
    'Only a current administrator can change these settings.'
  )
  await coach.shows('iPride · Division C — set here')
  await coach.tap('Game Rules')
  await coach.shows(IPRIDE_C)
  await coach.frame('game-rules-coach-after.png')
  await ctx.checkpoint(
    'coach-read-only',
    {
      expect: [
        { text: `.*${IPRIDE_C}.*` },
        { text: 'Save', absent: true },
        { text: 'Reset.*', absent: true }
      ],
      readBack: async () => {
        await coach.absent('Reset')
        await readBack(coachApi, `/divisions/${spring}`, stored => {
          expect(stored.resolvedGameRules?.summary).equals(IPRIDE_C)
          expect(stored).not.have.property('gameRules')
        })
      }
    },
    coach.m
  )
}

async function seasonPairs(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const admin = await apiAs(ctx, world.accounts.admin)
  const season = await seasonOfBoth(admin, world)
  const p = await rulesPage(ctx, 'admin')

  // 3. The Game Rules row, and one pair: Fall vs Spring, by name.
  await p.open(`/seasons/${season}/settings`, 'GAMES BETWEEN DIVISIONS')
  await p.shows('Baseball — default')
  await p.shows('FALL VS SPRING')

  // 4. Lower division's, 5 runs, an exhibition.
  await p.choose('Home run limit (Fall vs Spring)', 'Lower division’s')
  for (let step = 0; step < 4; step++)
    await p.tap('Increase Run limit per half-inning (Fall vs Spring)')
  await p.shows('5 runs')
  await p.tap('Exhibition (Fall vs Spring)')
  await p.tap('Save games between divisions')
  await p.shows('Games between divisions saved')
  await p.frame('season-settings-after.png')
  await ctx.checkpoint(
    'season-pairs',
    {
      expect: [{ text: '.*Games between divisions saved.*' }],
      readBack: async () => {
        await readBack(admin, `/seasons/${season}`, stored => {
          expect(stored.divisionPairs).deep.equals([
            {
              a: world.ids.fall,
              b: world.ids.spring,
              homeRuns: 'lower',
              runLimit: { runs: 5 },
              exhibition: true
            }
          ])
        })
      }
    },
    p.m
  )

  // 5. The season's own rule set.
  await p.tap('Game Rules')
  await p.shows('Inherit')
  await p.choose('Rule set', 'iPride')
  await p.tap('Save')
  await p.shows('Game Rules saved')
  await ctx.checkpoint(
    'season-ipride',
    {
      expect: [{ text: '.*Game Rules saved.*' }],
      readBack: async () => {
        await readBack(admin, `/seasons/${season}`, stored => {
          expect(stored.gameRules?.preset).equals('ipride.A')
        })
      }
    },
    p.m
  )
}

export default defineHarness({
  id: 'app-shell/settings/game-rules',
  title:
    'An administrator sets Game Rules on a league, a division and a season, with a custom switch and its reset, and a coach reads them',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameRulesScreen.tsx',
    'src/app/screens/gameRulesDraft.ts',
    'src/app/screens/gameRuleRows.ts',
    'src/app/components/settings/SettingRuleMeta.tsx',
    'src/app/components/settings/GameRuleHeight.tsx',
    'src/app/components/settings/GameRuleTravel.tsx',
    'src/app/components/settings/gameRuleMotion.ts',
    'src/app/screens/DivisionPairsCard.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/SeasonSettingsScreen.tsx',
    'src/app/screens/gameRulesWrites.ts'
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
  minutes: 15,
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
  scenarios: { 'ipride-league': iprideLeague, 'season-pairs': seasonPairs }
})
