import { expect } from 'chai'

import { scoringSurface } from '../../../../src/app/theme/scoringSurface'
import { defineHarness } from '../../../core/spec'
import {
  type Box,
  centre,
  cssColor,
  overlaps,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { openShortRosters } from '../../../rigs/scoring/shortWindow'

/**
 * The roster sheet's Defense tab on a short phone window (390 × 500, a phone
 * held upright; sideways it asks to be turned back): the whole field shows
 * without scrolling, every card sized to it and inside it, none overlapping,
 * with the roster list above the footer; scrolling the roster leaves the
 * field where it is. A filled position is drawn in the scoring surface's
 * accent, an empty one dashed in its red badge. The bench pitcher dragged
 * onto short stop's visible corner plays short, the others stay, and Save
 * Rosters keeps him there when the sheet opens again.
 */

const FIELD = '[data-testid="Defensive field"]'
const ROSTER = '[aria-label="Roster players"]'
const CARD = '[data-testid="Roster dragged card"]'

/** A card is 14% of the field's viewport, at most 46 points. */
async function cardsSized(r: Rosters): Promise<void> {
  await r.until('the cards sized to the field', () => {
    const field = document
      .querySelector('[data-testid="Defensive field viewport"]')!
      .getBoundingClientRect()
    const expected = Math.min(46, field.height * 0.14)
    return Array.from(
      document.querySelectorAll('[data-roster-target^="defense-"]')
    ).every(
      node => Math.abs(node.getBoundingClientRect().height - expected) < 1
    )
  })
}

interface CardStyle {
  border: string
  color: string
  fill: string
}

async function pitcherStyle(r: Rosters): Promise<CardStyle> {
  return await r.read(() => {
    const s = getComputedStyle(
      document.querySelector('[data-testid="Defense P card"]')!
    )
    return {
      border: s.borderTopStyle,
      color: s.borderTopColor,
      fill: s.backgroundColor
    }
  })
}

/** Where a finger holds a card: the middle of the part the roster list shows. */
async function holdPoint(
  r: Rosters,
  css: string
): Promise<{ x: number; y: number }> {
  return await r.read((selector: string) => {
    const node = document.querySelector(selector)!
    const b = node.getBoundingClientRect()
    const area = node.closest('[aria-label="Roster players"]')
    if (area === null) return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    const clip = area.getBoundingClientRect()
    const top = Math.max(b.top, clip.top)
    const bottom = Math.min(b.bottom, clip.bottom)
    return { x: b.x + b.width / 2, y: (top + bottom) / 2 }
  }, css)
}

const textOf = async (r: Rosters, css: string): Promise<string> =>
  await r.read(
    (selector: string) => String(document.querySelector(selector)!.textContent),
    css
  )

export default defineHarness({
  id: 'scoring/roster-defense/field-states',
  title:
    'The defensive field fits a phone, colours its positions, and takes a drop on a visible position',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a browser with a GPU.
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
    'short-phone-portrait': async ctx => {
      const viewport = { width: 390, height: 500 }
      const r = await openShortRosters(ctx, viewport)
      await r.rosters('Defense')
      await r.until(
        'the defensive field drawn',
        (css: string) =>
          document.querySelector(css)!.getBoundingClientRect().height > 0,
        [FIELD]
      )
      await cardsSized(r)
      await r.check('field-fits-without-scrolling', async () => {
        const geometry = await r.read(() => {
          const rect = (n: Element): Box => {
            const b = n.getBoundingClientRect()
            return { x: b.x, y: b.y, width: b.width, height: b.height }
          }
          return {
            field: rect(
              document.querySelector('[data-testid="Defensive field"]')!
            ),
            targets: Array.from(
              document.querySelectorAll('[data-roster-target^="defense-"]')
            ).map(rect),
            roster: rect(
              document.querySelector('[aria-label="Roster players"]')!
            ),
            footer: document
              .querySelector('[data-testid="Roster footer"]')!
              .getBoundingClientRect().y,
            fieldScroll:
              document.querySelector('[aria-label="Defensive positions"]') !=
              null
          }
        })
        expect(geometry.fieldScroll).equals(false)
        // The list still shows the top of a card row, enough to grab one,
        // and ends above the footer instead of under it.
        expect(geometry.roster.height).at.least(48)
        expect(geometry.roster.y + geometry.roster.height).at.most(
          geometry.footer + 1
        )
        expect(geometry.targets).length(9)
        const { field } = geometry
        for (const t of geometry.targets) {
          expect(t.x).at.least(field.x - 1)
          expect(t.y).at.least(field.y - 1)
          expect(t.x + t.width).at.most(field.x + field.width + 1)
          expect(t.y + t.height, JSON.stringify(geometry)).at.most(
            field.y + field.height + 1
          )
        }
        for (let i = 0; i < geometry.targets.length; i++)
          for (let j = i + 1; j < geometry.targets.length; j++)
            expect(
              overlaps(geometry.targets[i], geometry.targets[j]),
              `cards ${i} and ${j} overlap`
            ).equals(false)
      })
      // Scrolling the roster list leaves the field where it is.
      const fieldTop = (await r.box(FIELD)).y
      const list = centre(await r.box(ROSTER))
      await r.wheel(
        'scrolled the roster list',
        list,
        1,
        (css: string) => {
          const node = document.querySelector(css)!
          return (
            node.scrollTop > 0 || node.scrollHeight <= node.clientHeight + 1
          )
        },
        [ROSTER]
      )
      const scrolled = await r.read(
        (css: string) => document.querySelector(css)!.scrollTop,
        ROSTER
      )
      await r.still(FIELD)
      await r.check('roster-scrolls-alone', async () => {
        expect((await r.box(FIELD)).y, `roster scrolled ${scrolled}`).equals(
          fieldTop
        )
      })
      await r.wheel(
        'scrolled the roster list back',
        list,
        -5,
        (css: string) => document.querySelector(css)!.scrollTop === 0,
        [ROSTER]
      )
      await r.check('filled-position-colours', async () => {
        expect(await pitcherStyle(r)).deep.equals({
          border: 'solid',
          color: cssColor(scoringSurface.accent),
          fill: cssColor(scoringSurface.active)
        })
      })
      await r.tap('Clear P')
      await r.check('empty-position-colours', async () => {
        expect(await pitcherStyle(r)).deep.equals({
          border: 'dashed',
          color: cssColor(scoringSurface.badges.red.border),
          fill: cssColor(scoringSurface.badges.red.background)
        })
      })
      await cardsSized(r)
      await r.check('cards-fit-while-validation-shows', async () => {
        expect(
          await r.read(() => {
            const field = document
              .querySelector('[data-testid="Defensive field"]')!
              .getBoundingClientRect()
            return Array.from(
              document.querySelectorAll('[data-roster-target^="defense-"]')
            ).every(node => {
              const b = node.getBoundingClientRect()
              return b.y >= field.y && b.bottom <= field.bottom + 1
            })
          }),
          'all field targets fit while validation is visible'
        ).equals(true)
      })
      await r.tap('Clear 2B')
      // The pitcher, back on the visitors' bench.
      const jordan = r.player('away', 1)
      const source = `[data-roster-target="roster"] [data-roster-player="${jordan}"]`
      const target = '[data-roster-target="defense-SS"]'
      const firstBase = await textOf(r, '[data-roster-target="defense-1B"]')
      const pitcher = await textOf(r, '[data-roster-target="defense-P"]')
      await r.still(source)
      const from = await holdPoint(r, source)
      // Short stop's lower right corner, inside the field's viewport.
      const short = await r.box(target)
      const to = {
        x: short.x + short.width - 24,
        y: short.y + short.height - 1
      }
      const clip = await r.box('[data-testid="Defensive field viewport"]')
      await r.check('drop-point-visible', async () => {
        expect(to.y).within(clip.y, clip.y + clip.height)
      })
      await r.down(from)
      try {
        await r.shown(CARD)
        await r.move(to)
        // The real hit preview, the outlined position, before the release.
        await r.until(
          'short stop outlined',
          (css: string) =>
            document.querySelector<HTMLElement>(css)!.style.outline !== '',
          [target]
        )
      } finally {
        await r.up()
      }
      await r.until(
        'the pitcher at short',
        (css: string, id: string) =>
          document.querySelector(css)!.getAttribute('data-roster-player') ===
          id,
        [target, jordan]
      )
      await r.check('pitcher-plays-short', async () => {
        const style = await r.read(() => {
          const s = getComputedStyle(
            document.querySelector('[data-testid="Defense SS card"]')!
          )
          return { border: s.borderTopStyle, fill: s.backgroundColor }
        })
        expect(style.border).equals('solid')
        expect(style.fill).equals(cssColor(scoringSurface.active))
        expect(await textOf(r, '[data-roster-target="defense-1B"]')).equals(
          firstBase
        )
        expect(await textOf(r, '[data-roster-target="defense-P"]')).equals(
          pitcher
        )
      })
      // Someone pitches, from the top of the bench, so the rosters save.
      await r.wheel(
        'scrolled the roster list back',
        centre(await r.box(ROSTER)),
        -5,
        (css: string) => document.querySelector(css)!.scrollTop === 0,
        [ROSTER]
      )
      const available = await r.read(() =>
        document
          .querySelector('[data-roster-target="roster"] [data-roster-player]')!
          .getAttribute('data-roster-player')!
      )
      const benchCard = `[data-roster-target="roster"] [data-roster-player="${available}"]`
      await r.still(benchCard)
      const pitcherFrom = await holdPoint(r, benchCard)
      const pitcherTo = await holdPoint(r, '[data-roster-target="defense-P"]')
      await r.down(pitcherFrom)
      try {
        await r.shown(CARD)
        await r.move(pitcherTo)
      } finally {
        await r.up()
      }
      await r.shown('[aria-label="Clear P"]')
      await r.tap('Save Rosters')
      await r.rosters('Defense')
      // Saved and opened again, the pitcher still plays short.
      await r.check('saved-pitcher-plays-short', async () => {
        expect(
          await r.read(
            (css: string) =>
              document.querySelector(css)!.getAttribute('data-roster-player'),
            target
          )
        ).equals(jordan)
        expect(
          await r.read(
            () =>
              getComputedStyle(
                document.querySelector('[data-testid="Defense SS card"]')!
              ).backgroundColor
          )
        ).equals(cssColor(scoringSurface.active))
      })
    }
  }
})
