import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import { boxNonce } from '../../../rigs/nonceBox'
import {
  contains,
  signedInPage,
  stableGolden
} from '../../../rigs/platform/groupPages'
import {
  bodyText,
  choose,
  DIVISION_SUBTITLE,
  drag,
  expectPlaced,
  grayed,
  holds,
  labels,
  large,
  openRules,
  openSettings,
  pill,
  pillTabs,
  placed,
  readRules,
  save,
  showMiddle,
  shown,
  showTop,
  steppers,
  switched,
  TEAM_SUBTITLE,
  toggle
} from '../../../rigs/platform/playingTimeRules'

/**
 * Playing Time Rules on the `group-hierarchy` world, at an iPhone's 402×874:
 * the settings rows that open them; a team following its division's rules,
 * grayed, until it overrides them and then keeping its own whatever the
 * division does; the reshaped rules in innings and then outs, each pill at its
 * row's right; and, on 320- and 375-point screens, controls that take their
 * own line when their name has no room beside them.
 */

/** The rows a team follows, grayed, until it overrides its division. */
const FOLLOWED = [
  'Require Defensive Playing Time',
  'Reduced Requirement for Large Rosters',
  'Enforce Sitting Limits',
  'Continuous Batting Order'
]

export default defineHarness({
  id: 'platform/playing-time/rules-inheritance',
  title:
    'A team follows its division’s playing time rules until it overrides them, and the rules read and save in innings or outs on any phone width',
  kind: 'e2e',
  covers: [
    'src/app/screens/PlayingTimeRulesScreen.tsx',
    'src/common/playingTimeRules.ts',
    'src/server/routes/groups.ts'
  ],
  stack: 'isolated',
  fixtures: ['group-hierarchy'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['wrong-data', 'not-saved'],
  manual: false,
  scenarios: {
    'settings-rows': async ctx => {
      const world = await ctx.fixture('group-hierarchy')
      const web = await signedInPage(ctx, 'leagueAdmin')
      await openSettings(ctx, web, 'team', world.ids.teamA)
      await boxNonce(web, world.nonce)
      await ctx.checkpoint('team-settings', {
        expect: [{ text: 'TEAM DETAILS' }, { text: 'Playing Time Rules' }],
        golden: await stableGolden(web, world.nonce)
      })
      await openSettings(ctx, web, 'division', world.ids.divisionA)
      await boxNonce(web, world.nonce)
      await ctx.checkpoint('division-settings', {
        expect: [{ text: 'DIVISION DETAILS' }, { text: 'Playing Time Rules' }],
        golden: await stableGolden(web, world.nonce)
      })
      // A division's rules, as they open with nothing set, at their whole length.
      // The page opens anew first: the nonce's box rewrote what it drew.
      await web.m.openLink({
        link: `${ctx.stack.origin}/groups/division/${world.ids.divisionA}/settings`
      })
      await web.m.tapOn({
        css: '[role="button"][aria-label^="Playing Time Rules"]',
        timeout: 15000
      })
      await contains(web, DIVISION_SUBTITLE)
      await waitForCss(web, '[role="switch"]', { timeout: 30000 })
      await showTop(web, DIVISION_SUBTITLE)
      await ctx.checkpoint('rules-top', {
        expect: [{ text: DIVISION_SUBTITLE }],
        readBack: async () => {
          expect(
            (await readRules(web, 'division', world.ids.divisionA))
              .playingTimeRules,
            'nothing is set until a save'
          ).equals(null)
        },
        golden: await stableGolden(web, world.nonce)
      })
      // Its catcher rows, further down, as they open: no limit, no block.
      await showMiddle(web, pill('Catcher Inning Limit'))
      await ctx.checkpoint('rules-catcher', {
        expect: [
          { text: 'Catcher Inning Limit' },
          { text: 'Catching Blocks Pitching' }
        ],
        readBack: async () => {
          expect((await holds(web, 'Catcher Inning Limit')).selected).equals(
            'None'
          )
          expect(
            (await holds(web, 'Catching Blocks Pitching')).selected
          ).equals('Disable')
        },
        golden: await stableGolden(web, world.nonce)
      })
    },

    'team-follows-then-overrides': async ctx => {
      const world = await ctx.fixture('group-hierarchy')
      const { divisionA, teamA } = world.ids
      const web = await signedInPage(ctx, 'leagueAdmin')

      // The division's administrator turns Defensive Playing Time on.
      await openSettings(ctx, web, 'division', divisionA)
      await openRules(web, 'Off', DIVISION_SUBTITLE)
      expect(new URL(await web.web.url()).pathname).equals(
        `/groups/division/${divisionA}/settings/playing-time`
      )
      expect(await grayed(web)).includes(
        'Reduced Requirement for Large Rosters'
      )
      await toggle(web, 'Require Defensive Playing Time')
      await showTop(web, DIVISION_SUBTITLE)
      await ctx.checkpoint('playing-time-division', {
        readBack: async () => {
          expect(await grayed(web)).not.includes(
            'Reduced Requirement for Large Rosters'
          )
          // The short pickers' labels sit whole on their pill's straight run.
          const tabs = await pillTabs(web)
          expect(tabs.map(tab => tab.text)).includes.members([
            'Innings',
            'Defensive Outs',
            '3rd',
            'n/a',
            'Full only',
            'Any appearance',
            'Infield',
            'Outfield',
            'None',
            'Disable'
          ])
          for (const tab of tabs) {
            expect(tab.fits, tab.text).equals(true)
            expect(tab.clear, tab.text).equals(true)
          }
        },
        golden: await stableGolden(web, world.nonce)
      })
      await save(ctx, web, 'division')
      await ctx.checkpoint('division-saved', {
        expect: [{ text: 'Division rules' }],
        readBack: async () => {
          expect(
            (await readRules(web, 'division', divisionA)).playingTimeRules
          ).deep.include({ defensivePlayingTime: true })
        }
      })

      // The team's administrator sees the division's values, grayed out.
      await openSettings(ctx, web, 'team', teamA)
      await openRules(web, 'Division rules', TEAM_SUBTITLE)
      await contains(web, `Following Demo Regular ${world.nonce}`)
      await ctx.checkpoint('playing-time-team-inherited', {
        readBack: async () => {
          expect(await switched(web, 'Override division rules')).equals(false)
          expect(await switched(web, 'Require Defensive Playing Time')).equals(
            true
          )
          const all = await grayed(web)
          expect(all).includes.members(FOLLOWED)
          expect(all).not.includes('Override division rules')
          expect(
            await web.web.evaluate(
              (css: string) =>
                document.querySelector(css)!.getAttribute('aria-disabled'),
              '[aria-label="Increase Max Sits Per Game"]'
            )
          ).equals('true')
        },
        golden: await stableGolden(web, world.nonce)
      })

      // Override: the division's values, now the team's to change.
      await toggle(web, 'Override division rules')
      await ctx.checkpoint('playing-time-team-override', {
        readBack: async () => {
          expect(await switched(web, 'Require Defensive Playing Time')).equals(
            true
          )
          // Only the rows whose own parent is off stay gray.
          const editable = await grayed(web)
          for (const row of FOLLOWED) expect(editable).not.includes(row)
          expect(editable).includes('No Consecutive Sits')
        },
        golden: await stableGolden(web, world.nonce)
      })
      await toggle(web, 'Enforce Sitting Limits')
      await web.m.tapOn({
        css: '[aria-label="Increase Max Sits Per Game"]',
        timeout: 15000
      })
      await waitForCss(web, '[aria-label="Max Sits Per Game: 2"]', {
        timeout: 30000
      })
      await save(ctx, web, 'team')
      let own: unknown
      await ctx.checkpoint('team-overridden', {
        expect: [{ text: 'Overridden for this team' }],
        readBack: async () => {
          own = (await readRules(web, 'team', teamA)).playingTimeRules
          expect(own).deep.include({
            defensivePlayingTime: true,
            enforceSittingLimits: true,
            maxSitsPerGame: 2
          })
        }
      })

      // The division changes; the team's set does not.
      await openSettings(ctx, web, 'division', divisionA)
      await openRules(web, 'Division rules', DIVISION_SUBTITLE)
      await toggle(web, 'Require Defensive Playing Time')
      await save(ctx, web, 'division')
      await openSettings(ctx, web, 'team', teamA)
      await openRules(web, 'Overridden for this team', TEAM_SUBTITLE)
      await ctx.checkpoint('team-keeps-its-own', {
        readBack: async () => {
          const team = await readRules(web, 'team', teamA)
          expect(
            team.divisionPlayingTimeRules?.rules.defensivePlayingTime
          ).equals(false)
          expect(team.playingTimeRules).deep.equals(own)
          expect(await switched(web, 'Override division rules')).equals(true)
          expect(await switched(web, 'Require Defensive Playing Time')).equals(
            true
          )
          expect(await switched(web, 'Enforce Sitting Limits')).equals(true)
          expect(
            await web.web.evaluate(
              (css: string) => document.querySelector(css)!.textContent,
              '[aria-label^="Max Sits Per Game: "]'
            )
          ).equals('2')
        }
      })

      // The division turns its rules off, to none, after a confirmation; the
      // team keeps its own.
      await openSettings(ctx, web, 'division', divisionA)
      await openRules(web, 'Division rules', DIVISION_SUBTITLE)
      await web.m.tapOn({
        css: '[role="button"][aria-label="Turn Off Playing Time Rules"]',
        timeout: 15000
      })
      await contains(
        web,
        `Turn off playing time rules for Demo Regular ${world.nonce}?`
      )
      await web.m.tapOn({
        css: '[data-testid="playing-time-turn-off-confirm"]',
        timeout: 15000
      })
      await waitForCss(
        web,
        '[role="button"][aria-label="Playing Time Rules, Off"]',
        { timeout: 30000 }
      )
      await ctx.checkpoint('division-rules-off', {
        readBack: async () => {
          expect(
            (await readRules(web, 'division', divisionA)).playingTimeRules
          ).equals(null)
          expect(
            (await readRules(web, 'team', teamA)).playingTimeRules
          ).deep.equals(own)
        }
      })
    },

    'reshaped-rules-innings-outs': async ctx => {
      const world = await ctx.fixture('group-hierarchy')
      const { divisionB, teamB } = world.ids
      const web = await signedInPage(ctx, 'leagueBAdmin')
      const unit = 'Playing time measured in'

      // The division opens in Innings, the left option, with the innings rows.
      await openSettings(ctx, web, 'division', divisionB)
      await openRules(web, 'Off', DIVISION_SUBTITLE)
      await ctx.checkpoint('innings-first', {
        expect: [
          { text: 'After N innings catching, no pitching that calendar day' }
        ],
        readBack: async () => {
          expect(await labels(web, unit)).deep.equals([
            'Innings',
            'Defensive Outs'
          ])
          expect((await holds(web, unit)).selected).equals('Innings')
          expect(await shown(web, 'Must Complete by Inning')).equals(true)
          expect(await shown(web, 'Defensive Outs Required')).equals(false)
          // Catcher Inning Limit and Catching Blocks Pitching start off.
          expect(await labels(web, 'Catcher Inning Limit')).deep.equals([
            '3',
            '4',
            '5',
            'None'
          ])
          expect((await holds(web, 'Catcher Inning Limit')).selected).equals(
            'None'
          )
          expect(await labels(web, 'Catching Blocks Pitching')).deep.equals([
            '3',
            '4',
            '5',
            'Disable'
          ])
          expect(
            (await holds(web, 'Catching Blocks Pitching')).selected
          ).equals('Disable')
          const text = await bodyText(web)
          for (const gone of [
            'Also block if catcher catches any part of 4th inning',
            'Apply in Shortened Games',
            'Division Tracking',
            'DIVISION TRACKING',
            'Mandatory Play',
            'MANDATORY PLAY'
          ])
            expect(text, gone).not.includes(gone)
        }
      })

      // A large roster's block, in innings: by the 4th, full innings only.
      await toggle(web, 'Require Defensive Playing Time')
      await toggle(web, 'Reduced Requirement for Large Rosters')
      await choose(web, large('Must Complete by Inning'), '4th')
      await choose(web, large('Count Partial Innings'), 'Full only')
      await ctx.checkpoint('large-roster-innings', {
        readBack: async () => {
          await expectPlaced(web)
        }
      })
      await save(ctx, web, 'division')
      await contains(web, 'Division rules')

      // The team follows it, grayed.
      await openSettings(ctx, web, 'team', teamB)
      await openRules(web, 'Division rules', TEAM_SUBTITLE)
      await contains(web, `Following Demo Tournament ${world.nonce}`)
      await ctx.checkpoint('team-follows-innings', {
        readBack: async () => {
          expect(
            await holds(web, large('Must Complete by Inning'))
          ).deep.equals({ selected: '4th', disabled: true })
          expect(await holds(web, large('Count Partial Innings'))).deep.equals({
            selected: 'Full only',
            disabled: true
          })
        }
      })

      // Back on the division, Defensive Outs: dragged across, its pill slides
      // there, and its rows take the innings rows' place.
      await openSettings(ctx, web, 'division', divisionB)
      await openRules(web, 'Division rules', DIVISION_SUBTITLE)
      // A drag begun as the screen opens can come before the pill has
      // measured its choices; a person's comes later.
      await new Promise(resolve => setTimeout(resolve, 1000))
      await drag(web, unit, 'Innings', 'Defensive Outs')
      await ctx.checkpoint('outs-rows', {
        expect: [{ text: 'Require 6 defensive outs' }],
        readBack: async () => {
          expect(await shown(web, 'Must Complete by Inning')).equals(false)
          expect((await holds(web, 'Defensive Outs Required')).selected).equals(
            '6'
          )
          expect(
            (await holds(web, large('Defensive Outs Required'))).selected
          ).equals('3')
        }
      })

      // The catcher counts toward the outfield; it limits and blocks.
      await toggle(web, 'Require Minimum Outfield')
      await choose(web, 'Catcher counts as', 'Outfield')
      await choose(web, 'Catcher Inning Limit', '4')
      await choose(web, 'Catching Blocks Pitching', '3')
      await contains(
        web,
        'After 3 innings catching, no pitching that calendar day'
      )
      await showTop(web, DIVISION_SUBTITLE)
      await ctx.checkpoint('rules-outs', {
        readBack: async () => {
          await expectPlaced(web)
        },
        golden: await stableGolden(web, world.nonce)
      })
      // The outfield rows this scenario set, further down: the catcher
      // counts toward the outfield, which is required.
      await showMiddle(
        web,
        '[role="switch"][aria-label="Require Minimum Outfield"]'
      )
      await ctx.checkpoint('rules-outs-outfield', {
        readBack: async () => {
          expect(await switched(web, 'Require Minimum Outfield')).equals(true)
          expect((await holds(web, 'Catcher counts as')).selected).equals(
            'Outfield'
          )
        },
        golden: await stableGolden(web, world.nonce)
      })
      // And the catcher's limit and block, below the sitting rules.
      await showMiddle(web, pill('Catcher Inning Limit'))
      await ctx.checkpoint('rules-outs-catcher', {
        expect: [
          { text: 'After 3 innings catching, no pitching that calendar day' }
        ],
        readBack: async () => {
          expect((await holds(web, 'Catcher Inning Limit')).selected).equals(
            '4'
          )
          expect(
            (await holds(web, 'Catching Blocks Pitching')).selected
          ).equals('3')
        },
        golden: await stableGolden(web, world.nonce)
      })
      await save(ctx, web, 'division')

      // The stored set is the new shape, and only that.
      await ctx.checkpoint('outs-saved', {
        readBack: async () => {
          const stored = (await readRules(web, 'division', divisionB))
            .playingTimeRules!
          expect(stored).deep.include({
            defensivePlayingTime: true,
            measuredIn: 'outs',
            outs: { required: 6, consecutive: false },
            catcherCountsAs: 'outfield',
            requireMinimumOutfield: true,
            catcherMaxInnings: 4,
            catcherBlocksPitching: 3
          })
          expect(stored.largeRoster).deep.equals({
            enabled: true,
            players: 15,
            outs: { required: 3, consecutive: false },
            innings: { minimum: 1, completeBy: 4, countPartial: 'fullOnly' }
          })
          for (const gone of [
            'mandatoryPlay',
            'applyInShortenedGames',
            'stricterMinimumInnings',
            'infieldPositions',
            'catcherInningLimit',
            'catcherBlocksIfCatchesFourth',
            'trackSeasonInfieldBalance',
            'rotateLeadoff',
            'mustPlayNextSuggestions'
          ])
            expect(stored, gone).not.have.property(gone)
        }
      })
    },

    'narrow-screens': async ctx => {
      const world = await ctx.fixture('group-hierarchy')
      const web = await signedInPage(ctx, 'leagueAdmin')
      for (const [width, height] of [
        [320, 568],
        [375, 667]
      ]) {
        await web.resize({ width, height })
        await openSettings(ctx, web, 'division', world.ids.divisionA)
        await openRules(web, 'Off', DIVISION_SUBTITLE)
        await toggle(web, 'Require Defensive Playing Time')
        await toggle(web, 'Reduced Requirement for Large Rosters')
        await ctx.checkpoint(`narrow-${width}`, {
          readBack: async () => {
            await expectPlaced(web, true)
            // Some pill there is under its name: the narrow case is reached.
            expect(
              (await placed(web)).some(one => one.below),
              `${width}`
            ).equals(true)
            const rows = await steppers(web)
            expect(rows.length).greaterThan(0)
            for (const one of rows) {
              expect(one.right, `${width}: ${one.row} at the right`).equals(
                true
              )
              expect(one.placed, `${width}: ${one.row} beside or under`).equals(
                true
              )
              expect(one.nameWidth, `${width}: ${one.row}`).greaterThanOrEqual(
                119.5
              )
            }
            // "Following requirements when ≥ 15 players present" breaks no
            // word: its name keeps 120 points, wider than any word in it.
            expect(
              rows.some(one => one.row.includes('players present')),
              `${width}: the large roster's row`
            ).equals(true)
          }
        })
      }
    }
  }
})
