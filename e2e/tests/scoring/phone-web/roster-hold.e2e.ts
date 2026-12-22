import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  type Bounds,
  center,
  withPhoneScorer
} from '../../../rigs/scoring/phoneWebScorer'

/**
 * Holding and flicking on the roster sheet in Safari on an iPhone: a quick
 * swipe on an enabled row scrolls the list rather than lifting the row, a
 * held row drops into the lineup, a held defender drops onto Unassigned and
 * fills the cleared pitcher, and Save keeps it.
 */
export default defineHarness({
  id: 'scoring/phone-web/roster-hold',
  title:
    'Safari roster rows scroll on a quick swipe and move on a hold, in the lineup and on defense',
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
    'quick-scroll-and-held-drops': async ctx => {
      await withPhoneScorer(ctx, async s => {
        await s.freshGame({ restart: true })
        await s.tap('Open scoring menu')
        await s.tap('Set Team Rosters')
        // The roster sheet has no title now: its tabs show it open, as Save
        // Rosters waits, disabled, for an edit.
        await s.visible('^Defense$')
        // The sheet opens on the Roster; the lineup's buttons are under Lineup.
        await s.tap('Lineup')
        // Enough players in the Roster column for it to scroll: the rest of
        // the order is taken out, the row under Jordan K. each time.
        for (const n of [2, 3, 4, 5, 6, 7, 8, 9])
          await s.tap(`Remove Player ${n}`)
        await s.shot('hold-start')
        const row = async (text: string): Promise<Bounds> => {
          const n = (await s.nodes()).find(node => node.text === text)
          if (n?.bounds == null) throw new Error(`No row ${text}`)
          return n.bounds
        }
        // Away from a row's drag bar (≡, at its left) a quick flick scrolls
        // the column; only a held press drags (Paul, 2026-12-01).
        const flicked = 'Add Player 5 to Lineup'
        const before = await row(flicked)
        const from = {
          x: before.x + before.width * 0.7,
          y: before.y + before.height / 2
        }
        await s.gesture(
          [from, { x: from.x, y: from.y - 90, duration: 250 }],
          40
        )
        await s.shot('quick-scroll')
        expect(
          (await row(flicked)).y,
          'A quick flick away from the drag bar must scroll the Roster column'
        ).lessThan(before.y - 30)
        // Back to the top, flicked away from the rows' drag bars too.
        const list = await row('Roster players')
        const across = list.x + list.width * 0.7
        await s.gesture(
          [
            { x: across, y: list.y + 25 },
            { x: across, y: list.y + list.height - 20, duration: 300 }
          ],
          40
        )
        // On the drag bar, the same quick move takes the player at once.
        const barred = await row('Add Player 2 to Lineup')
        const onto = center(await row('Reorder Jordan K.'))
        await s.gesture(
          [
            { x: barred.x + 20, y: barred.y + barred.height / 2 },
            { x: onto.x, y: onto.y + 10, duration: 300 }
          ],
          40
        )
        await s.visible('^Reorder Player 2$')
        await s.shot('drag-bar-drop')
        // Elsewhere on the row, a held press drags.
        await s.m.dragAndDrop({
          from: { text: '^Add Player 3 to Lineup$' },
          to: { text: '^Reorder Player 2$' },
          holdDuration: 600,
          duration: 800
        })
        await s.visible('^Reorder Player 3$')
        await s.shot('held-drop')
        await s.tap('Defense')
        await s.tap('Clear P')
        await s.m.dragAndDrop({
          from: { text: '^Jordan K\\.$' },
          to: { text: '^Unassigned$' },
          holdDuration: 600,
          duration: 800
        })
        const assigned = (await s.nodes()).find(n => n.text === 'Clear P')
        expect(
          assigned != null && assigned.enabled !== false,
          'Pitcher must be assigned after held defensive drop'
        ).equals(true)
        await s.shot('held-defense')
        await s.tap('Save Rosters')
        await s.visible('^Undo Set team roster$')
        s.log(
          'PASS Safari quick roster scrolling, held lineup insertion and defensive drop, Save'
        )
      })
    }
  }
})
