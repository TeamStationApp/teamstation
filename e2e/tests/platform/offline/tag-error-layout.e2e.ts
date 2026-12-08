import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  label,
  type Node,
  openOfflinePhone
} from '../../../rigs/platform/offlineScreens'
import {
  offlineSpec,
  offlineWorld,
  PHONES,
  scoringOnline
} from '../../../rigs/platform/offlineSpec'
import { stall, whileShaped } from '../../../rigs/platform/phoneNetwork'

/**
 * The tag editor's tags-load error moves nothing in the editor (#539). On a
 * stalled link the editor opens with no message, and a little later its
 * tags fail to load and it says so above Save tag. Notices never move
 * content: Cancel, the New tag field and Save tag stay where they were,
 * under a finger already reaching for one. The editor's sheet stands on the
 * bottom of the screen, so a message line that only exists while it shows
 * grows the sheet upward and moves what is above it. The keyboard stays
 * down, so only the message can move them.
 */

const HISTORY = /^Tap event to assign a tag\.$/
/** What the editor says when its tags fail to load on a stalled link. */
const LOAD_ERROR = /Cannot reach TeamStation|could not be loaded/
/** The editor's controls, by accessible name. */
const CONTROLS = ['Cancel', 'New tag', 'Save tag']

interface Read {
  /** ms since the editor was opened. */
  at: number
  /** Each control's top, when the read shows all of them. */
  tops?: Record<string, number>
  /** The load error, if this read shows it. */
  error?: string
}

export default offlineSpec({
  id: 'platform/offline/tag-error-layout',
  title:
    "The tag editor's tags-load error on a stalled link moves none of its controls",
  fixtures: ['offline-cache'],
  surfaces: { 'ios-app': PHONES['ios-app'] },
  apps: ['teamstation-ios'],
  // The tag editor's layout and the sheet it stands in, not every offline path.
  covers: [
    'src/app/scoring/EventTagEditor.tsx',
    'src/app/scoring/ScoringSheet.tsx'
  ],
  minutes: 8,
  // The scenarios that shape the phone's link through Mason (phoneNetwork).
  scenarioNeeds: {
    'error-keeps-save': ['network-shaping']
  },
  scenarios: {
    'error-keeps-save': async ctx => {
      await offlineWorld(ctx)
      const phone = await openOfflinePhone(ctx, 'scorer')
      const isUndo = (n: Node): boolean =>
        label(n).startsWith('Undo ') && (n.type ?? '').includes('Button')
      await whileShaped(phone.m, async () => {
        await scoringOnline(phone)
        await stall(phone.m)
        expect(await phone.pitch(), 'a pitch to tag is taken').matches(/^Undo /)
        const undo = (await phone.nodes()).find(isUndo)
        if (undo == null) throw new Error('no Undo control to hold')
        await phone.tapNode(undo, 2200)
        if ((await phone.waitFor(HISTORY, 30000)) == null) {
          await phone.tapNode(undo, 2200)
          await phone.waitFor(HISTORY, 30000)
        }
        const row = await phone.waitFor(/^Tag event: /, 30000)
        if (row == null) throw new Error('the tag history has no play to tag')
        await phone.tapNode(row)
        const opened = Date.now()
        const reads: Read[] = []
        const read = async (): Promise<Read> => {
          const at = Date.now() - opened
          const nodes = await phone.nodes()
          const tops = Object.fromEntries(
            CONTROLS.map(name => [
              name,
              nodes.find(n => label(n) === name)?.bounds?.y
            ])
          )
          const error = nodes.map(label).find(text => LOAD_ERROR.test(text))
          const seen: Read = {
            at,
            ...(Object.values(tops).every(top => top != null)
              ? { tops: tops as Record<string, number> }
              : {}),
            ...(error == null ? {} : { error })
          }
          reads.push(seen)
          return seen
        }
        // The controls with no message yet, then with the load error, each
        // the same in two reads in a row: the frames have settled.
        const settled = async (
          withError: boolean,
          timeout: number
        ): Promise<Read | undefined> => {
          const end = Date.now() + timeout
          let last: Read | undefined
          while (Date.now() < end) {
            const now = await read()
            const fits = now.tops != null && (now.error != null) === withError
            if (
              fits &&
              last != null &&
              JSON.stringify(last.tops) === JSON.stringify(now.tops)
            )
              return now
            last = fits ? now : undefined
            if (!withError && now.error != null) return undefined
          }
          return undefined
        }
        const before = await settled(false, 30000)
        await phone.m.takeScreenshot({ path: ctx.artifact('before-error.png') })
        if (before == null) {
          writeFileSync(
            ctx.artifact('editor-reads.json'),
            JSON.stringify(reads, null, 2)
          )
          throw new Error(
            'the editor did not settle before the tags-load error showed'
          )
        }
        const after = await settled(true, 60000)
        await phone.m.takeScreenshot({ path: ctx.artifact('with-error.png') })
        writeFileSync(
          ctx.artifact('editor-reads.json'),
          JSON.stringify(reads, null, 2)
        )
        await ctx.checkpoint(
          'error-keeps-save',
          {
            expect: [{ text: 'Save tag' }],
            readBack: async () => {
              expect(
                before,
                'the editor settled before the tags-load error showed'
              ).not.equals(undefined)
              expect(after, 'the tags-load error showed').not.equals(undefined)
              expect(
                after!.tops,
                'Cancel, New tag and Save tag stay where they were when the error shows'
              ).deep.equals(before.tops)
            }
          },
          phone.m
        )
      })
    }
  }
})
