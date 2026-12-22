import { defineHarness } from '../../../core/spec'
import {
  center,
  type PhoneScorer,
  rotateNotice,
  withPhoneScorer
} from '../../../rigs/scoring/phoneWebScorer'
import { backFromRosters } from '../../../rigs/scoring/rosterFooter'

/** A finger slid across a selector, through its middle, at once. */
async function swipeTabs(s: PhoneScorer, a: string, b: string): Promise<void> {
  const from = center(await s.find(new RegExp('^' + a + '$')))
  const to = center(await s.find(new RegExp('^' + b + '$')))
  await s.gesture([from, { x: (from.x + to.x) / 2, y: from.y }, to], 0)
}

/**
 * The roster sheet's immediate drags in Safari on an iPhone: Fielder's
 * Choice is not offered with the bases empty, a tapped bench player is
 * appended to the lineup, the selectors slide, a dragged player replaces a
 * defender, a lineup drag reorders at once, Cancel restores the roster, and
 * the sheet opens full screen in landscape.
 */
export default defineHarness({
  id: 'scoring/phone-web/roster-drag',
  title:
    'Safari roster drags append, replace and reorder at once, and Cancel restores the roster',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'immediate-drags-and-cancel': async ctx => {
      await withPhoneScorer(ctx, async s => {
        await s.orient('portrait')
        await s.freshGame({ restart: true })
        await s.tap('Swing in Play')
        await s.absent("^Fielder's Choice$")
        await s.touch({ x: 20, y: 300 })
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await s.shot('roster-initial')
        // The sheet opens on the Roster; the lineup's buttons are under Lineup.
        await s.tap('Lineup')
        await s.tap('Remove Player 2')
        await s.tap('Add Player 2 to Lineup')
        await s.shot('tap-appended')
        await swipeTabs(s, 'Away Team', 'Home Team')
        await s.shot('home-slider')
        await swipeTabs(s, 'Lineup', 'Defense')
        // The Defense tab keeps its instructions behind its Help.
        await s.visible('^Defense help$')
        await s.tap('Clear P')
        const from = center(await s.find(/^Player 1$/))
        const slot = await s.find(/^Clear C$/)
        await s.gesture(
          [from, { x: slot.x - 65, y: slot.y + slot.height / 2 }],
          0
        )
        await s.shot('defense-replaced')
        await swipeTabs(s, 'Home Team', 'Away Team')
        await swipeTabs(s, 'Defense', 'Lineup')
        await s.visible('^Tap to add to lineup')
        const source = center(await s.find(/^Drag Jordan K\.$/))
        const target = center(await s.find(/^Drag Player 3$/))
        await s.gesture([source, target], 0)
        await s.shot('immediate-lineup-reorder')
        // Cancel puts the order back in the sheet, which stays open.
        await s.tap('Cancel')
        await s.visible('^Reorder Jordan K\\.$')
        await backFromRosters(s.m)
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await s.tap('Lineup')
        await ctx.checkpoint(
          'cancel-restores-roster',
          { expect: [{ text: '^Reorder Jordan K\\.$' }] },
          s.m
        )
        await s.shot('cancel-restores-roster')
        await backFromRosters(s.m)
        // The rosters are portrait only too: sideways, the sheet asks to be
        // turned back, and is there again upright (Paul, 2026-12-01).
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        await rotateNotice(s, 'roster-landscape')
        await backFromRosters(s.m)
        s.log(
          'PASS roster immediate drag, append, defense replacement, slider swipes and cancel in Safari'
        )
      })
    }
  }
})
