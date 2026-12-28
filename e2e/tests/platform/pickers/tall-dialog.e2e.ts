import { expect } from 'chai'

import { checkMotion } from '../../../core/motion'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { motionPage } from '../../../rigs/app/motionPage'
import {
  must,
  openStageWeb,
  stagePaths,
  WORLD
} from '../../../rigs/schedule/divisionStages'

/**
 * A dialog taller than its window, the venue's Add field at 320x640: it
 * scrolls to its own edges, inside its round corners, and at its end its
 * buttons stand a rem inside it. Refused at length, its words grow in and it
 * scrolls to them and to its button, a rem inside it too, and nothing snaps,
 * with Reduce Motion on as well.
 */

const WINDOW = { width: 320, height: 640 }
const HINT = 'The sizes it can be set up in.'
const REFUSED =
  'Another field of this venue has that name. Choose a name that tells the two apart on a schedule, such as its number or its place in the park, and try again.'
const MARK = 'data-e2e-tall-dialog'
/** The dialog's room, in px: a rem. */
const ROOM = 16

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface Edges {
  top: number
  bottom: number
}

interface Dialog {
  /** The round box, and the scroller in it. */
  box: Edges
  scroller: Edges
  /** How far the scroller goes, and where it is. */
  far: number
  at: number
  /** Whether what is drawn just inside each corner of the box is the dialog's. */
  corners: boolean[]
  /** The words of a refusal, when there are any. */
  words: Edges | null
  add: Edges
  cancel: Edges
}

/** Marks the dialog's scroller and its button, and reads where they stand. */
async function dialogOf({ web }: WebSession): Promise<Dialog> {
  return await web.evaluate(
    (hint: string, mark: string) => {
      const edges = (node: Element): { top: number; bottom: number } => {
        const { top, bottom } = node.getBoundingClientRect()
        return { top, bottom }
      }
      const hints = [...document.querySelectorAll<HTMLElement>('*')].filter(
        node =>
          node.childElementCount === 0 &&
          String(node.textContent).startsWith(hint)
      )
      let scroller: HTMLElement | null = hints[hints.length - 1]
      while (
        scroller !== null &&
        !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
      )
        scroller = scroller.parentElement
      if (scroller === null) throw new Error('the dialog has no scroller')
      const box = scroller.parentElement!
      const buttons = [
        ...scroller.querySelectorAll<HTMLElement>('[role="button"]')
      ]
      const named = (name: string): HTMLElement => {
        const found = buttons.filter(
          node => String(node.textContent).trim() === name
        )
        if (found.length === 0) throw new Error(`the dialog has no ${name}`)
        return found[found.length - 1]
      }
      const add = named('Add field')
      scroller.setAttribute(mark, 'scroller')
      add.setAttribute(mark, 'add')
      const { left, right, top, bottom } = box.getBoundingClientRect()
      const alert = scroller.querySelector('[role="alert"]')
      return {
        box: edges(box),
        scroller: edges(scroller),
        far: scroller.scrollHeight - scroller.clientHeight,
        at: scroller.scrollTop,
        corners: [
          [left + 1, top + 1],
          [right - 1, top + 1],
          [left + 1, bottom - 1],
          [right - 1, bottom - 1]
        ].map(([x, y]) => box.contains(document.elementFromPoint(x, y))),
        words: alert === null ? null : edges(alert),
        add: edges(add),
        cancel: edges(named('Cancel'))
      }
    },
    HINT,
    MARK
  )
}

async function scrollTo({ web }: WebSession, share: number): Promise<void> {
  await web.evaluate(
    (css: string, part: number) => {
      const scroller = document.querySelector(css)!
      scroller.scrollTop =
        (scroller.scrollHeight - scroller.clientHeight) * part
    },
    `[${MARK}="scroller"]`,
    share
  )
  await sleep(300)
}

/** `inner` is whole, a rem inside `box`; a point of rounding is not a cut. */
function inside(inner: Edges, box: Edges, what: string): void {
  expect(inner.top, `${what}, top`).at.least(box.top + ROOM - 1)
  expect(inner.bottom, `${what}, bottom`).at.most(box.bottom - ROOM + 1)
}

