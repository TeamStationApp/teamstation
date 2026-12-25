import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  type FieldScorer,
  labelled,
  openFieldScorer,
  STEP_MS,
  visible
} from '../../../rigs/scoring/port/runner-outs'

/**
 * On the hosts' Defense tab, fielders drag between positions with no hold:
 * a touch that moves 9 px is a tap and clears the position, one that moves
 * 10 px lifts the card at once; a fielder dropped on an empty position moves
 * there, one dropped on an occupied position swaps with the man there. Blue
 * Help and red Clear sit in the field's top corners, clear of every card,
 * and Clear empties every position, the pitcher's too, after which scoring
 * waits for a pitcher.
 */

const DRAGGED = '[data-testid="Roster dragged card"]'
const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']

const card = (position: string): string =>
  `[data-roster-target="defense-${position}"]`

/** The player id at a position, or null when it is empty. */
async function fielder(
  s: FieldScorer,
  position: string
): Promise<string | null> {
  return await s.page.$eval(card(position), node =>
    node.getAttribute('data-roster-player')
  )
}

async function centre(s: FieldScorer, css: string): Promise<[number, number]> {
  return await s.page.$eval(css, node => {
    const r = node.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2] as [number, number]
  })
}

/** Waits until no animation on the page is running. */
async function settle(s: FieldScorer): Promise<void> {
  await s.page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every(animation => animation.playState !== 'running'),
    { timeout: STEP_MS }
  )
}

/**
 * A finger on `position`'s card that travels `distance` px right with no
 * hold, then on to `target`'s card when given, and lifts. Answers whether
 * the card lifted within 400 ms of the move.
 */
async function touchDrag(
  s: FieldScorer,
  position: string,
  distance: number,
  target?: string
): Promise<boolean> {
  const [x, y] = await centre(s, card(position))
  await s.m.pointerDown({
    x: Math.round(x),
    y: Math.round(y),
    pointerType: 'touch'
  })
  let lifted = false
  try {
    await s.m.pointerMove({ x: Math.round(x + distance), y: Math.round(y) })
    lifted = await s.page.waitForSelector(DRAGGED, { timeout: 400 }).then(
      () => true,
      () => false
    )
    if (target != null) {
      const [tx, ty] = await centre(s, card(target))
      await s.m.pointerMove({ x: Math.round(tx), y: Math.round(ty), steps: 8 })
      // The lifted card follows the finger: once it stands over the
      // target, the drop lands there.
      await s.page.waitForFunction(
        (css: string, tx: number, ty: number) => {
          const node = document.querySelector(css)
          if (node == null) return false
          const r = node.getBoundingClientRect()
          return (
            Math.abs(r.x + r.width / 2 - tx) <= 6 &&
            Math.abs(r.y + r.height / 2 - ty) <= 6
          )
        },
        { timeout: 5000 },
        DRAGGED,
        tx,
        ty
      )
    }
  } finally {
    await s.m.pointerUp({})
  }
  await settle(s)
  return lifted
}

interface Corner {
  left: number
  right: number
  top: number
  bottom: number
  color: string
}

interface Corners {
  field: { left: number; right: number; top: number }
  help: Corner | null
  clear: Corner | null
  cards: Array<Omit<Corner, 'color'>>
}

/** Where Help, Clear and the position cards sit in the defensive field. */
async function corners(s: FieldScorer): Promise<Corners> {
  return await s.page.$eval('[data-testid="Defensive field"]', field => {
    const box = (node: Element): DOMRect => node.getBoundingClientRect()
    const word = (label: string): Corner | null => {
      const node = field.querySelector(`[aria-label="${label}"]`)
      if (node == null) return null
      const r = box(node)
      const text = node.querySelector('[dir="auto"]')
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        color: text == null ? '' : window.getComputedStyle(text).color
      }
    }
    const cards = Array.from(
      field.querySelectorAll('[data-testid$=" card"]')
    ).map(card => {
      const r = box(card)
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    })
    const r = box(field)
    return {
      field: { left: r.left, right: r.right, top: r.top },
      help: word('Defense help'),
      clear: word('Clear Defense'),
      cards
    }
  })
}

