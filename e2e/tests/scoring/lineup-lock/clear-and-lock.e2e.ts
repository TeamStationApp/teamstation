import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import { rosterAtRest } from '../../../rigs/rosterDrag'
import {
  act,
  checkpoint,
  type Field,
  fieldReady,
  labelled,
  openField,
  picture,
  present,
  ready,
  shown,
  tap
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * The lineup's Clear and its lock at the first pitch. Before the first
 * pitch the Lineup header has a red Clear on its right, each row a red X,
 * and Clear empties the order; after a pitch there is neither, a bench
 * player dropped on a row takes that slot, a swap of slots 3 and 4 bats the
 * one now in slot 3, and the bat icon marks that slot.
 */

const PHONE = { width: 402, height: 874 }

/** The away team's roster sheet, on its Lineup tab. */
async function lineupTab(f: Field): Promise<void> {
  await tap(f, 'Open scoring menu')
  await tap(f, 'Set Team Rosters')
  await shown(f, labelled('Save Rosters'))
  await tap(f, 'Lineup')
  await shown(f, '[data-roster-target="lineup-0"]')
}

/** The batting order shown, by name. */
async function order(f: Field): Promise<string[]> {
  await rosterAtRest(f.page)
  return (await f.page
    .evaluate(`[...document.querySelectorAll('[data-roster-target^="lineup-"][data-roster-player]')].map(node =>
    String(node.textContent).replace(/^\\D*\\d+\\. (#\\S+ )?/, '').replace(/\\W+$/, ''))`)) as string[]
}

/** Waits until no animation on the page is running. */
async function settled(f: Field): Promise<void> {
  await f.page.waitForFunction(
    `document.getAnimations().every(animation => animation.playState !== 'running')`,
    { timeout: 15000 }
  )
}

/** The centre of `css`'s box, a little in from its left: where its grip is. */
async function grip(f: Field, css: string): Promise<[number, number]> {
  return (await f.page.evaluate(`(() => {
    const r = document.querySelector(${scriptLiteral(css)}).getBoundingClientRect()
    return [r.x + Math.min(40, r.width / 2), r.y + r.height / 2]
  })()`)) as [number, number]
}

/**
 * A mouse drag, held until the card lifts, from `source` onto `target`, and
 * let go once the lifted card is over it.
 */
async function dragOnto(
  f: Field,
  source: string,
  target: string
): Promise<void> {
  await act(
    f,
    `document.querySelector(${scriptLiteral(source)}).scrollIntoView({ block: 'center' })`
  )
  await settled(f)
  const [fx, fy] = await grip(f, source)
  await f.m.pointerDown({ x: Math.round(fx), y: Math.round(fy) })
  try {
    await shown(f, '[data-testid="Roster dragged card"]')
    const [tx, ty] = await grip(f, target)
    await f.m.pointerMove({ x: Math.round(tx), y: Math.round(ty), steps: 12 })
    // The lifted card has followed the pointer over the target.
    await f.page.waitForFunction(
      `(() => {
        const card = document.querySelector('[data-testid="Roster dragged card"]')
        if (card == null) return false
        const r = card.getBoundingClientRect()
        return r.top <= ${Math.round(ty)} && r.bottom >= ${Math.round(ty)}
      })()`,
      { timeout: 5000 }
    )
  } finally {
    await f.m.pointerUp({})
  }
  await settled(f)
}

/** Four balls to the batter, and the next one up. */
async function walk(f: Field, next: string): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await ready(f)
    await tap(f, 'Ball')
  }
  await shown(f, `[aria-label*="Batter ${next}"]`, 45000)
}

/** The lineup slot the bat icon stands in. */
async function batSlot(f: Field): Promise<string | null> {
  return (await f.page.evaluate(
    `document.querySelector('[data-testid="batIcon"]').closest('[data-roster-target]').getAttribute('data-roster-target')`
  )) as string | null
}

/** The Lineup header's words, where each sits, its colour and whether it is cut. */
const HEADER = `(() => {
  const node = document.querySelector('[data-testid="Lineup header"]')
  const words = Array.from(node.querySelectorAll('*'))
    .filter(each => each.children.length === 0 && ['Lineup', 'Clear'].includes(String(each.textContent)))
    .map(each => {
      const r = each.getBoundingClientRect()
      return {
        text: String(each.textContent),
        left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        color: getComputedStyle(each).color,
        clipped: each.scrollWidth > each.clientWidth + 1
      }
    })
  return { words, right: node.getBoundingClientRect().right }
})()`

interface Word {
  text: string
  left: number
  right: number
  top: number
  color: string
  clipped: boolean
}