async function scrolledAndRefused(
  ctx: HarnessContext,
  reducedMotion: boolean
): Promise<void> {
  const told = reducedMotion ? 'reduced' : 'motion'
  const { web, ids, visit } = await openStageWeb(ctx, 'park', {
    size: WINDOW,
    emulation: { reducedMotion }
  })
  const venueId = must(ids.venue, 'venue')
  await visit(stagePaths(ids).venue)
  await web.m.tapOn({ css: '[aria-label="Add field"]', timeout: 45000 })
  await web.web.waitFor(
    (hint: string) => document.body.innerText.includes(hint),
    { timeout: 20000 },
    HINT
  )
  await web.m.tapOn({ css: '[aria-label="Field name"]', timeout: 15000 })
  await web.m.inputText({ text: 'North diamond' })
  await web.m.waitForAnimationToEnd({ timeout: 3000 })
  const opened = await dialogOf(web)
  expect(opened.far, 'taller than its window').above(ROOM)

  await scrollTo(web, 0.5)
  await ctx.checkpoint(`${told}-part-way`, {
    readBack: async () => {
      const dialog = await dialogOf(web)
      expect(dialog.at).above(0)
      expect(dialog.at).below(dialog.far)
      // Rows go on to the dialog's own edge, and none covers a round corner.
      expect(dialog.scroller.top).closeTo(dialog.box.top, 1)
      expect(dialog.scroller.bottom).closeTo(dialog.box.bottom, 1)
      expect(dialog.corners).deep.equals([false, false, false, false])
    }
  })
  await web.m.takeScreenshot(ctx.artifact(`tall-dialog-part-${told}.png`))

  await scrollTo(web, 1)
  await ctx.checkpoint(`${told}-at-its-end`, {
    readBack: async () => {
      const dialog = await dialogOf(web)
      inside(dialog.add, dialog.box, 'Add field')
      inside(dialog.cancel, dialog.box, 'Cancel')
    }
  })
  await web.m.takeScreenshot(ctx.artifact(`tall-dialog-end-${told}.png`))

  await web.m.mockNetwork({
    url: `*/api/v1/venues/${venueId}/fields`,
    response: {
      status: 409,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'conflict', message: REFUSED })
    }
  })
  const report = await checkMotion(
    motionPage(web.m),
    `refused-${told}`,
    async () => {
      await web.m.tapOn({ css: `[${MARK}="add"]`, timeout: 15000 })
      await web.web.waitFor(
        (words: string) => document.body.innerText.includes(words),
        { timeout: 15000 },
        REFUSED
      )
      // Its words grow in, and then it scrolls to them.
      await sleep(1500)
    },
    {
      dir: ctx.artifact('motion'),
      strip: false,
      reducedMotion,
      // With Reduce Motion on, the words' room, itself drawn as nothing, is
      // given at once; the words fade in it.
      ignore: reducedMotion ? [{ name: 'refusal-room' }] : []
    }
  )
  await ctx.checkpoint(`${told}-refused`, {
    readBack: async () => {
      const dialog = await dialogOf(web)
      expect(dialog.words, 'the refusal').not.equals(null)
      inside(dialog.words!, dialog.box, 'the refusal')
      inside(dialog.add, dialog.box, 'Add field')
      expect(report.settled).deep.equals({ before: true, after: true })
      expect(
        report.flags.map(flag => `${flag.kind}: ${flag.detail}`)
      ).deep.equals([])
    }
  })
  await web.m.takeScreenshot(ctx.artifact(`tall-dialog-refused-${told}.png`))
  await web.m.clearNetworkMocks()
}

export default defineHarness({
  id: 'platform/pickers/tall-dialog',
  title:
    'A dialog taller than its window scrolls to its own edges, and brings a refusal and its button a rem inside them',
  kind: 'e2e',
  covers: [
    'src/app/components/PickerDialog.tsx',
    'src/app/screens/VenueScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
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
  faults: [],
  manual: false,
  scenarios: {
    'scrolled-and-refused': async ctx => {
      await scrolledAndRefused(ctx, false)
      await scrolledAndRefused(ctx, true)
    }
  }
})
