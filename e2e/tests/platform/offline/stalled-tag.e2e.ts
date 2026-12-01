import { expect } from 'chai'

import {
  label,
  OFFLINE_MASK,
  openOfflinePhone,
  pauseMs
} from '../../../rigs/platform/offlineScreens'
import {
  offlineSpec,
  offlineWorld,
  PHONES,
  scoringOnline
} from '../../../rigs/platform/offlineSpec'
import { stall, whileShaped } from '../../../rigs/platform/phoneNetwork'
import { TAG_CLOSE_MS, withinBudget } from '../../../rigs/platform/timing'

/**
 * An event tag saved on a stalled link (traffic held 30 s each way): the
 * editor closes at once, and the history shows the tag on its play. The
 * tag history opens from a hold on Undo on iOS only (on Android a hold
 * opens nothing, on the base build as well), so this is the iPhone's spec.
 */

const golden = { mask: OFFLINE_MASK }
const TAG = 'stalled'
const HISTORY = /^Tap event to assign a tag\.$/

export default offlineSpec({
  id: 'platform/offline/stalled-tag',
  title:
    'On a stalled link saving an event tag closes its editor at once, and the tag shows on its play',
  fixtures: ['offline-cache'],
  surfaces: { 'ios-app': PHONES['ios-app'] },
  apps: ['teamstation-ios'],
  minutes: 8,
  scenarios: {
    'tag-stalled': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      const isUndo = (n: { type?: string }, text: string): boolean =>
        text.startsWith('Undo ') && (n.type ?? '').includes('Button')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        const tagged = await phone.pitch()
        expect(tagged, 'a pitch to tag is taken').matches(/^Undo /)
        const undo = (await phone.nodes()).find(n => isUndo(n, label(n)))
        if (undo == null) throw new Error('no Undo control to hold')
        await phone.tapNode(undo, 2200)
        // One read of the screen takes seconds on the iPhone: poll well past it.
        await phone.waitFor(HISTORY, 30000)
        const row = await phone.waitFor(/^Tag event: /, 30000)
        if (row == null) throw new Error('the tag history has no play to tag')
        await phone.tapNode(row)
        const field = await phone.waitFor(/^New tag$/, 15000)
        if (field == null) throw new Error('the tag editor did not open')
        await phone.tapNode(field)
        await phone.type(TAG)
        // No hideKeyboard: on iOS it swipes down, dismissing the sheet.
        const save = await phone.waitFor(/^Save tag$/, 5000)
        const savedAt = Date.now()
        if (save != null) await phone.tapNode(save)
        else await phone.m.pressKey({ key: 'Enter' })
        const closed = await phone.gone(
          /^(Save tag|Saving tag…|New tag)$/,
          TAG_CLOSE_MS,
          undefined,
          savedAt
        )
        await pauseMs(Math.max(0, 2000 - (closed ?? TAG_CLOSE_MS)))
        await ctx.checkpoint(
          'tag-saved-closed',
          {
            expect: [{ text: 'Saving tag…', absent: true }],
            readBack: async () => {
              expect(
                withinBudget(closed, TAG_CLOSE_MS),
                `the editor closes at once (${closed ?? 'still open after 1 s'} ms)`
              ).equals(true)
            },
            golden
          },
          phone.m
        )
        if ((await phone.find(HISTORY)) == null) {
          const again = (await phone.nodes()).find(n => isUndo(n, label(n)))
          if (again != null) await phone.tapNode(again, 2200)
        }
        await phone.waitFor(HISTORY, 30000)
        const shown = await phone.waitFor(
          new RegExp(`\\b${TAG}\\b`, 'i'),
          30000
        )
        await ctx.checkpoint(
          'tag-stalled',
          {
            expect: [{ text: `.*\\b${TAG}\\b.*` }],
            readBack: async () => {
              expect(
                shown,
                `the saved tag "${TAG}" shows on its play`
              ).not.equals(undefined)
            },
            golden
          },
          phone.m
        )
      })
    }
  }
})