export default defineHarness({
  id: 'scoring/lineup-lock/clear-and-lock',
  title: 'The lineup is cleared before the first pitch and locked after it',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'clear-before-the-first-pitch': async ctx => {
      const f = await openField(ctx, { size: PHONE })
      await fieldReady(f)
      await lineupTab(f)
      await settled(f)
      await picture(f, 'lineup-header')
      const header = (await f.page.evaluate(HEADER)) as {
        words: Word[]
        right: number
      }
      const rows = (await order(f)).length
      const removes = (await f.page.evaluate(
        `document.querySelectorAll('[data-roster-target^="lineup-"] [aria-label^="Remove "]').length`
      )) as number
      await checkpoint(
        f,
        'clear-on-the-header',
        async () => {
          const lineup = header.words.find(word => word.text === 'Lineup')
          const clear = header.words.find(word => word.text === 'Clear')
          expect(lineup, 'Lineup').not.equals(undefined)
          expect(clear, 'Clear').not.equals(undefined)
          // One row: Lineup on the left, Clear right-justified, both whole.
          expect(clear!.left).greaterThan(lineup!.right)
          expect(Math.abs(clear!.right - header.right)).lessThan(2)
          expect(Math.abs(clear!.top - lineup!.top)).lessThan(4)
          expect(clear!.clipped || lineup!.clipped).equals(false)
          // The sheet's own red, scoringSurface.danger.
          expect(clear!.color).equals('rgb(248, 113, 113)')
          expect(rows).equals(9)
          expect(removes).equals(rows)
        },
        [{ id: 'Clear Lineup' }]
      )
      await tap(f, 'Clear Lineup')
      await f.page.waitForFunction(
        `document.querySelectorAll('[data-roster-target^="lineup-"][data-roster-player]').length === 0`,
        { timeout: 15000 }
      )
      await checkpoint(f, 'order-emptied', async () => {
        // Every player is back in the roster column.
        expect(
          await f.page.evaluate(
            `document.querySelectorAll('[data-roster-target="roster"] [data-roster-player]').length`
          )
        ).equals(9)
      })
      await tap(f, 'Cancel')
    },

    'locked-after-the-first-pitch': async ctx => {
      const f = await openField(ctx, { size: PHONE })
      await fieldReady(f)
      // Player 9 sits before the game; two walks bring up slot 3.
      await lineupTab(f)
      await tap(f, 'Remove Player 9')
      await tap(f, 'Save Rosters')
      await shown(f, labelled('Undo Set team roster'))
      // Eight batters: the scorer accepts the short lineup.
      await tap(f, 'Accept Lineup')
      await walk(f, 'Player 2')
      await walk(f, 'Player 3')
      await lineupTab(f)
      await settled(f)
      await picture(f, 'lineup-after-pitch')
      await checkpoint(
        f,
        'no-clear-after-a-pitch',
        async () => {
          expect(await present(f, labelled('Clear Lineup'))).equals(false)
          expect(await present(f, '[aria-label^="Remove Player"]')).equals(
            false
          )
          expect(await batSlot(f)).equals('lineup-2')
        },
        [{ id: 'Clear Lineup', absent: true }]
      )
      // The bench player dropped on slot 6 replaces Player 6 there.
      const before = await order(f)
      await dragOnto(
        f,
        '[data-roster-target="roster"] [aria-label="Add Player 9 to Lineup"]',
        '[data-roster-target="lineup-5"]'
      )
      await checkpoint(f, 'bench-drop-replaces', async () => {
        expect(before[5]).equals('Player 6')
        // The order the list shows once it has drawn the drop.
        await eventually(async () => {
          expect(await order(f)).deep.equals(
            before.map((name, slot) => (slot === 5 ? 'Player 9' : name))
          )
        })
        expect(
          await present(f, labelled('Add Player 6 to Lineup')),
          'Player 6 on the roster'
        ).equals(true)
      })
      // Slot 4 dropped on slot 3: the two swap, and the bat stays on slot 3.
      await dragOnto(
        f,
        labelled('Reorder Player 4'),
        '[data-roster-target="lineup-2"]'
      )
      await checkpoint(f, 'swap-bats-the-new-slot-3', async () => {
        await eventually(async () => {
          expect((await order(f)).slice(2, 4)).deep.equals([
            'Player 4',
            'Player 3'
          ])
        })
        expect(await batSlot(f)).equals('lineup-2')
        expect(
          await f.page.evaluate(
            `document.querySelector('[data-testid="batIcon"]').getAttribute('aria-label')`
          )
        ).equals('Player 4 bats')
      })
      await tap(f, 'Save Rosters')
      await shown(f, '[aria-label*="Batter Player 4"]', 30000)
      await checkpoint(f, 'player-4-bats', async () => {
        expect(await present(f, '[aria-label*="Batter Player 4"]')).equals(true)
      })
    }
  }
})
