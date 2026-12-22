import { BlockedError } from '../../../core/result'
import { defineHarness } from '../../../core/spec'
import {
  center,
  type PhoneScorer,
  tapInRosterSheet,
  withPhoneScorer
} from '../../../rigs/scoring/phoneWebScorer'
import { backFromRosters } from '../../../rigs/scoring/rosterFooter'

/** A finger slid from one segment of a selector onto another, at once. */
async function swipeTabs(s: PhoneScorer, a: string, b: string): Promise<void> {
  const from = center(await s.find(new RegExp('^' + a + '$')))
  const to = center(await s.find(new RegExp('^' + b + '$')))
  await s.gesture([from, to], 0)
}

/**
 * The switch-hitter hint and the roster's selectors in Safari on an iPhone:
 * the hint shows until OK, the team and Lineup/Defense selectors follow a
 * tap or a slide, and a new player's throwing and batting hands follow a
 * slide, then Bats S, before Cancel leaves both sheets.
 */
export default defineHarness({
  id: 'scoring/phone-web/selector-swipes',
  title:
    'Safari scoring dismisses the switch-hitter hint and slides the roster and handedness selectors',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-preview'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      // The field draws in 3D: a GPU, so a physical iPhone.
      devices: [
        { role: 'browser', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'hint-and-selectors': async ctx => {
      await withPhoneScorer(ctx, async s => {
        await s.orient('portrait')
        // The hint is for a switch hitter: Jordan K. (00), the Owls' leadoff,
        // bats both ways in this scenario's own world.
        const control = ctx.stack.control
        if (control == null)
          throw new BlockedError('needs a stack whose database can be set up')
        await control.sql(
          "update users set bats = 'switch' where id in (select user_id from memberships where team_id = $1 and jersey = '00')",
          [s.world.ids.awayTeam]
        )
        await s.freshGame({ restart: true, dismiss: false })
        if (!(await s.nodes()).some(n => n.text === 'OK')) {
          // The hint was shown before on this browser: its count reset.
          await s.tap('Open scoring menu')
          await s.tap('Settings')
          await s.tap('Reset shown count')
          // Settings closes with Done.
          await s.tap('Done')
          // A fresh page: the screen remembers which at-bats it has hinted
          // by their number and batter, not their game.
          await s.freshGame({ restart: true, dismiss: false })
        }
        await s.visible('Drag hitter to other box to switch hitting position.')
        await s.shot('switch-hitter-hint')
        await s.tap('OK')
        await s.absent('Drag hitter to other box to switch hitting position.')
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await swipeTabs(s, 'Away Team', 'Home Team')
        // The Hawks' roster: only they have a Player 1 (the selector's team
        // names are no text of their own).
        await s.visible('^Player 1, jersey 1,')
        await s.shot('home-selector')
        await swipeTabs(s, 'Lineup', 'Defense')
        // The Defense tab keeps its instructions behind its Help.
        await s.visible('^Defense help$')
        await s.shot('defense-selector')
        await s.tap('Lineup')
        await s.tap('Away Team')
        await ctx.checkpoint(
          'away-roster',
          // The Owls' lineup: Jordan K. is theirs alone.
          { expect: [{ text: '^Reorder Jordan K\\.$' }] },
          s.m
        )
        // Players are made from the Roster tab: its segment, first in the
        // tree (the Lineup tab's column is headed "Roster" too).
        await s.touch(center(await s.find(/^Roster$/)))
        await tapInRosterSheet(s, 'Create Player')
        await s.visible('^First Name$')
        // No keyboard is up (Safari raises none for a field a script
        // focused), and hiding one that isn't there swipes the sheet away.
        await swipeTabs(s, 'Throws R', 'Throws L')
        await swipeTabs(s, 'Bats R', 'Bats L')
        await s.tap('Bats S')
        await s.shot('handedness-selectors')
        await s.tap('Cancel')
        await s.absent('^First Name$')
        await backFromRosters(s.m)
        s.log(
          'PASS Safari hint dismissal, team and mode tap/swipe, player handedness tap/swipe and cancellation'
        )
      })
    }
  }
})