export default defineHarness({
  id: 'scoring/defense-roster/fielder-drag-and-clear',
  title:
    'Fielders drag with no hold, swap on an occupied position, and are cleared from the red Clear',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'drag-swap-tap-and-clear': async ctx => {
      const s = await openFieldScorer(ctx, {
        size: { width: 402, height: 874 },
        touch: true
      })
      // The hosts' roster sheet, on its Defense tab: they field first.
      await s.scorer.click('Open scoring menu')
      await s.scorer.click('Set Team Rosters')
      await visible(s.page, labelled('Save Rosters'))
      await s.scorer.click('Home Team')
      await s.scorer.click('Defense')
      await rosterPane(s.page, 'Defense')
      await s.page.waitForSelector(card('P'), { visible: true })
      await ctx.checkpoint(
        'help-and-clear-in-corners',
        {
          readBack: async () => {
            // No Roster title over the cards: blue Help and red Clear sit
            // in the field's top corners, clear of every position card.
            expect(
              await s.page.$('[data-testid="Defense roster header"]')
            ).equals(null)
            const { field, help, clear, cards } = await corners(s)
            expect(help, 'Help').not.equals(null)
            expect(clear, 'Clear').not.equals(null)
            expect(help!.left - field.left).closeTo(4, 1)
            expect(field.right - clear!.right).closeTo(4, 1)
            expect(help!.top - field.top).closeTo(4, 1)
            expect(clear!.top - field.top).closeTo(4, 1)
            // The sheet's own red, scoringSurface.danger.
            expect(clear!.color).equals('rgb(248, 113, 113)')
            expect(cards).has.length(9)
            for (const control of [help!, clear!])
              for (const card of cards)
                expect(
                  control.right <= card.left ||
                    control.left >= card.right ||
                    control.bottom <= card.top ||
                    control.top >= card.bottom
                ).equals(true)
          }
        },
        s.m
      )
      // Swap: first base's man dropped on short trades places with him.
      const first = await fielder(s, '1B')
      const short = await fielder(s, 'SS')
      const swapLifted = await touchDrag(s, '1B', 12, 'SS')
      await ctx.checkpoint(
        'occupied-drop-swaps',
        {
          readBack: async () => {
            expect(swapLifted, 'lifted with no hold').equals(true)
            await eventually(async () => {
              expect(await fielder(s, 'SS')).equals(first)
              expect(await fielder(s, '1B')).equals(short)
            })
          }
        },
        s.m
      )
      // A 9 px touch is a tap: the catcher's spot empties.
      const catcher = await fielder(s, 'C')
      expect(catcher).not.equals(null)
      const tapLifted = await touchDrag(s, 'C', 9)
      await ctx.checkpoint(
        'short-touch-clears',
        {
          readBack: async () => {
            expect(tapLifted, 'a 9 px touch lifts nothing').equals(false)
            await eventually(async () => {
              expect(await fielder(s, 'C')).equals(null)
            })
          }
        },
        s.m
      )
      // A 10 px touch lifts the pitcher at once; dropped on the empty
      // catcher's spot he moves there and the mound empties.
      const pitcher = await fielder(s, 'P')
      const moveLifted = await touchDrag(s, 'P', 10, 'C')
      await ctx.checkpoint(
        'empty-drop-moves',
        {
          readBack: async () => {
            expect(moveLifted, 'a 10 px touch lifts at once').equals(true)
            await eventually(async () => {
              expect(await fielder(s, 'C')).equals(pitcher)
              expect(await fielder(s, 'P')).equals(null)
            })
          }
        },
        s.m
      )
      // Clear empties every position.
      await s.scorer.click('Clear Defense')
      await ctx.checkpoint(
        'clear-empties-defense',
        {
          readBack: async () => {
            await eventually(async () => {
              for (const position of POSITIONS)
                expect(await fielder(s, position), position).equals(null)
            })
          }
        },
        s.m
      )
      await s.scorer.click('Save Rosters')
      await s.page.waitForFunction(
        () => document.querySelector('[aria-label="Save Rosters"]') == null,
        { timeout: STEP_MS }
      )
      // Scoring waits for a pitcher.
      await s.page.waitForFunction(
        () => document.body.innerText.includes('Assign a pitcher'),
        { timeout: STEP_MS }
      )
      await ctx.checkpoint(
        'scoring-waits-for-pitcher',
        {
          readBack: async () => {
            expect(
              await s.page.evaluate(() =>
                document.body.innerText.includes('Assign a pitcher')
              ),
              'Assign a pitcher shown'
            ).equals(true)
            expect(
              await s.page.$eval(
                '[aria-label="Ball"]',
                node => node.getAttribute('aria-disabled') === 'true'
              )
            ).equals(true)
          }
        },
        s.m
      )
    }
  }
})
